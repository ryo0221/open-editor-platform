import { build } from 'esbuild';
import { fileURLToPath, pathToFileURL, URL } from 'node:url';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Buffer } from 'node:buffer';
import { limits, storage, supervise } from './testing.mjs';
import { admission, claim, reserve, settle, maxBytes, maxWall } from './limits.mjs';
import { executor } from '../executor.mjs';
import { maintain, inspectJob } from './maintenance.mjs';
import { run } from './run.mjs';
const { structuredClone } = globalThis;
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
    probe: () => ({ exitCode: Promise.resolve(0) }),
    async exec(args, opts) {
      if (args[0] === '/usr/bin/true') {
        assert.deepEqual(args, ['/usr/bin/true']);
        assert.deepEqual(opts, { stdout: 'ignore', stderr: 'ignore' });
        return this.probe();
      }
      assert.deepEqual(args, ['/usr/bin/python3', '-I', '-B', '/job/supervise.py', 'light']);
      assert.ok(!opts.env);
      return this.command();
    },
    async command() {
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
    () => admission({ kind: 'slide', task: 'prepare', proposal: { operations: Array(101) } }),
    /class/,
  );
  assert.throws(
    () =>
      admission({
        kind: 'slide',
        task: 'accept',
        prepared: { record: { operations: Array(101) } },
      }),
    /class/,
  );
  assert.throws(
    () => admission({ kind: 'slide', task: 'create', data: 'a'.repeat(maxBytes) }),
    /input/,
  );
});
test('monitor rejects on destroy with exit 137 but a measured, confirmed stop releases the slot', async (t) => {
  const db = storage(),
    a = record();
  await reserve(db, limits(), a);
  await claim(db, a.attempt);
  const exit = Promise.withResolvers();
  const events = [];
  t.mock.method(globalThis.console, 'log', (...args) => events.push(args));
  const vm = machine();
  vm.monitor = () => exit.promise;
  vm.destroy = async () => {
    vm.running = false;
    exit.reject(Object.assign(Error('private-error'), { exitCode: 137 }));
  };
  const outcome = await run(vm, { body: 'private-input' });
  assert.equal(outcome.stopped, true);
  assert.deepEqual(outcome.data, report.data);
  await settle(db, a, outcome);
  assert.equal(db.get('result:' + a.attempt).result, 'completed');
  await reserve(db, limits(), record());

  assert.deepEqual(
    events.filter(([e]) => e.status === 'ok').map(([e]) => e.phase),
    ['start', 'exec', 'output', 'destroy', 'inspect'],
  );
  assert.ok(events.some(([e]) => e.phase === 'monitor' && e.status === 'failed'));
  for (const args of events) {
    assert.equal(args.length, 1);
    const [e] = args;
    assert.deepEqual(Object.keys(e).sort(), [
      'durationMs',
      'elapsedMs',
      'event',
      'phase',
      'status',
    ]);
    assert.equal(e.event, 'job-phase');
    assert.ok(
      Number.isSafeInteger(e.elapsedMs) && e.elapsedMs >= e.durationMs && e.durationMs >= 0,
    );
  }
  assert.doesNotMatch(JSON.stringify(events), /private-|version/);
});

const flush = () => new Promise((resolve) => globalThis.setImmediate(resolve));
test('delayed destruction and stale inspection share a deadline; a pending monitor never blocks', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const vm = machine();
  vm.monitor = () => new Promise(() => {});
  const ack = Promise.withResolvers();
  vm.destroy = () => ack.promise;
  let inspections = 0;
  vm.inspect = async () => (++inspections === 1 ? {} : null);
  let finished = false;
  const result = run(vm, {}).then((outcome) => {
    finished = true;
    return outcome;
  });
  await flush();
  t.mock.timers.tick(23000);
  await flush();
  assert.equal(finished, false);
  assert.equal(inspections, 0);
  ack.resolve();
  await flush();
  assert.equal(inspections, 0);
  assert.equal(finished, false);
  vm.running = false;
  t.mock.timers.tick(250);
  await flush();
  assert.equal(inspections, 1);
  assert.equal(finished, false);
  t.mock.timers.tick(250);
  await flush();
  assert.equal(finished, true);
  assert.equal((await result).stopped, true);
  assert.equal(inspections, 2);
});

