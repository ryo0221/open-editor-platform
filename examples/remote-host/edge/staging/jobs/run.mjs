import { budget, measured } from './limits.mjs';
import { check } from '../../../failure.mjs';
const { Response, TextDecoder } = globalThis;

const startupBudget = 30000;
const stopBudget = 30000;
const deadlineError = Error('deadline');

// Wrap each I/O separately: a late completion cannot resume the sequence
// (in particular, cannot launch exec after we have moved on to destroy).
async function until(deadline, op) {
  const ms = deadline - Date.now();
  if (ms <= 0) throw deadlineError;
  let timer;
  try {
    const result = await Promise.race([
      op(),
      new Promise((_, reject) => {
        timer = globalThis.setTimeout(() => reject(deadlineError), ms);
      }),
    ]);
    if (Date.now() >= deadline) throw deadlineError;
    return result;
  } finally {
    globalThis.clearTimeout(timer);
  }
}

async function confirmStop(machine, deadline) {
  for (;;) {
    if (
      machine.running === false &&
      (await until(deadline, () => machine.inspect())) === null &&
      machine.running === false
    )
      return;
    // Allow a short lag in state propagation, without resetting the deadline.
    await until(deadline, () => new Promise((resolve) => globalThis.setTimeout(resolve, 250)));
  }
}

// Each call owns a never-reused DO name. No retry of exec after an ambiguous launch.
export async function run(machine, job, entries) {
  const {
    name,
    bytes: maxBytes,
    wallMs: maxWall,
    cpuSeconds,
    instance,
  } = budget(job.kind, entries);
  const begin = Date.now();
  let phase, since;
  function log(stage, status, start) {
    const now = Date.now();
    try {
      globalThis.console.log({
        event: 'job-phase',
        phase: stage,
        status,
        elapsedMs: now - begin,
        durationMs: now - start,
      });
    } catch {
      // Diagnostics must never prevent shutdown or serve as evidence of it.
    }
  }
  function mark(next) {
    phase = next;
    since = Date.now();
    log(phase, 'begin', since);
  }
  const failed = (e) => log(phase, e === deadlineError ? 'timeout' : 'failed', since);
  let beforeDispatch = false,
    stopped = false,
    measurement,
    data,
    error;
  try {
    mark('start');
    check(machine?.images?.job && machine.running === false, 'executor-unavailable', 503);
    beforeDispatch = true;
    machine.start({ image: machine.images.job, instance, enableInternet: false });
    // monitor reports the entrypoint's exit, not the supervised command's
    // exit or the current state of the instance. Observe it without waiting.
    try {
      machine.monitor().then(
        () => log('monitor', 'ok', begin),
        () => log('monitor', 'failed', begin),
      );
    } catch {
      log('monitor', 'failed', begin);
    }
    const startupDeadline = begin + startupBudget;
    await until(startupDeadline, () => machine.setInactivityTimeout(maxWall + 5000));
    // running includes image pull. Wait for a fixed, input-free probe to exit
    // before passing any job data or starting the command's own deadline.
    const probe = await until(startupDeadline, () =>
      machine.exec(['/usr/bin/true'], { stdout: 'ignore', stderr: 'ignore' }),
    );
    check((await until(startupDeadline, () => probe.exitCode)) === 0, 'startup-failed', 503);
    log(phase, 'ok', since);
    mark('exec');
    const deadline = Date.now() + maxWall + 4000;
    const stdin = new Response(JSON.stringify(job)).body;
    const child = await until(deadline, () => {
      // Even a rejected exec may have started the job. Never infer non-dispatch
      // from an error, a timeout or a missing measurement after this point.
      beforeDispatch = false;
      return machine.exec(['/usr/bin/python3', '-I', '-B', '/job/supervise.py', name], {
        stdin,
        stderr: 'ignore',
        stdout: 'pipe',
      });
    });
    const startupMs = Date.now() - begin;
    log(phase, 'ok', since);
    mark('output');
    const out = await until(deadline, () => child.output());
    check(out.exitCode === 0 && out.stdout.byteLength <= maxBytes + 4096, 'invalid-output', 503);
    const report = JSON.parse(new TextDecoder().decode(out.stdout));
    const { cpuUs, peakKiB, processingMs, outputBytes } = report;
    measurement = { cpuUs, peakKiB, processingMs, outputBytes, startupMs };
    error = report.error;
    if (outputBytes > maxBytes) error = 'resource-limit:output';
    if (cpuUs > cpuSeconds * 1000000) error = 'resource-limit:cpu';
    if (peakKiB > instance.memoryMib * 1024) error = 'resource-limit:memory';
    if (processingMs > maxWall) error = 'resource-limit:time';
    if (!error && !report.data) error = 'worker-failed';
    data = report.data;
    log(
      phase,
      measured({ ...measurement, runtimeMs: Date.now() - begin }, job.kind)
        ? error
          ? 'failed'
          : 'ok'
        : 'unmeasured',
      since,
    );
  } catch (e) {
    failed(e);
    error = 'worker-failed';
  } finally {
    try {
      mark('destroy');
      const deadline = Date.now() + stopBudget;
      await until(deadline, () => machine.destroy());
      log(phase, 'ok', since);
      mark('inspect');
      await confirmStop(machine, deadline);
      stopped = true;
      log(phase, 'ok', since);
    } catch (e) {
      failed(e);
    }
  }
  if (beforeDispatch && stopped)
    return { stopped, dispatched: false, error: 'job-not-started', data: null };
  if (measurement) measurement.runtimeMs = Date.now() - begin;
  return {
    stopped,
    measurement,
    error,
    data: stopped && measured(measurement, job.kind) && !error ? data : null,
  };
}
