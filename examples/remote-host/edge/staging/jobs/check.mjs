import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Buffer } from 'node:buffer';
import { limits, supervise } from './testing.mjs';
import { admission, claim, reserve, settle, maxBytes, maxWall } from './limits.mjs';
import { run } from './run.mjs';
const { structuredClone } = globalThis;
function storage() {
  let rows = new Map(),
    last = Promise.resolve();
  return {
    get: (key) => structuredClone(rows.get(key)),
    transaction(fn) {
      const work = last.then(async () => {
        const next = structuredClone(rows);
        const result = await fn({
          get: (key) => next.get(key),
          put: (key, value) => next.set(key, value),
        });
        rows = next;
        return result;
      });
      last = work.catch(() => {});
      return work;
    },
  };
}
const record = (owner = 'one', at = Date.now()) => ({
  attempt: randomUUID(),
  owner,
  at,
  action: 'prepare',
  requestId: randomUUID(),
});
const report = {
  cpuUs: 1200,
  peakKiB: 1111,
  processingMs: 6,
  outputBytes: 14,
  data: { version: 1 },
};
function machine() {
  return {
    images: { job: 'pinned' },
    running: false,
    start(options) {
      assert.deepEqual(options, {
        enableInternet: false,
        instance: { memoryMib: 512, diskMb: 2000, vcpu: 1 },
        image: 'pinned',
      });
      this.running = true;
    },
    monitor: () => Promise.resolve(),
    async setInactivityTimeout(ms) {
      assert.ok(ms > 0);
    },
    async exec(args, opts) {
      assert.deepEqual(args, ['/usr/bin/python3', '-I', '-B', '/job/supervise.py']);
      assert.ok(!opts.env);
      return { output: async () => ({ exitCode: 0, stdout: Buffer.from(JSON.stringify(report)) }) };
    },
    async destroy() {
      this.running = false;
    },
    inspect: async () => null,
  };
}
test('two globally, one per person, no waiting, no unclaimed or repeated execution', async () => {
  const db = storage(),
    a = record(),
    b = record('two');
  await Promise.all([reserve(db, limits(), a), reserve(db, limits(), b)]);
  await assert.rejects(reserve(db, limits(), record('three')), /concurrency/);
  assert.equal(await claim(db, a.attempt), true);
  assert.equal(await claim(db, a.attempt), false);
  await settle(db, a, await run(machine(), {}));
  assert.equal(db.get('result:' + a.attempt).result, 'completed');
  await assert.rejects(reserve(db, limits(), a), /attempt-conflict/);
  await assert.rejects(reserve(db, limits(), record('two')), /concurrency/);
  await reserve(db, limits(), record('three'));
});
test('each UTC bucket denies over its own execution and storage limit, rollback leaves no partial charge', async () => {
  for (const group of Object.keys(limits()))
    for (const unit of ['wallMs', 'storageBytes']) {
      const db = storage(),
        cap = limits();
      cap[group][unit] = unit === 'wallMs' ? maxWall : maxBytes;
      const a = record('one', Date.UTC(2026, 0, 1));
      await reserve(db, cap, a);
      await claim(db, a.attempt);
      await settle(db, a, await run(machine(), {}));
      const b = record(
        group.startsWith('global') ? 'two' : 'one',
        Date.UTC(2026, 0, group.endsWith('Day') ? 1 : 2),
      );
      await assert.rejects(reserve(db, cap, b), new RegExp(group + ':' + unit));
      assert.equal(db.get('attempt:' + b.attempt), undefined);
      await reserve(db, cap, record('one', Date.UTC(2026, 1, 1)));
    }
});
test('missing quotas, unsupported class and oversized jobs fail before startup', async () => {
  for (const bad of [
    null,
    {},
    { ...limits(), personDay: { wallMs: 1 } },
    { ...limits(), globalMonth: { wallMs: 0, storageBytes: 100 } },
  ])
    await assert.rejects(reserve(storage(), bad, record()), /configuration/);
  assert.throws(() => admission({ kind: 'cad', task: 'create' }), /class/);
  assert.throws(
    () => admission({ kind: 'slide', task: 'prepare', proposal: { operations: Array(11) } }),
    /class/,
  );
  assert.throws(
    () =>
      admission({ kind: 'slide', task: 'accept', prepared: { record: { operations: Array(11) } } }),
    /class/,
  );
  assert.throws(
    () => admission({ kind: 'slide', task: 'create', data: 'a'.repeat(maxBytes) }),
    /input/,
  );
});
test('no release or result on incomplete shutdown, missing measurement, launch or monitor errors', async () => {
  for (const override of [
    {
      destroy: async () => {
        throw Error();
      },
    },
    { inspect: async () => ({}) },
    {
      monitor: async () => {
        throw Error();
      },
    },
    {
      start() {
        throw Error();
      },
    },
    {
      exec: async () => ({
        output: async () => ({ exitCode: 0, stdout: Buffer.from('{"data":1}') }),
      }),
    },
  ]) {
    const db = storage(),
      a = record();
    await reserve(db, limits(), a);
    await claim(db, a.attempt);
    const result = await run({ ...machine(), ...override }, {});
    assert.equal(result.data, null);
    await assert.rejects(settle(db, a, result), /unconfirmed/);
    assert.equal(db.get('result:' + a.attempt).result, 'unconfirmed');
    await assert.rejects(reserve(db, limits(), record()), /concurrency/);
  }
});
async function probe(t, source) {
  const dir = await mkdtemp(join(tmpdir(), 'oep-budget-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'probe.mjs');
  await writeFile(path, source);
  return supervise({}, path);
}
test('actual supervisor denies sockets and passes no secrets to its child', async (t) => {
  const r = await probe(
    t,
    `import {connect} from 'node:net';const sock=connect(9,'127.0.0.1');sock.on('error',e=>console.log(JSON.stringify({code:e.code,keys:Object.keys(process.env).sort()})))`,
  );
  assert.equal(r.data.code, 'EPERM');
  assert.deepEqual(r.data.keys, ['MALLOC_ARENA_MAX', 'TZ', 'UV_THREADPOOL_SIZE']);
  assert.ok(r.cpuUs > 0 && r.peakKiB > 0);
});
for (const [reason, source] of [
  ['memory', 'const array = new ArrayBuffer(513*1024*1024);console.log(array.byteLength)'],
  ['output', "process.stdout.write('x'.repeat(1100000))"],
  ['cpu', 'for(;;){}'],
  ['time', 'setTimeout(()=>{},12000)'],
])
  test('actual supervisor enforces ' + reason, async (t) => {
    const result = await probe(t, source);
    assert.equal(result.error, 'resource-limit:' + reason);
    assert.ok(result.peakKiB > 0 && result.cpuUs > 0 && result.processingMs > 0);
  });