test('no release or result on incomplete shutdown, missing measurement or launch errors', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  for (const override of [
    {
      async destroy() {
        this.running = false;
        throw Error();
      },
    },
    { destroy: async () => {} },
    { destroy: () => new Promise(() => {}) },
    { inspect: async () => ({}) },
    {
      async inspect() {
        this.running = true;
        return null;
      },
    },
    {
      inspect: async () => {
        throw Error();
      },
    },
    { inspect: () => new Promise(() => {}) },
    {
      command() {
        throw Error();
      },
    },
    {
      command: async () => ({
        output: async () => ({ exitCode: 137, stdout: Buffer.from(JSON.stringify(report)) }),
      }),
    },
    {
      command: async () => ({
        output: async () => ({ exitCode: 0, stdout: Buffer.from('{"data":1}') }),
      }),
    },
  ]) {
    const db = storage(),
      a = record();
    await reserve(db, limits(), a);
    await claim(db, a.attempt);
    const pending = run({ ...machine(), ...override }, {});
    await flush();
    t.mock.timers.tick(30000);
    await flush();
    const result = await pending;
    assert.equal(result.data, null);
    await assert.rejects(settle(db, a, result), /unconfirmed/);
    assert.equal(db.get('result:' + a.attempt).result, 'unconfirmed');
    await assert.rejects(reserve(db, limits(), record()), /concurrency/);
  }
});

test('inspect cannot borrow a second deadline, late startup cannot trigger exec', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const events = [];
  t.mock.method(globalThis.console, 'log', (event) => events.push(event));
  const vm = machine();
  const ack = Promise.withResolvers();
  vm.destroy = () => ack.promise;
  vm.inspect = () => new Promise(() => {});
  const pending = run(vm, {});
  await flush();
  t.mock.timers.tick(29000);
  vm.running = false;
  ack.resolve();
  await flush();
  t.mock.timers.tick(1000);
  await flush();
  assert.equal(events.at(-1).phase, 'inspect');
  assert.equal(events.at(-1).status, 'timeout');
  assert.equal((await pending).stopped, false);

  const startup = Promise.withResolvers();
  let executions = 0;
  const late = run(
    {
      ...machine(),
      setInactivityTimeout: () => startup.promise,
      exec() {
        executions++;
      },
    },
    {},
  );
  t.mock.timers.tick(30000);
  await flush();
  assert.ok(events.some((e) => e.phase === 'start' && e.status === 'timeout'));
  assert.equal((await late).dispatched, false);
  startup.resolve();
  await flush();
  assert.equal(executions, 0);
});
test('cold launch has its own bounded budget and the supervisor still gets the full job window', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const vm = machine();
  const ready = Promise.withResolvers();
  vm.probe = () => ({ exitCode: ready.promise });
  const done = Promise.withResolvers();
  const command = t.mock.method(vm, 'command', () => ({ output: () => done.promise }));
  const pending = run(vm, {});
  await flush();
  t.mock.timers.tick(23000);
  await flush();
  assert.equal(command.mock.callCount(), 0);
  ready.resolve(0);
  await flush();
  assert.equal(command.mock.callCount(), 1);
  t.mock.timers.tick(maxWall);
  done.resolve({ exitCode: 0, stdout: Buffer.from(JSON.stringify(report)) });
  const result = await pending;
  assert.deepEqual(result.data, report.data);
  assert.equal(result.measurement.startupMs, 23000);
  assert.equal(result.measurement.runtimeMs, 23000 + maxWall);
});

test('before the supervisor is dispatched, a confirmed stop retires the claim without returning quota', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  for (const stage of ['start', 'probe', 'exit', 'nonzero']) {
    const db = storage(),
      a = record();
    const cap = limits();
    cap.personDay.wallMs = maxWall;
    await reserve(db, cap, a);
    await claim(db, a.attempt);
    const vm = machine();
    const late = Promise.withResolvers();
    const command = t.mock.method(vm, 'command');
    if (stage === 'start')
      vm.start = () => {
        throw Error();
      };
    if (stage === 'probe') vm.probe = () => late.promise;
    if (stage === 'exit') vm.probe = () => ({ exitCode: late.promise });
    if (stage === 'nonzero') vm.probe = () => ({ exitCode: Promise.resolve(1) });
    const pending = run(vm, {});
    await flush();
    t.mock.timers.tick(30000);
    const result = await pending;
    assert.equal(result.stopped, true);
    assert.equal(result.data, null);
    await assert.rejects(settle(db, a, JSON.parse(JSON.stringify(result))), /job-not-started/);
    assert.equal(db.get('result:' + a.attempt).result, 'not-started');
    assert.equal(db.get('result:' + a.attempt).measurement, null);
    assert.equal(await claim(db, a.attempt), false);
    await assert.rejects(reserve(db, cap, record('one', a.at)), /personDay:wallMs/);
    await reserve(db, limits(), record());
    late.resolve(stage === 'probe' ? { exitCode: Promise.resolve(0) } : 0);
    await flush();
    assert.equal(command.mock.callCount(), 0);
  }
});

