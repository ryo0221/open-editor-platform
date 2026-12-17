// Local-only launcher. Neither the distribution directory nor the executable
// is selected by a document or a request.
import { Buffer } from 'node:buffer';
import { build } from 'esbuild';
import { join, resolve } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { cadCspBuild, distributionKey } from '../../../../../scripts/cad-kernel/distribution.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { check } from '../../../failure.mjs';
import { admission, budget, claim, overrun, reserve, settle } from './limits.mjs';
import { supervise, superviseShape } from './testing.mjs';

export async function buildShapeEvaluator(dir, dist) {
  const outfile = join(dir, 'cad-shape.mjs');
  const pins = { ...cadCspBuild, reviewKey: distributionKey(cadCspBuild) };
  await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('.', import.meta.url)),
      contents: `import { runShape } from './cad-shape-worker.mjs';
      await runShape(${JSON.stringify(pins)});`,
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
  });
  const directory = resolve(dist);
  return (document) => superviseShape(document, outfile, directory);
}

// Use the same slot ledger for model operations and independent shape checks.
// A shape check never publishes content and consumes no retained storage.
export function meteredCadJobs({
  storage,
  limits,
  entries,
  shape,
  model = supervise,
  slots = {
    reserve: (record) => reserve(storage, limits, record, false, entries),
    claim: (attempt, fingerprint) => claim(storage, attempt, fingerprint),
    settle: (record, outcome) => settle(storage, record, outcome, entries),
  },
}) {
  async function execute(owner, job, signal, requestId, geometry, authorize) {
    const profile = geometry ? budget('cad', entries) : admission(job, entries);
    check(profile.name === 'heavy' && job.kind === 'cad', 'resource-limit:class', 413);
    // Dispatch the exact input reserved, even if the caller changes its copy.
    const serialized = JSON.stringify(geometry ? job.document : job);
    const inputBytes = Buffer.byteLength(serialized);
    check(inputBytes <= profile.bytes, 'resource-limit:input', 413);
    check(!signal?.aborted, 'cancelled', 409);
    const fingerprint = createHash('sha256').update(serialized).digest('hex');
    const record = {
      owner,
      actor: job.actor,
      requestId,
      instance: profile.instance,
      kind: 'cad',
      action: job.task,
      attempt: randomUUID(),
      at: Date.now(),
      fingerprint,
      inputBytes,
    };
    const space = await slots.reserve(record);
    let outcome;
    try {
      check(await slots.claim(record.attempt, fingerprint), 'not-reserved', 409);
      outcome = { dispatched: false, stopped: true, data: null, error: 'job-not-started' };
      check(!signal?.aborted, 'cancelled', 409);
      if (authorize) {
        check((await authorize()) === true, 'unverified-result', 409);
        check(!signal?.aborted, 'cancelled', 409);
      }
      const payload = JSON.parse(serialized);
      // From dispatch onward, a lost reply must retain the slot.
      outcome = undefined;
      const start = Date.now();
      const {
        error: reported,
        data,
        cpuUs,
        peakKiB,
        processingMs,
        outputBytes,
      } = geometry ? await shape(payload) : await model(payload, undefined, entries);
      // The local supervisor returns only after waiting for its child.
      const runtimeMs = Math.max(0, Date.now() - start);
      const measurement = {
        cpuUs,
        peakKiB,
        processingMs,
        outputBytes,
        runtimeMs,
        startupMs: Math.max(0, runtimeMs - processingMs),
      };
      const error = overrun(measurement, profile) ?? reported ?? (data ? null : 'worker-failed');
      outcome = { stopped: true, measurement, error };
      check(!signal?.aborted, 'cancelled', 409);
      check(!error && data, error ?? 'worker-failed', 409);
      return { record: { ...record, ceiling: space.ceiling }, data };
    } finally {
      await slots.settle(record, outcome).catch((error) => {
        // A claimed reservation that never launched has already been released.
        if (outcome?.dispatched !== false || error.message !== 'job-not-started') throw error;
      });
    }
  }
  const runModel = (owner, job, signal, requestId) => execute(owner, job, signal, requestId, false);
  return {
    runModel,
    isolated: async (...args) => (await runModel(...args)).data,
    evaluate: (owner, document, signal, requestId, actor, authorize) =>
      execute(
        owner,
        { kind: 'cad', task: 'geometry', document, actor },
        signal,
        requestId,
        true,
        authorize,
      ).then(({ data }) => data),
  };
}
