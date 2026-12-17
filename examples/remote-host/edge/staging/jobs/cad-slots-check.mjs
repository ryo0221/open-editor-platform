import assert from 'node:assert/strict';
import test from 'node:test';
import { meteredCadJobs } from './cad-shape-local.mjs';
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
  const slots = await cadSlotsFixture(t, caps, Date.now());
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