test('an ambiguous stop or an incomplete pre-dispatch report never releases a claimed slot', async () => {
  const failed = {
    probe: () => {
      throw Error();
    },
  };
  const proof = await run({ ...machine(), ...failed }, {});
  assert.equal(proof.dispatched, false);
  for (const result of [
    await run(
      {
        ...machine(),
        ...failed,
        destroy: async () => {
          throw Error();
        },
      },
      {},
    ),
    { ...proof, stopped: false },
    { ...proof, dispatched: undefined },
    { ...proof, measurement: (await run(machine(), {})).measurement },
    { ...proof, data: report.data },
    { ...proof, error: 'worker-failed' },
    await run(
      {
        ...machine(),
        command: async () => {
          throw Error('job-not-started');
        },
      },
      {},
    ),
  ]) {
    const db = storage(),
      a = record();
    await reserve(db, limits(), a);
    await claim(db, a.attempt);
    await assert.rejects(settle(db, a, result), /unconfirmed/);
    await assert.rejects(reserve(db, limits(), record()), /concurrency/);
  }
});

test('a timeout before the command or output arrives still destroys once and preserves the reservation', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const events = [];
  t.mock.method(globalThis.console, 'log', (event) => events.push(event));
  for (const phase of ['exec', 'output']) {
    const db = storage(),
      a = record();
    await reserve(db, limits(), a);
    await claim(db, a.attempt);
    const late = Promise.withResolvers();
    const vm = machine();
    const destroy = t.mock.method(vm, 'destroy');
    const output = { exitCode: 0, stdout: Buffer.from(JSON.stringify(report)) };
    const read = t.mock.fn(async () => output);
    vm.command = async () => (phase === 'exec' ? late.promise : { output: () => late.promise });
    const pending = run(vm, {});
    await flush();
    t.mock.timers.tick(maxWall + 4000);
    await flush();
    const outcome = await pending;
    assert.equal(outcome.stopped, true);
    assert.equal(outcome.measurement, undefined);
    assert.equal(outcome.data, null);
    assert.ok(events.some((e) => e.phase === phase && e.status === 'timeout'));
    late.resolve(phase === 'exec' ? { output: read } : output);
    await flush();
    assert.equal(read.mock.callCount(), 0);
    assert.equal(destroy.mock.callCount(), 1);
    await assert.rejects(settle(db, a, outcome), /unconfirmed/);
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

test('a failed send retires only unclaimed attempts, including a racing late claim', async () => {
  const db = storage(),
    a = record(),
    b = record();
  await reserve(db, limits(), a);
  await assert.rejects(settle(db, a, undefined), /job-not-started/);
  assert.equal(db.get('result:' + a.attempt).result, 'not-started');
  await reserve(db, limits(), b);
  assert.equal(await claim(db, a.attempt), false);
  assert.equal(await claim(db, b.attempt), true);
  await assert.rejects(settle(db, b, undefined), /unconfirmed/);
  assert.deepEqual(
    db.get('active').map((x) => x.attempt),
    [b.attempt],
  );
  const c = record('three');
  await reserve(db, limits(), c);
  await assert.rejects(settle(db, c, await run(machine(), {})), /unconfirmed/);
  assert.equal(db.get('active').length, 2);
});

test('recovery after interruption consumes neither new claims nor extra budget and never publishes late output', async () => {
  const db = storage(),
    a = record(),
    b = record('two');
  const cap = limits();
  cap.globalDay.wallMs = 2 * maxWall;
  await reserve(db, cap, a);
  await reserve(db, cap, b);
  await claim(db, b.attempt);
  const outcome = await run(machine(), {});
  const receipt = { attempt: b.attempt, measurement: outcome.measurement };
  const pause = await maintain(db, { seq: 1, op: 'pause' });
  assert.equal(pause.active.length, 2);
  await assert.rejects(reserve(db, limits(), record('three')), /maintenance/);
  const cmd = (seq, id) => ({ op: 'reconcile', seq, attempt: id, generation: 1 });
  const retired = await maintain(db, cmd(2, a.attempt));
  assert.equal(retired.result, 'not-started');
  assert.equal(await claim(db, a.attempt), false);
  assert.deepEqual(await maintain(db, cmd(2, a.attempt)), retired);
  await assert.rejects(maintain(db, cmd(2, b.attempt)), /maintenance-conflict/);
  const done = await maintain(db, cmd(3, b.attempt), async () => receipt);
  assert.equal(done.result, 'stopped');
  assert.deepEqual(done.active, []);
  assert.deepEqual(db.get('recovery:' + b.attempt).measurement, receipt.measurement);
  assert.equal(db.get('result:' + b.attempt), undefined);
  await assert.rejects(settle(db, b, outcome), /attempt-conflict/);
  assert.equal((await maintain(db, { seq: 4, op: 'resume', generation: 1 })).result, 'resumed');
  await assert.rejects(reserve(db, cap, record('three', b.at)), /globalDay/);
  await reserve(db, limits(), record('three'));
  await assert.rejects(maintain(db, cmd(3, b.attempt)), /maintenance-conflict/);
});

test('abandon prevents a Job from starting when its successful claim reply arrives after release', async (t) => {
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === 'cloudflare:workers')
        return { url: 'data:text/javascript,export class DurableObject {}', shortCircuit: true };
      return next(specifier, context);
    },
  });
  const { Job } = await import('./objects.mjs').finally(() => hook.deregister());
  const db = storage(),
    a = record();
  const { attempt } = a;
  const claimed = Promise.withResolvers(),
    reply = Promise.withResolvers();
  const job = { task: 'prepare', kind: 'slide' };
  a.fingerprint = createHash('sha256').update(JSON.stringify(job)).digest('hex');
  await reserve(db, limits(), a);
  const handler = new Job();
  const vm = machine();
  const start = t.mock.method(vm, 'start');
  const rows = new Map();
  const put = (key, value) => rows.set(key, value);
  handler.ctx = {
    id: { equals: (id) => id === attempt },
    container: vm,
    storage: { put, kv: { get: (key) => rows.get(key), put } },
  };
  handler.env = {
    JOBS: { idFromName: (id) => id },
    SLOTS: {
      idFromName: (id) => id,
      get: () => ({
        async fetch(url, { body }) {
          const input = JSON.parse(body);
          claimed.resolve(await claim(db, input.claim, input.fingerprint));
          return reply.promise;
        },
      }),
    },
  };
  const send = (input) => handler.fetch({ json: async () => ({ attempt, ...input }) });
  const pending = send({ job });
  assert.equal(await claimed.promise, true);
  await assert.rejects(settle(db, a, undefined), /execution-unconfirmed/);
  const { pause } = await maintain(db, { op: 'pause', seq: 1 });
  const released = await maintain(
    db,
    { op: 'abandon', seq: 2, generation: pause, attempt },
    async (id, stopOnly) => (await send({ attempt: id, stopOnly })).json(),
  );
  assert.equal(released.result, 'abandoned');
  assert.deepEqual(released.active, []);
  await maintain(db, { op: 'resume', seq: 3, generation: pause });
  await reserve(db, limits(), record(a.owner));
  reply.resolve({ ok: true });
  const response = await pending;
  assert.equal(start.mock.callCount(), 0);
  assert.equal(response.status, 409);
});

