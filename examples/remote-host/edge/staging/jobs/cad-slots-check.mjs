import assert from 'node:assert/strict';
import test from 'node:test';
import { meteredCadJobs } from './cad-shape-local.mjs';
import { signer } from '../../../store.mjs';
import { harness } from '../../harness.mjs';
import { cadPublication, installCadStorage } from './cad-storage-fixture.mjs';
import { budget } from './limits.mjs';
import { Buffer } from 'node:buffer';
import { cadSlotsFixture } from './cad-slots-fixture.mjs';
import { limits } from './testing.mjs';

const entries = [{ kind: 'cad', jobClass: 'heavy' }];
const metrics = { cpuUs: 100, peakKiB: 300, processingMs: 1, outputBytes: 2 };
const model = async () => ({ ...metrics, data: {} });
const create = { kind: 'cad', task: 'create', actor: 'agent/one' };

test('model and shape charges survive a scheduler restart, including failed geometry', async (t) => {
  const caps = limits();
  caps.personDay.wallMs = 60000;
  // Keep both sides of the restart in the same UTC day.
  const slots = await cadSlotsFixture(t, caps, { now: Date.now() });
  const shape = async () => ({ ...metrics, data: null, error: 'unverified-result' });
  const jobs = meteredCadJobs({ entries, slots, model, shape });
  await jobs.isolated('one', create, undefined, 'first');
  await assert.rejects(
    jobs.evaluate('one', { privateDocument: true }, undefined, 'second', 'human/one'),
    /unverified-result/,
  );
  const before = await slots.inspect();
  assert.deepEqual(before.active, []);
  assert.equal(before.attempts.length, 2);
  assert.equal(JSON.stringify(before).includes('privateDocument'), false);
  const geometry = before.attempts.find((r) => r.action === 'geometry');
  assert.deepEqual(geometry.charge, { wallMs: 30000, storageBytes: 0 });
  assert.equal(geometry.actor, 'human/one');
  assert.equal(geometry.requestId, 'second');
  assert.equal(
    before.results.find((r) => r.attempt === geometry.attempt).result,
    'unverified-result',
  );
  await slots.restart();
  assert.deepEqual(await slots.inspect(), before);
  await assert.rejects(jobs.isolated('one', create), {
    status: 429,
    message: 'resource-limit:personDay:wallMs',
  });
  assert.deepEqual(await slots.inspect(), before);
  await jobs.isolated('two', { ...create, actor: 'agent/two' });
});

test('an unconfirmed shape keeps its claimed slot after restart and can never be claimed twice', async (t) => {
  const slots = await cadSlotsFixture(t, limits());
  const jobs = meteredCadJobs({
    entries,
    slots,
    model,
    shape: async () => {
      throw Error('lost reply');
    },
  });
  await assert.rejects(jobs.evaluate('one', {}), { message: 'execution-unconfirmed', status: 503 });
  await slots.restart();
  const { active, attempts, results } = await slots.inspect();
  assert.equal(attempts.length, 1);
  const [{ attempt, fingerprint }] = attempts;
  assert.deepEqual(active, [{ attempt, owner: 'one', claimed: true }]);
  assert.equal(results[0].result, 'unconfirmed');
  assert.equal(await slots.claim(attempt, fingerprint), false);
  await assert.rejects(jobs.isolated('one', create), {
    message: 'resource-limit:concurrency',
    status: 429,
  });
  await jobs.isolated('two', { ...create, actor: 'agent/two' });
  assert.deepEqual((await slots.inspect()).active, active);
});

test('concurrent CAD clients share a single reservation and a failed authorization releases it', async (t) => {
  const slots = await cadSlotsFixture(t, limits());
  const shape = t.mock.fn(async () => ({ ...metrics, data: {} }));
  const owner = meteredCadJobs({ slots, entries, shape });
  const agent = meteredCadJobs({ slots, entries, model });
  await assert.rejects(
    owner.evaluate('one', {}, undefined, 'r', 'human/one', async () => {
      await assert.rejects(agent.isolated('one', create), {
        message: 'resource-limit:concurrency',
        status: 429,
      });
      return false;
    }),
    { message: 'unverified-result', status: 409 },
  );
  assert.equal(shape.mock.callCount(), 0);
  const { active, attempts, results } = await slots.inspect();
  assert.deepEqual(active, []);
  assert.equal(attempts.length, 1);
  assert.equal(results[0].result, 'not-started');
  await agent.isolated('one', create);
});

