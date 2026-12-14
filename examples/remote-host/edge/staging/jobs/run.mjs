import { maxBytes, instance, maxWall, measured } from './limits.mjs';
import { check } from '../../../failure.mjs';
const { setTimeout, clearTimeout, Response, TextDecoder } = globalThis;
async function within(ms, op) {
  let timer;
  try {
    return await Promise.race([
      op(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('deadline')), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
// Each call owns a never-reused DO name. No retry of exec after an ambiguous launch.
export async function run(machine, job) {
  const begin = Date.now();
  let stopped = false,
    monitor,
    measurement,
    data,
    error;
  try {
    check(machine?.images?.job && !machine.running, 'executor-unavailable', 503);
    machine.start({ image: machine.images.job, instance, enableInternet: false });
    monitor = machine.monitor().then(
      () => true,
      () => false,
    );
    const report = await within(maxWall + 4000, async () => {
      await machine.setInactivityTimeout(15000);
      const child = await machine.exec(['/usr/bin/python3', '-I', '-B', '/job/supervise.py'], {
        stdin: new Response(JSON.stringify(job)).body,
        stderr: 'ignore',
        stdout: 'pipe',
      });
      const startupMs = Date.now() - begin;
      const out = await child.output();
      check(out.exitCode === 0 && out.stdout.byteLength <= maxBytes + 4096, 'invalid-output', 503);
      return { ...JSON.parse(new TextDecoder().decode(out.stdout)), startupMs };
    });
    const { cpuUs, peakKiB, processingMs, outputBytes, startupMs } = report;
    measurement = { cpuUs, peakKiB, processingMs, outputBytes, startupMs };
    error = report.error;
    if (outputBytes > maxBytes) error = 'resource-limit:output';
    if (cpuUs > 5000000) error = 'resource-limit:cpu';
    if (peakKiB > instance.memoryMib * 1024) error = 'resource-limit:memory';
    if (processingMs > maxWall) error = 'resource-limit:time';
    if (!error && !report.data) error = 'worker-failed';
    data = report.data;
  } catch {
    error = 'worker-failed';
  } finally {
    try {
      stopped = await within(3000, async () => {
        await machine.destroy();
        return (await monitor) === true && !machine.running && (await machine.inspect()) === null;
      });
    } catch {
      stopped = false;
    }
  }
  if (measurement) measurement.runtimeMs = Date.now() - begin;
  return {
    stopped,
    measurement,
    error,
    data: stopped && measured(measurement) && !error ? data : null,
  };
}