test('a claimed slot survives missing, mismatched or unverifiable shutdown evidence', async () => {
  const db = storage(),
    a = record();
  await reserve(db, limits(), a);
  await claim(db, a.attempt);
  await assert.rejects(settle(db, a, undefined), /unconfirmed/);
  const before = db.get('result:' + a.attempt);
  // The Job must not even disclose a different attempt's receipt to SLOTS.
  const valid = (await run(machine(), {})).measurement;
  for (const wrong of [
    { attempt: randomUUID(), measurement: valid },
    { attempt: a.attempt, measurement: {} },
  ]) {
    assert.equal(await inspectJob(machine(), { get: () => wrong }, a.attempt), null);
  }
  const receipt = { attempt: a.attempt, measurement: (await run(machine(), {})).measurement };
  await maintain(db, { op: 'pause', seq: 1 });
  let seq = 1;
  for (const [container, proof] of [
    [machine(), null],
    [machine(), { ...receipt, attempt: randomUUID() }],
    [machine(), { ...receipt, measurement: {} }],
    [{ ...machine(), running: true }, receipt],
    [{ ...machine(), inspect: async () => ({}) }, receipt],
    [
      {
        ...machine(),
        inspect: async () => {
          throw Error('disconnected');
        },
      },
      receipt,
    ],
    [
      {
        ...machine(),
        async inspect() {
          this.running = true;
          return null;
        },
      },
      receipt,
    ],
  ]) {
    const reply = await maintain(
      db,
      { op: 'reconcile', seq: ++seq, generation: 1, attempt: a.attempt },
      (id) => inspectJob(container, { get: () => proof }, id),
    );
    assert.equal(reply.result, 'unconfirmed');
    assert.equal(reply.active.length, 1);
    assert.equal(db.get('recovery:' + a.attempt), undefined);
  }
  assert.deepEqual(db.get('result:' + a.attempt), before);
});

