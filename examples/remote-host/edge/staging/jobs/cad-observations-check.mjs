import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { cadCspBuild, distributionKey } from '../../../../../scripts/cad-kernel/distribution.mjs';
import { signer } from '../../../store.mjs';
import { harness } from '../../harness.mjs';
import { setup } from '../../schema.mjs';
import { cadObservations, installObservations } from './cad-observations.mjs';
import { cadReview } from './cad-review.mjs';
import { meteredCadJobs } from './cad-shape-local.mjs';
import { limits, storage } from './testing.mjs';

const user = { id: 's', role: 'human', scope: ['a'], owner: 'owner', identityEpoch: 1 };
const view = { head: { kind: 'cad', artifactId: 'a', versionId: 'v' }, proof: 'proof' };
const measurement = {
  modelHash: 'c'.repeat(64),
  geometryDigest: 'sha256:' + 'a'.repeat(64),
  contentHash: 'b'.repeat(64),
};
const context = {
  owner: user.owner,
  actor: 'human/s',
  proof: view.proof,
  action: 'save',
  requestId: 'r',
  ...view.head,
  contentHash: measurement.contentHash,
  reviewKey: distributionKey(cadCspBuild),
};
const expiry = 'unixepoch()*1000+300000';
async function fixture(t) {
  const { db } = await harness(t);
  await setup(db);
  await installObservations(db);
  const run = (sql) => db.prepare(sql).run();
  await run("INSERT INTO identity VALUES ('owner',1),('other',1)");
  await run("INSERT INTO entitlement VALUES ('owner','oep',1,1)");
  await run(`INSERT INTO web_session VALUES ('s','example','owner',1,1,${expiry})`);
  // Another owned document must not authorize the target after a transfer.
  await run("INSERT INTO artifact VALUES ('a','owner','oep',1),('b','owner','oep',1)");
  // Bypass the web session and WebAuthn checks to isolate the record layer.
  const account = {
    begin: t.mock.fn(async () => ({ options: { challenge: 'test' } })),
    complete: async (owner, tag, challenge, identity) => identity ?? { subject: owner, epoch: 1 },
  };
  const records = cadObservations({ db, account, sign: signer(randomBytes(32)) });
  const begin = () => records.begin(user, view, 'save', 'r', measurement);
  return { records, begin, account, run, db };
}

test('D1 checks current authority before challenge, at confirmation and at consumption', async (t) => {
  const { records, begin, run } = await fixture(t);
  const denied = { message: 'access-changed', status: 403 };
  for (const [name, revoke, restore] of [
    [
      'session expiry',
      'UPDATE web_session SET expires=0',
      `UPDATE web_session SET expires=${expiry}`,
    ],
    [
      'identity epoch',
      "UPDATE identity SET epoch=2 WHERE id='owner'",
      "UPDATE identity SET epoch=1 WHERE id='owner'",
    ],
    ['identity hold', "INSERT INTO identity_hold VALUES ('owner')", 'DELETE FROM identity_hold'],
    [
      'artifact owner',
      "UPDATE artifact SET owner='other' WHERE id='a'",
      "UPDATE artifact SET owner='owner' WHERE id='a'",
    ],
    [
      'artifact product',
      "UPDATE artifact SET product='else' WHERE id='a'",
      "UPDATE artifact SET product='oep' WHERE id='a'",
    ],
    ['product epoch', 'UPDATE entitlement SET epoch=2', 'UPDATE entitlement SET epoch=1'],
    ['disabled product', 'UPDATE entitlement SET enabled=0', 'UPDATE entitlement SET enabled=1'],
  ])
    await t.test(name, async () => {
      await (await begin()).finish();
      const challenge = await begin();
      assert.equal(await records.pending(context), true);
      await run(revoke);
      try {
        await assert.rejects(begin(), denied);
        await assert.rejects(challenge.finish(), denied);
        assert.equal(await records.pending(context), false);
        assert.equal(await records.take(context), null);
      } finally {
        await run(restore);
      }
      assert.equal((await records.take(context)).modelHash, measurement.modelHash);
      assert.equal(await records.take(context), null);
    });
});

