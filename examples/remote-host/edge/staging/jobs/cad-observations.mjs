// Local D1 adapter. Only the Host observing the pinned Worker can start a
// confirmation. Neither endpoint accepts an observation from the wire.
import { check } from '../../../failure.mjs';
import { cadCspBuild, distributionKey } from '../../../../../scripts/cad-kernel/distribution.mjs';

const reviewKey = distributionKey(cadCspBuild);
const isHash = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
export async function installObservations(db) {
  await db
    .prepare(
      `CREATE TABLE cad_observation(
    session TEXT PRIMARY KEY REFERENCES web_session(id) ON DELETE CASCADE,
    binding TEXT NOT NULL, modelHash TEXT NOT NULL, geometryDigest TEXT NOT NULL, tag TEXT NOT NULL
  ) STRICT`,
    )
    .run();
}

// A session can have one pending confirmation. Replacing it fails closed
// for another tab, and logout removes it with the session.
const live = `SELECT s.id FROM web_session s JOIN identity i ON s.subject=i.id
  JOIN entitlement e ON e.subject=i.id AND e.product='oep'
  JOIN artifact a ON a.owner=i.id AND a.product=e.product
  WHERE s.subject=? AND 'human/'||s.id=? AND a.id=?
  AND s.expires>unixepoch('subsec')*1000 AND i.epoch=s.identityEpoch
  AND e.enabled=1 AND e.epoch=s.productEpoch
  AND NOT EXISTS (SELECT 1 FROM identity_hold WHERE subject=i.id)`;

export function cadObservations({ db, account, sign }) {
  const bindingOf = ({
    owner,
    actor,
    action,
    artifactId,
    versionId,
    contentHash,
    proof,
    requestId,
  }) =>
    sign(
      'cad-review',
      owner,
      actor,
      action,
      artifactId,
      versionId,
      contentHash,
      reviewKey,
      proof,
      requestId,
    );

  async function begin(user, view, action, requestId, { contentHash, modelHash, geometryDigest }) {
    const { owner, id, identityEpoch } = user;
    const { artifactId, versionId, kind } = view.head;
    check(
      user.role === 'human' &&
        user.scope.includes(artifactId) &&
        kind === 'cad' &&
        !view.readOnly &&
        typeof view.proof === 'string' &&
        view.proof.length > 0 &&
        typeof requestId === 'string' &&
        requestId.length > 0 &&
        ['accept', 'save', 'undo'].includes(action) &&
        isHash(contentHash) &&
        isHash(modelHash) &&
        typeof geometryDigest === 'string' &&
        /^sha256:[0-9a-f]{64}$/.test(geometryDigest),
      'invalid-observation',
      409,
    );
    const actor = 'human/' + id;
    const binding = bindingOf({
      owner,
      actor,
      action,
      artifactId,
      versionId,
      contentHash,
      proof: view.proof,
      requestId,
    });
    // Freeze the measurement and decision before issuing the challenge.
    const tag = sign('cad-observation', binding, modelHash, geometryDigest);
    // A previously viewed tab may have outlived its session. Recheck again
    // in the insert, since the passkey interaction can take time.
    check(await db.prepare(live).bind(owner, actor, artifactId).first(), 'access-changed', 403);
    const request = await account.begin(owner, tag, 'login');
    const challenge = request.options.challenge;
    return {
      request,
      async finish(assertion) {
        const identity = await account.complete(owner, tag, challenge, assertion);
        check(
          identity?.subject === owner && identity.epoch === identityEpoch,
          'access-changed',
          403,
        );
        const row = await db
          .prepare(
            `INSERT INTO cad_observation
          SELECT id,?,?,?,? FROM (${live}) WHERE 1
          ON CONFLICT(session) DO UPDATE SET binding=excluded.binding,modelHash=excluded.modelHash,
            geometryDigest=excluded.geometryDigest,tag=excluded.tag RETURNING session`,
          )
          .bind(binding, modelHash, geometryDigest, tag, owner, actor, artifactId)
          .first();
        check(row, 'access-changed', 403);
      },
    };
  }

  // Avoid reserving heavy work for an absent or stale confirmation. This
  // read grants no authority: take repeats the live check inside DELETE.
  async function pending(context) {
    if (context.reviewKey !== reviewKey) return false;
    const row = await db
      .prepare(`SELECT 1 FROM cad_observation WHERE binding=? AND session IN (${live})`)
      .bind(bindingOf(context), context.owner, context.actor, context.artifactId)
      .first();
    return !!row;
  }

  async function take(context) {
    if (context.reviewKey !== reviewKey) return null;
    const binding = bindingOf(context);
    // Atomic even for two dispatchers racing to validate the same request.
    const row = await db
      .prepare(
        `DELETE FROM cad_observation WHERE binding=? AND session IN (${live})
      RETURNING modelHash,geometryDigest,tag`,
      )
      .bind(binding, context.owner, context.actor, context.artifactId)
      .first();
    if (!row || row.tag !== sign('cad-observation', binding, row.modelHash, row.geometryDigest))
      return null;
    return { modelHash: row.modelHash, geometryDigest: row.geometryDigest };
  }
  return { begin, pending, take };
}