test('reconciliation cannot interfere with an actual completion while inspecting the Job', async () => {
  const db = storage(),
    a = record();
  await reserve(db, limits(), a);
  await claim(db, a.attempt);
  const outcome = await run(machine(), {});
  await maintain(db, { op: 'pause', seq: 1 });
  const result = await maintain(
    db,
    { op: 'reconcile', seq: 2, generation: 1, attempt: a.attempt },
    async () => {
      await settle(db, a, outcome);
      return { attempt: a.attempt, measurement: outcome.measurement };
    },
  );
  assert.equal(result.result, 'refused');
  assert.equal(db.get('result:' + a.attempt).result, 'completed');
  assert.equal(db.get('recovery:' + a.attempt), undefined);
});

test('Host independently rejects reported CPU and elapsed overruns even when the supervisor returned data', async () => {
  for (const [metric, value, reason] of [
    ['cpuUs', 5000001, 'cpu'],
    ['processingMs', maxWall + 1, 'time'],
    ['peakKiB', 524289, 'memory'],
  ]) {
    const result = await run(
      {
        ...machine(),
        command: async () => ({
          output: async () => ({
            exitCode: 0,
            stdout: Buffer.from(JSON.stringify({ ...report, [metric]: value })),
          }),
        }),
      },
      {},
    );
    assert.equal(result.error, 'resource-limit:' + reason);
    assert.equal(result.data, null);
  }
});

test('a single reservation is bound to request and operation and cannot be spent twice', async () => {
  const slots = {
    idFromName: (x) => x,
    get: () => ({ fetch: async () => globalThis.Response.json({ attempt: 'one', data: {} }) }),
  };
  const jobs = executor(slots, 'owner');
  const plan = {
    request: 'r',
    action: 'prepare',
    writes: [{}],
    user: { role: 'agent', id: 'one' },
  };
  await jobs.execute('owner', { task: 'prepare' }, null, 'r');
  await assert.rejects(jobs.authorize({ ...plan, request: 'other' }), /missing-reservation/);
  await assert.rejects(jobs.authorize({ ...plan, action: 'create' }), /missing-reservation/);
  await assert.rejects(
    jobs.authorize({ ...plan, writes: ['x'.repeat(maxBytes)] }),
    /resource-limit:storage/,
  );
  await jobs.authorize(plan);
  assert.equal(plan.usage.attempt, 'one');
  await assert.rejects(jobs.authorize(plan), /missing-reservation/);
});

test('the supervisor denies socket creation before any connection', async (t) => {
  const r = await probe(
    t,
    `import {createSocket} from 'node:dgram';const s=createSocket('udp4');s.once('error',e=>console.log(JSON.stringify({code:e.code})));s.bind(0,'127.0.0.1',()=>{s.close();console.log(JSON.stringify({code:'opened'}))})`,
  );
  assert.equal(r.data.code, 'EPERM');
});

