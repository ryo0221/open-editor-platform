import assert from 'node:assert/strict';
import process from 'node:process';
import { copyFile, appendFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import {
  cadCspBuild,
  profileOf,
  distributionKey,
} from '../../../../../scripts/cad-kernel/distribution.mjs';
import { contentHash } from '../../../../../work/remote-host/sdk/index.js';
import { plateFixture } from './cad-plate-fixture.mjs';
import { limits, storage, superviseShape } from './testing.mjs';
import { cadReview } from './cad-review.mjs';
import { buildShapeEvaluator, meteredCadJobs } from './cad-shape-local.mjs';

const kernel = profileOf(cadCspBuild);
function pin(document) {
  Object.assign(document.kernelProfile, kernel);
  return document;
}
test('a fresh isolated kernel verifies a revolved part, two active bodies and a sheet', async (t) => {
  const { model, dir } = await plateFixture(t);
  const evaluate = await buildShapeEvaluator(dir, process.env.CAD_CSP_DIST);
  for (const [document, count] of [
    [model.f03Revolve(), 1],
    [model.f05Dependencies(), 2],
    [model.f17Sheets('extrude'), 1],
  ]) {
    const report = await evaluate(pin(document));
    t.diagnostic(JSON.stringify(report));
    assert.equal(report.error, null);
    assert.equal(report.data.reviewKey, distributionKey(cadCspBuild));
    assert.equal(report.data.modelHash, model.cadContentHash(document));
    assert.equal(report.data.contentHash, await contentHash(document));
    assert.match(report.data.geometryDigest, /^sha256:[0-9a-f]{64}$/);
    assert.equal(report.data.bodyCount, count);
  }
});

test('structural validation alone cannot authorize an ambiguous edge after a cut', async (t) => {
  const { model, dir } = await plateFixture(t);
  const evaluate = await buildShapeEvaluator(dir, process.env.CAD_CSP_DIST);
  const ambiguous = pin(model.f12Fillet('split'));
  assert.deepEqual(model.validateCad(ambiguous), []);
  for (const document of [
    ambiguous,
    model.f03Revolve(),
    { ...pin(model.f03Revolve()), assets: [{}] },
  ]) {
    const result = await evaluate(document);
    assert.equal(result.error, 'unverified-result');
    assert.equal(result.data, null);
  }
});

test('a review is specific to the final model, its geometry, the distribution and the current owner action', async () => {
  const head = { kind: 'cad', artifactId: 'part', versionId: 'v1' };
  const hash = 'a'.repeat(64);
  const review = { modelHash: hash, geometryDigest: 'sha256:' + 'b'.repeat(64) };
  const key = distributionKey(cadCspBuild);
  const expected = {
    owner: 'one',
    actor: 'human/one',
    action: 'save',
    artifactId: 'part',
    versionId: 'v1',
    contentHash: hash,
    reviewKey: key,
  };
  const request = {
    owner: 'one',
    actor: 'human/one',
    action: 'save',
    head,
    version: { contentHash: hash, content: {} },
    reviewKey: key,
  };
  const result = { ...review, contentHash: hash, reviewKey: key };
  let reply = result;
  const { verifyResult } = cadReview({
    observed: (context) => {
      assert.deepEqual(context, expected);
      return review;
    },
    evaluate: async () => reply,
  });
  assert.equal(await verifyResult(request), true);
  for (const field of Object.keys(result)) {
    reply = { ...result, [field]: 'different' };
    assert.equal(await verifyResult(request), false, field);
  }
  reply = result;
  assert.equal(await verifyResult({ ...request, reviewKey: 'different' }), false);
});

const entries = [{ kind: 'cad', jobClass: 'heavy' }];
const metrics = { cpuUs: 100, peakKiB: 234, processingMs: 1, outputBytes: 2 };
test('model and geometry share one owner slot and two heavy reservations, including failed evaluation', async () => {
  const ledger = storage();
  const cap = limits();
  cap.personDay.wallMs = 60000;
  let attempt;
  const { evaluate, isolated } = meteredCadJobs({
    storage: ledger,
    limits: cap,
    entries,
    model: async () => ({ ...metrics, data: {} }),
    shape: async () => {
      [{ attempt }] = ledger.get('active');
      await assert.rejects(isolated('one', { kind: 'cad', task: 'create' }), /concurrency/);
      return { ...metrics, error: 'unverified-result', data: null };
    },
  });
  await isolated('one', { kind: 'cad', task: 'create' });
  await assert.rejects(evaluate('one', {}, undefined, 'request', 'human/one'), /unverified-result/);
  const record = ledger.get('attempt:' + attempt);
  assert.equal(record.class, 'heavy');
  assert.deepEqual(record.charge, { wallMs: 30000, storageBytes: 0 });
  assert.equal(record.requestId, 'request');
  assert.equal(record.actor, 'human/one');
  assert.equal(record.instance.memoryMib, 1024);
  const outcome = ledger.get('result:' + attempt);
  assert.equal(outcome.result, 'unverified-result');
  assert.equal(outcome.measurement.cpuUs, metrics.cpuUs);
  assert.equal(outcome.measurement.peakKiB, metrics.peakKiB);
  assert.deepEqual(ledger.get('active'), []);
  await assert.rejects(evaluate('one', {}), /personDay:wallMs/);
});

test('missing measurements retain the slot, oversized and cancelled inputs never launch', async () => {
  const ledger = storage();
  let calls = 0;
  const { evaluate } = meteredCadJobs({
    storage: ledger,
    limits: limits(),
    entries,
    shape: async () => {
      calls++;
      return { data: {} };
    },
  });
  await assert.rejects(
    evaluate('one', { input: 'x'.repeat(6 * 1024 * 1024) }),
    /resource-limit:input/,
  );
  await assert.rejects(evaluate('one', {}, globalThis.AbortSignal.abort()), /cancelled/);
  const controller = new globalThis.AbortController();
  const pending = evaluate('one', {}, controller.signal);
  controller.abort();
  await assert.rejects(pending, /cancelled/);
  assert.deepEqual(ledger.get('active'), []);
  assert.equal(calls, 0);
  await assert.rejects(evaluate('one', {}), /execution-unconfirmed/);
  await assert.rejects(evaluate('one', {}), /concurrency/);
  assert.equal(calls, 1);
});

test('a changed loader or Wasm fails even with the correct document profile', async (t) => {
  const { model, dir } = await plateFixture(t);
  const document = pin(model.f03Revolve());
  const evaluate = await buildShapeEvaluator(dir, dir);
  const { js, wasm } = cadCspBuild;
  // Both variants remain executable. Only pin verification should refuse them.
  await copyFile(join(process.env.CAD_CSP_DIST, js), join(dir, js));
  await appendFile(join(dir, js), '\n');
  await copyFile(join(process.env.CAD_CSP_DIST, wasm), join(dir, wasm));
  assert.equal((await evaluate(document)).error, 'unverified-result');
  await copyFile(join(process.env.CAD_CSP_DIST, js), join(dir, js));
  // An empty custom section named 'xy'.
  await appendFile(join(dir, wasm), new Uint8Array([0, 3, 2, 120, 121]));
  assert.equal((await evaluate(document)).error, 'unverified-result');
});

test('the Host rejects over-budget geometry even when the worker reports success', async () => {
  for (const [name, amount, reason] of [
    ['cpuUs', 20000001, 'cpu'],
    ['peakKiB', 1048577, 'memory'],
    ['processingMs', 30001, 'time'],
    ['outputBytes', 6291457, 'output'],
  ]) {
    const { evaluate } = meteredCadJobs({
      storage: storage(),
      limits: limits(),
      entries,
      shape: async () => ({ ...metrics, [name]: amount, data: {} }),
    });
    await assert.rejects(evaluate('one', {}), { message: 'resource-limit:' + reason });
  }
});

test('the shape process allows Wasm but denies sockets, writes, child processes and JS code generation', async (t) => {
  const { dir } = await plateFixture(t);
  const probe = join(dir, 'isolation.mjs');
  await writeFile(
    probe,
    `
    import {createSocket} from 'node:dgram';
    const sock = createSocket('udp4');
    sock.once('error', e => console.log(JSON.stringify({
      code: e.code,
      wasm: typeof WebAssembly,
      write: process.permission.has('fs.write'),
      spawn: process.permission.has('child'),
      stringsDisabled: process.execArgv.includes('--disallow-code-generation-from-strings')
    })));
    sock.bind(0, '127.0.0.1', () => { sock.close(); console.log('{}'); });
  `,
  );
  const result = await superviseShape({}, probe, dir);
  assert.deepEqual(result.data, {
    code: 'EPERM',
    wasm: 'object',
    write: false,
    spawn: false,
    stringsDisabled: true,
  });
});

test('the executed document matches the reservation even when the caller changes its copy', async () => {
  const { evaluate } = meteredCadJobs({
    storage: storage(),
    limits: limits(),
    entries,
    shape: async (doc) => ({ ...metrics, data: doc }),
  });
  const document = { parameters: [{ value: 120 }] };
  const pending = evaluate('one', document);
  document.parameters[0].value = 121;
  assert.equal((await pending).parameters[0].value, 120);
});