test('confirmation requires a writable in-scope action and the same passkey identity and epoch', async (t) => {
  const { records, begin, account } = await fixture(t);
  for (const args of [
    [user, { ...view, readOnly: true }, 'save'],
    [{ ...user, scope: ['b'] }, view, 'save'],
    [user, view, 'reject'],
  ])
    await assert.rejects(records.begin(...args, 'r', measurement), /invalid-observation/);
  assert.equal(account.begin.mock.callCount(), 0);
  for (const identity of [
    { subject: 'owner', epoch: 2 },
    { subject: 'other', epoch: 1 },
  ]) {
    const challenge = await begin();
    await assert.rejects(challenge.finish(identity), /access-changed/);
    assert.equal(await records.take(context), null);
  }
});

test('opening a new challenge preserves a confirmed decision and logout clears its generation', async (t) => {
  const { db, begin, records, run } = await fixture(t);
  await (await begin()).finish();
  const next = await records.begin(user, view, 'save', 'next', measurement);
  assert.equal(await records.pending(context), true);
  assert.equal((await records.take(context)).modelHash, measurement.modelHash);
  await next.finish();
  assert.equal(await records.pending({ ...context, requestId: 'next' }), true);
  await run("DELETE FROM web_session WHERE id='s'");
  assert.equal(await db.prepare('SELECT 1 FROM cad_confirmation_order').first(), null);
  assert.equal(await db.prepare('SELECT 1 FROM cad_observation').first(), null);
});

test('the observation tag authenticates the generation even for the same decision', async (t) => {
  const { begin, records, run } = await fixture(t);
  await (await begin()).finish();
  await (await begin()).finish();
  await run('UPDATE cad_observation SET generation=generation-1');
  assert.equal(await records.take(context), null);
});

test('busy geometry admission preserves one confirmation, revocation after admission prevents launch', async (t) => {
  const { records, begin, run } = await fixture(t);
  const ledger = storage();
  const metrics = { cpuUs: 100, peakKiB: 234, processingMs: 1, outputBytes: 2 };
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const shape = t.mock.fn(async () => ({
    ...metrics,
    data: { ...measurement, reviewKey: context.reviewKey },
  }));
  const { isolated, evaluate } = meteredCadJobs({
    storage: ledger,
    limits: limits(),
    entries: [{ kind: 'cad', jobClass: 'heavy' }],
    shape,
    model: async () => {
      started.resolve();
      await release.promise;
      return { ...metrics, data: {} };
    },
  });
  const request = {
    ...context,
    head: view.head,
    version: { contentHash: measurement.contentHash, content: {} },
  };
  const { verifyResult } = cadReview({ records, evaluate });
  await (await begin()).finish();
  const agent = isolated(
    user.owner,
    { kind: 'cad', task: 'create', actor: 'agent/one' },
    undefined,
    'other',
  );
  try {
    await started.promise;
    await assert.rejects(verifyResult(request), {
      status: 429,
      message: 'resource-limit:concurrency',
    });
    assert.equal(await records.pending(context), true);
    assert.equal(shape.mock.callCount(), 0);
  } finally {
    release.resolve();
    await agent;
  }
  assert.equal(await verifyResult(request), true);
  assert.equal(await verifyResult(request), false);
  assert.equal(ledger.attempts(), 2);
  assert.equal(shape.mock.callCount(), 1);

  await (await begin()).finish();
  const take = records.take;
  records.take = async (key) => {
    assert.equal(ledger.get('active')[0].claimed, true);
    await run("INSERT INTO identity_hold VALUES ('owner')");
    return take(key);
  };
  await assert.rejects(verifyResult(request), /unverified-result/);
  assert.equal(shape.mock.callCount(), 1);
  assert.deepEqual(ledger.get('active'), []);
});