test('only trusted catalog declarations select the larger machine and budget', async () => {
  const job = { task: 'create', kind: 'fixture', jobClass: 'heavy' };
  assert.equal(admission(job, [{ kind: 'fixture' }]).name, 'light');
  assert.equal(admission(job, [{ kind: 'fixture', jobClass: 'bogus' }]).name, 'light');
  const entries = [{ kind: 'fixture', jobClass: 'heavy' }];
  const profile = admission({ ...job, value: 'x'.repeat(maxBytes) }, entries);
  assert.equal(profile.name, 'heavy');
  assert.equal(profile.wallMs, 30000);
  assert.equal(profile.instance.memoryMib, 1024);
  assert.equal(profile.instance.vcpu, 2);
  const vm = machine();
  vm.start = function ({ instance, enableInternet }) {
    assert.deepEqual(instance, profile.instance);
    assert.equal(enableInternet, false);
    this.running = true;
  };
  vm.exec = async (args, opts) => {
    if (args[0] === '/usr/bin/true') return vm.probe();
    assert.equal(args.at(-1), 'heavy');
    assert.ok(!opts.env);
    return {
      output: async () => ({
        exitCode: 0,
        stdout: Buffer.from(
          JSON.stringify({ ...report, peakKiB: 700000, processingMs: 20000, cpuUs: 10000000 }),
        ),
      }),
    };
  };
  assert.deepEqual((await run(vm, job, entries)).data, report.data);
  assert.throws(() => admission({ ...job, value: 'x'.repeat(profile.bytes) }, entries), /input/);
  const db = storage();
  await reserve(db, { ...limits(), concurrency: 1 }, record());
  await assert.rejects(reserve(db, { ...limits(), concurrency: 1 }, record('two')), /concurrency/);
});

test('a mismatched job cannot spend the reserved fingerprint', async () => {
  const db = storage();
  const request = { ...record(), fingerprint: 'reserved' };
  await reserve(db, limits(), request);
  assert.equal(await claim(db, request.attempt, 'changed'), false);
  assert.equal(await claim(db, request.attempt, 'reserved'), true);
});

test('a heavy request returns an id before execution; status and retries are delegation-bound', async () => {
  const { submit, jobStatus, executePending } = await import('./async.mjs');
  const values = new Map();
  const db = {
    get: (k) => structuredClone(values.get(k)),
    put: (k, v) => values.set(k, structuredClone(v)),
    delete: (k) => values.delete(k),
    transaction: (fn) => fn(db),
    setAlarm: () => {},
    deleteAlarm: () => {},
  };
  const user = {
    id: 'grant',
    owner: 'owner',
    identityEpoch: 1,
    productEpoch: 1,
    scope: ['item'],
    expires: Date.now() + 300000,
  };
  const args = { requestId: 'one', artifactId: 'item', summary: 'x'.repeat(70000) };
  const first = await submit(db, user, 'prepare', args);
  assert.equal(first.status, 'accepted');
  assert.equal((await submit(db, user, 'prepare', args)).jobId, first.jobId);
  await assert.rejects(submit(db, user, 'prepare', { ...args, requestId: 'two' }), /concurrency/);
  await assert.rejects(submit(db, user, 'prepare', { ...args, summary: 'changed' }), /conflict/);
  const job = () => jobStatus(db, user, first.jobId);
  let runs = 0;
  const execute = async (_, action, data) => {
    runs++;
    assert.deepEqual(data, args);
    assert.equal(action, 'prepare');
    assert.equal((await job()).status, 'running');
    return { artifactId: 'item', proposalId: 'proposal' };
  };
  await executePending(db, execute);
  await executePending(db, execute);
  assert.equal(runs, 1);
  assert.equal((await job()).status, 'completed');
  assert.equal((await job()).result.proposalId, 'proposal');
  for (const change of [{ id: 'other' }, { scope: [] }, { identityEpoch: 2 }, { productEpoch: 2 }])
    await assert.rejects(jobStatus(db, { ...user, ...change }, first.jobId), /not-found/);
  const expired = await submit(db, { ...user, expires: Date.now() - 1 }, 'prepare', {
    ...args,
    requestId: 'expired',
  });
  await executePending(db, async () => {
    runs++;
  });
  assert.equal(runs, 1);
  assert.equal((await jobStatus(db, user, expired.jobId)).error, 'unauthorized');
});