async function ledger(t) {
  const { db, bucket } = await harness(t, { withBodies: true });
  await installCadStorage(db);
  const caps = limits();
  const ceiling = budget('cad', entries).bytes;
  caps.personDay.storageBytes = ceiling;
  const slots = await cadSlotsFixture(t, caps, { db, now: Date.UTC(2026, 0, 31, 23, 59, 59) });
  const holds = async () =>
    (await db.prepare('SELECT * FROM storage_hold ORDER BY rowid').all()).results;
  return { db, bucket, slots, holds, ceiling };
}

test('D1 gates CAD dispatch, refunds known model errors and retains uncertain work', async (t) => {
  const { slots, holds, ceiling } = await ledger(t);
  const worker = t.mock.fn(async () => {
    const current = (await holds()).at(-1);
    assert.equal(current.state, 'reserved');
    assert.equal(current.day, '2026-01-31');
    assert.equal(current.month, '2026-01');
    assert.equal(current.charged, ceiling);
    if (worker.mock.callCount() === 1) return { ...metrics, error: 'worker-failed', data: null };
    if (worker.mock.callCount() === 2) throw Error('lost response');
    return model();
  });
  const jobs = meteredCadJobs({ entries, slots, model: worker, shape: model });
  await assert.rejects(jobs.isolated('one', create), /worker-failed/);
  const [failed] = await holds();
  assert.equal(failed.state, 'unused');
  assert.equal(failed.charged, 0);
  // This second dispatch needs the entire capacity. A second charge in
  // the Durable Object would refuse it even after D1 refunded the error.
  await assert.rejects(jobs.isolated('one', create), /execution-unconfirmed/);
  const active = (await slots.inspect()).active;
  const [, lost] = await holds();
  assert.equal(lost.attempt, active[0].attempt);
  assert.equal(lost.state, 'reserved');
  assert.equal(lost.charged, ceiling);
  await slots.restart();
  await jobs.isolated('two', { ...create, actor: 'agent/two' });
  const full = await holds();
  assert.equal(full.length, 3);
  assert.deepEqual(full[1], lost);
  await assert.rejects(jobs.isolated('two', { ...create, actor: 'agent/two' }), {
    status: 429,
    message: 'resource-limit:storage',
  });
  assert.equal(worker.mock.callCount(), 3);
  const state = await slots.inspect();
  assert.deepEqual(state.active, active);
  assert.equal(state.results.filter((r) => r.result === 'not-started').length, 1);
  await jobs.evaluate('two', {});
  assert.deepEqual(await holds(), full);
});

test('CAD publication binds the model attempt to one owner, actor, request and action', async (t) => {
  const { db, bucket, slots, holds, ceiling } = await ledger(t);
  const storage = { db, bucket, sign: signer(Buffer.alloc(32)) };
  const jobs = meteredCadJobs({ entries, slots, model });
  const pub = cadPublication({ owner: 'one', jobs, slots, ...storage });
  const user = { owner: 'one', role: 'agent', id: 'one' };
  const plan = { action: 'create', user, request: 'request', writes: [{ body: '原稿' }] };
  await assert.rejects(pub.isolated('two', create), /invalid-reservation/);
  await pub.isolated('one', create, undefined, plan.request);
  await assert.rejects(pub.isolated('one', create), /invalid-reservation/);
  for (const change of [
    { user: { ...user, owner: 'other' } },
    { user: { ...user, id: 'other' } },
    { request: 'other' },
    { action: 'save' },
    { action: 'reject' },
  ])
    await assert.rejects(pub.authorize({ ...plan, ...change }), /reservation/);
  await assert.rejects(
    pub.authorize({
      ...plan,
      expected: [],
      storedBytes: 1,
      writes: [
        { collection: 'version', id: 'v', body: JSON.stringify({ content: 'a'.repeat(ceiling) }) },
      ],
    }),
    /resource-limit:storage/,
  );
  assert.deepEqual((await bucket.list()).objects, []);
  assert.equal(await db.prepare('SELECT count(*) AS n FROM body_object').first('n'), 0);
  await pub.authorize(plan);
  assert.deepEqual(plan.usage, {
    attempt: (await holds())[0].attempt,
    storageBytes: Buffer.byteLength(JSON.stringify(plan.writes)),
  });
  await assert.rejects(pub.authorize(plan), /missing-reservation/);
  await assert.rejects(pub.authorize({ ...plan, action: 'reject' }), /missing-reservation/);
  const rejection = cadPublication({ owner: 'one', slots, ...storage });
  await assert.rejects(
    rejection.authorize({
      ...plan,
      action: 'reject',
      writes: ['a'.repeat(budget().bytes)],
    }),
    /resource-limit:storage/,
  );
  assert.equal((await holds()).length, 1);
});
