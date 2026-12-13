// Minimal D1 contract fixture. The caller supplies verified subjects, fixed
// request hashes and measured resources. It cannot select the billing class.
import { Authorization } from './oauth-storage.mjs';

// Only the subject's Durable Object can run the private SQL operations.
export class ProductStore extends Authorization {
  lookup(job) {
    return this.guarded(job.subject, () => lookup(this.env.DB, job));
  }
  finish(job, measurement) {
    return this.guarded(job.subject, () => finish(this.env.DB, job, measurement));
  }
}

// A receipt never substitutes for current authority. Check ownership and both
// epochs before reporting an earlier version, even for an identical retry.
function decision(job) {
  const {
    subject,
    product,
    request,
    digest,
    id,
    base,
    identityEpoch,
    productEpoch,
    delegation,
    expiresAt,
  } = job;
  return {
    sql: `SELECT CASE
      WHEN r.request IS NOT NULL THEN CASE
        WHEN r.digest=? AND r.artifact=a.id AND r.version=? THEN 'duplicate'
        ELSE 'conflict' END
      WHEN a.head=? THEN 'ready'
      ELSE 'refused' END AS result, r.version
      FROM identity i JOIN entitlement e ON e.subject=i.id
      JOIN artifact a ON a.owner=i.id AND a.product=e.product
      JOIN access_grant g ON g.subject=i.id AND g.product=e.product
      LEFT JOIN receipt r ON r.subject=i.id AND r.product=e.product AND r.request=?
      WHERE NOT EXISTS (SELECT 1 FROM identity_hold WHERE subject=i.id)
        AND g.active=1 AND g.id=? AND unixepoch()<? AND i.id=? AND i.epoch=?
        AND e.product=? AND e.epoch=? AND e.enabled=1 AND a.id=?`,
    args: [
      digest,
      base + 1,
      base,
      request,
      delegation,
      expiresAt,
      subject,
      identityEpoch,
      product,
      productEpoch,
      id,
    ],
  };
}
function response(row) {
  const result = row?.result ?? 'refused';
  return result === 'duplicate' ? { result, version: row.version } : { result };
}
// Before dispatch. Only 'ready' requires work and a new attempt ID.
async function lookup(db, job) {
  const { sql, args } = decision(job);
  return response(
    await db
      .prepare(sql)
      .bind(...args)
      .first(),
  );
}

async function finish(db, job, measurement) {
  const { attempt, subject, product, request, digest, id, base, identityEpoch, productEpoch } = job;
  const { cpuUs, wallMs, peakKiB, ok } = measurement;
  if (
    typeof ok !== 'boolean' ||
    ![cpuUs, wallMs, peakKiB, job.expiresAt].every(Number.isSafeInteger)
  )
    throw Error('invalid measurement or expiry');
  if (!Number.isSafeInteger(job.operations) || job.operations < 1 || job.operations > 100)
    throw Error('invalid operation count');
  const bucket = job.operations > 10 ? 'heavy' : 'normal';
  const fingerprint = JSON.stringify([
    subject,
    product,
    request,
    digest,
    id,
    base,
    identityEpoch,
    productEpoch,
    job.delegation,
    job.expiresAt,
    job.operations,
    cpuUs,
    wallMs,
    peakKiB,
    ok,
  ]);
  // Persist measured work first. An attempt without an outcome needs recovery.
  await db
    .prepare(
      `INSERT INTO usage VALUES(?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(attempt) DO NOTHING`,
    )
    .bind(
      attempt,
      subject,
      product,
      request,
      digest,
      bucket,
      cpuUs,
      wallMs,
      peakKiB,
      Number(ok),
      fingerprint,
    )
    .run();
  const { sql, args } = decision(job);
  const [recorded, , outcome, current] = await db.batch([
    db
      .prepare(
        `INSERT INTO outcome
      SELECT attempt, CASE WHEN ok=0 THEN 'failed'
        ELSE COALESCE((SELECT CASE result WHEN 'ready' THEN 'saved' ELSE result END FROM (${sql})), 'refused') END
      FROM usage WHERE attempt=? AND fingerprint=?
      ON CONFLICT(attempt) DO NOTHING`,
      )
      .bind(...args, attempt, fingerprint),
    db
      .prepare(
        `INSERT INTO receipt SELECT subject,product,request,digest,attempt,?,?
      FROM usage JOIN outcome USING(attempt) WHERE attempt=? AND fingerprint=? AND result='saved'
      AND NOT EXISTS(SELECT 1 FROM receipt r WHERE r.attempt=usage.attempt)`,
      )
      .bind(id, base + 1, attempt, fingerprint),
    db
      .prepare(
        'SELECT result FROM usage JOIN outcome USING(attempt) WHERE attempt=? AND fingerprint=?',
      )
      .bind(attempt, fingerprint),
    db.prepare(sql).bind(...args),
  ]);
  const result = outcome.results[0]?.result;
  if (!result) throw Error('attempt mismatch');
  if (result === 'saved' && recorded.meta.changes === 1) return { result, version: base + 1 };
  if (result === 'saved' || result === 'duplicate' || result === 'conflict')
    return response(current.results[0]);
  return { result };
}