test('animation owner saves only compositions, even in a batch with valid retained data', async () => {
  const { createHeadless, contentHash } = await import(
    '../../../../../work/remote-host/sdk/index.js'
  );
  const inputs = { timeZone: 'UTC' };
  const sdk = await createHeadless(inputs);
  const job = { kind: 'animation', actor: 'human/test', inputs };
  const created = await supervise({ ...job, task: 'create' });
  assert.equal(created.error, null);
  const { content, contentHash: hash, versionId } = created.data.version;
  const current = { content, base: { artifactId: 'one', versionId, contentHash: hash } };
  const op = (field, value) => ({ id: 'owner.field', version: '1', input: { field, value } });
  const save = (operations) =>
    supervise({ ...job, task: 'save', current, proposal: { operations } });
  const root = content.compositions[0];
  const compositions = [{ ...root, name: 'Renamed' }];
  const rename = op('compositions', compositions);
  const changed = await save([rename]);
  assert.equal(changed.error, null);
  assert.deepEqual(changed.data.version.content, { ...content, compositions });

  // Keep each forbidden edit valid so the schema check cannot mask a wider allowlist.
  const base64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const source = sdk.create('animation', 1).content;
  const protectedFields = {
    assets: [
      {
        id: 'image',
        mediaType: 'image/png',
        base64,
        contentHash: createHash('sha256').update(Buffer.from(base64, 'base64')).digest('hex'),
        license: 'CC0',
        attribution: 'fixture',
      },
    ],
    sources: [
      {
        ref: {
          artifactId: 'other',
          versionId: 'first',
          compositionId: source.rootCompositionId,
          contentHash: await contentHash(source),
        },
        content: source,
      },
    ],
    publicInputs: [
      {
        id: 'height-input',
        name: 'Position',
        kind: 'number',
        min: 0,
        max: 100,
        default: 50,
        target: { compositionId: root.id, layerId: root.layers[0].id, property: 'y' },
      },
    ],
  };
  for (const [field, value] of Object.entries(protectedFields)) {
    assert.ok(sdk.validate('animation', { ...content, compositions, [field]: value }), field);
    // Even echoing the original value must be denied. Otherwise the kind's
    // checkChange could reject the actual edit and hide a widened owner contract.
    const echo = await save([rename, op(field, content[field])]);
    assert.equal(echo.error, 'invalid-input', field);
    const result = await save([rename, op(field, value)]);
    assert.equal(result.error, 'invalid-input', field);
  }
});

test('owner field batches validate all registered surfaces in the isolated job', async () => {
  const { createHeadless, contentHash } = await import(
    '../../../../../work/remote-host/sdk/index.js'
  );
  const sdk = await createHeadless({ timeZone: 'UTC' });
  const updates = {
    document: ['blocks', (c) => c.blocks.map((b, i) => (i ? b : { ...b, text: 'Heading' }))],
    slide: ['slides', (c) => c.slides.map((s) => ({ ...s, title: 'Slides' }))],
    schedule: ['events', (c) => c.events.map((e) => ({ ...e, title: 'Event' }))],
    estimate: ['title', () => 'Budget'],
    ladder: ['name', () => 'Program'],
    factory: ['name', () => 'Assembly'],
  };
  const op = (field, value) => ({ id: 'owner.field', version: '1', input: { field, value } });
  for (const [kind, [field, edit]] of Object.entries(updates)) {
    const { content } = sdk.create(kind, 1);
    const current = {
      content,
      base: { artifactId: 'one', versionId: 'first', contentHash: await contentHash(content) },
    };
    const operations = [op(field, edit(content))];
    const job = {
      task: 'save',
      inputs: { timeZone: 'UTC' },
      kind,
      current,
      actor: 'human/test',
      proposal: { operations },
    };
    const result = await supervise(job);
    assert.equal(result.error, null, kind);
    assert.deepEqual(result.data.version.content[field], edit(content));
    assert.equal(result.data.version.parentVersionId, 'first');
    if (kind === 'factory') {
      const old = content.products[0];
      const replacement = op('products', [{ ...old, id: 'new-part' }]);
      const save = (operations) => supervise({ ...job, proposal: { operations } });
      assert.equal((await save([replacement])).error, 'invalid-input');
      const next = await save([replacement, op('retiredIds', [old.id])]);
      assert.equal(next.error, null);
      current.content = next.data.version.content;
      current.base.contentHash = await contentHash(current.content);
      assert.equal(
        (await save([op('retiredIds', []), op('products', [...current.content.products, old])]))
          .error,
        'invalid-input',
      );
    }
    if (kind === 'slide') {
      const slides = edit(content);
      slides[0].objects = [
        {
          id: 'target',
          type: 'text',
          bounds: { x: 65, y: 65, width: 760, height: 90 },
          text: 'Intro',
          fill: '#304a39',
        },
      ];
      slides[0].steps = [
        {
          id: 'step_' + randomUUID(),
          effects: [
            {
              id: 'effect_' + randomUUID(),
              targetId: 'target',
              trigger: 'on-click',
              phase: 'enter',
              effect: 'fade',
              delayMs: 0,
              durationMs: 100,
            },
          ],
        },
      ];
      const move = op('slides', slides);
      const format = op('schemaVersion', 3);
      const pdf = op('exportSettings', { pdf: { pageMode: 'steps' } });
      const save = (ops) => supervise({ ...job, proposal: { operations: ops } });
      const saved = await save([move, format, pdf]);
      assert.equal(saved.error, null);
      assert.deepEqual(saved.data.version.content, {
        ...content,
        schemaVersion: 3,
        slides,
        exportSettings: pdf.input.value,
      });
      for (const bad of [
        [format],
        [op('schemaVersion', 1), ...operations],
        [op('schemaVersion', 4), move],
        [move],
        [format, op('exportSettings', { pdf: { pageMode: 'invalid' } })],
      ]) {
        assert.equal((await save(bad)).error, 'invalid-input');
      }
    }
    if (kind === 'estimate') {
      const settings = {
        currency: { code: 'USD', minorDigits: 2 },
        rounding: 'floor',
        workRules: [
          {
            id: 'rule-1',
            name: 'Setup',
            setupHours: '0',
            hoursPerUnit: '1',
            perUnit: 'count',
            crewCount: 1,
            hoursPerDay: '8',
          },
        ],
        workPlan: {
          projectStartDate: '2026-01-01',
          calendar: { weekdays: [1, 2, 3, 4, 5], exceptions: [] },
          tasks: [],
          dependencies: [],
        },
      };
      const saved = await supervise({
        ...job,
        proposal: {
          operations: [...operations, ...Object.entries(settings).map(([k, v]) => op(k, v))],
        },
      });
      assert.equal(saved.error, null);
      assert.deepEqual(saved.data.version.content, { ...content, title: 'Budget', ...settings });
      for (const field of ['calculations', 'retainedSources', 'domain', 'schemaVersion']) {
        const invalid = await supervise({
          ...job,
          proposal: { operations: [...operations, op(field, content[field])] },
        });
        assert.equal(invalid.error, 'invalid-input');
      }
    }
    if (kind === 'document') {
      assert.equal((await supervise({ ...job, actor: 'agent/test' })).error, 'human-only');
      for (const bad of [
        [op('schemaVersion', 2)],
        [op('blocks', false)],
        [...operations, ...operations],
      ]) {
        assert.ok((await supervise({ ...job, proposal: { operations: bad } })).error);
      }
    }
  }
});

test('design owner saves reject format-only upgrades and v4 with v1 pagination', async (t) => {
  // Test the actual error at the owner boundary. The isolated worker intentionally
  // reports invalid-input for both forbidden upgrades and malformed content.
  const dir = await mkdtemp(join(tmpdir(), 'owner-design-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const outfile = join(dir, 'owner.mjs');
  await build({
    entryPoints: [fileURLToPath(new URL('../../../owner-operations.mjs', import.meta.url))],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
  });
  const { applyOwner, contract } = await import(pathToFileURL(outfile).href);
  const [definition] = contract('design');
  const created = await supervise({
    task: 'create',
    kind: 'design',
    inputs: { timeZone: 'UTC' },
    actor: 'human/test',
  });
  assert.equal(created.error, null);
  const before = created.data.version.content;
  assert.equal(before.schemaVersion, 2);
  assert.equal(before.pagination.schemaVersion, 1);
  const op = (field, value) => ({ id: 'owner.field', version: '1', input: { field, value } });
  const v3 = op('schemaVersion', 3);
  const pagination = { ...before.pagination, direction: 'ltr' };
  const turn = op('pagination', pagination);
  assert.ok(definition.validate({ ...before, schemaVersion: 3 }));
  assert.deepEqual(applyOwner('design', before, [turn]).pagination, pagination);
  for (const operations of [
    [v3],
    [v3, op('elements', structuredClone(before.elements))],
    [op('schemaVersion', 4), turn],
  ])
    assert.throws(() => applyOwner('design', before, operations), { message: 'invalid-upgrade' });
});
