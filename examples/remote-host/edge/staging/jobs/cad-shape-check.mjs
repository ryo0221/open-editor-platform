import assert from 'node:assert/strict';
import process from 'node:process';
import { createHash } from 'node:crypto';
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
  const foreignId = pin(model.f03Revolve());
  foreignId.kernelProfile.id = 'foreign';
  const foreignBuild = pin(model.f03Revolve());
  foreignBuild.kernelProfile.buildHash = 'sha256:' + '0'.repeat(64);
  assert.equal(model.supportsShapeInput(ambiguous, kernel), true);
  assert.equal(model.supportsShapeInput(foreignId, kernel), false);
  assert.equal(model.supportsShapeInput(foreignBuild, kernel), false);
  for (const document of [ambiguous, foreignId, foreignBuild]) {
    assert.deepEqual(model.validateCad(document), []);
    const result = await evaluate(document);
    assert.equal(result.error, 'unverified-result');
    assert.equal(result.data, null);
  }
});

test('valid drawings, imported STEP bodies and versioned assembly references are excluded before evaluation', async (t) => {
  const { model, dir } = await plateFixture(t);
  const evaluate = await buildShapeEvaluator(dir, process.env.CAD_CSP_DIST);
  const base = pin(model.f03Revolve());
  const asset = (id, kind, mediaType) => ({
    id,
    kind,
    mediaType,
    byteLength: id.length,
    sha256: 'sha256:' + createHash('sha256').update(id).digest('hex'),
  });
  const drawing = model.applyCadOperation(base, {
    type: 'setUnderlays',
    assets: [asset('drawing', 'texture-png', 'image/png')],
    underlays: [
      {
        id: 'front-view',
        name: 'Front',
        view: 'front',
        assetId: 'drawing',
        pixels: [400, 200],
        mmPerPixel: 0.5,
        originMm: [-50, 80],
        opacity: 0.6,
      },
    ],
  });
  const imported = model.importedPartDocument(
    kernel,
    { name: 'bracket', kind: 'solid', product: { id: 'bracket', description: 'Bracket' } },
    {
      source: asset('cad', 'source-step', 'model/step'),
      brep: asset('brep', 'normalized-brep', 'model/x-occt-brep'),
    },
    { sourceUnit: 'mm', scaleToMm: 1 },
  );
  const { parts, components } = model.r2bParts(kernel).assembly;
  // Keep a local solid so an empty-body check cannot mask the external references.
  const assembly = model.applyCadOperation(base, { type: 'insertComponents', parts, components });
  for (const [name, document] of Object.entries({ drawing, imported, assembly })) {
    assert.deepEqual(model.validateCad(document), [], name);
    assert.ok(
      document.bodies.some((b) => b.state === 'active'),
      name,
    );
    assert.deepEqual(
      { id: document.kernelProfile.id, buildHash: document.kernelProfile.buildHash },
      kernel,
      name,
    );
    const report = await evaluate(document);
    assert.equal(report.error, 'unverified-result', name);
    assert.equal(report.data, null, name);
  }
  // The schema couples parts to components and imports to assets. Exercise
  // each policy check independently, without passing partial models to OCCT.
  assert.equal(model.supportsShapeInput(base, kernel), true);
  for (const [key, value] of Object.entries({
    parts,
    components,
    assets: drawing.assets,
    features: imported.features,
  })) {
    assert.equal(model.supportsShapeInput({ ...base, [key]: value }, kernel), false, key);
  }
});

test('the final shape check rejects references, incomplete results and damage on the second body', async (t) => {
  const { model } = await plateFixture(t);
  const active = [
    { id: 'a', kind: 'sheet' },
    { id: 'b', kind: 'solid' },
  ];
  const body = {
    areaMm2: 1,
    bounds: [
      [0, 0, 0],
      [1, 1, 1],
    ],
  };
  const mesh = {
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
  };
  const ok = {
    evaluation: {
      status: 'ok',
      contentHash: 'model',
      buildHash: kernel.buildHash,
      bodies: { a: { ...body, kind: 'sheet' }, b: { ...body, kind: 'solid', volumeMm3: 1 } },
    },
    meshes: active.map(({ id }) => ({ ...mesh, bodyId: id })),
  };
  const verify = (result) => model.completeShape(result, active, 'model', kernel.buildHash);
  assert.equal(verify(ok), true);
  for (const change of [
    { status: 'error' },
    { reference: {} },
    { assembly: {} },
    { contentHash: 'other' },
    { buildHash: 'other' },
    { bodies: { ...ok.evaluation.bodies, extra: body } },
  ])
    assert.equal(
      verify({ ...ok, evaluation: { ...ok.evaluation, ...change } }),
      false,
      Object.keys(change)[0],
    );
  for (const change of [
    { kind: 'sheet' },
    { areaMm2: 0 },
    { areaMm2: Infinity },
    { volumeMm3: -1 },
    { volumeMm3: NaN },
    {
      bounds: [
        [0, 0, 0],
        [1, 1, Infinity],
      ],
    },
  ]) {
    const result = globalThis.structuredClone(ok);
    Object.assign(result.evaluation.bodies.b, change);
    assert.equal(verify(result), false, Object.keys(change)[0]);
  }
  assert.equal(verify({ ...ok, meshes: [...ok.meshes, mesh] }), false);
  for (const change of [
    { bodyId: 'a' },
    { indices: [] },
    { indices: [0, 1] },
    { indices: [0, 1, 3] },
    { positions: [] },
    { positions: [0, 0, 0, 1, 0, 0, 0, 1, NaN] },
  ]) {
    const result = globalThis.structuredClone(ok);
    Object.assign(result.meshes[1], change);
    assert.equal(verify(result), false, Object.keys(change)[0]);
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
    proof: 'proof',
    requestId: 'save-1',
    action: 'save',
    artifactId: 'part',
    versionId: 'v1',
    contentHash: hash,
    reviewKey: key,
  };
  const request = {
    owner: 'one',
    actor: 'human/one',
    proof: 'proof',
    requestId: 'save-1',
    action: 'save',
    head,
    version: { contentHash: hash, content: {} },
    reviewKey: key,
  };
  const result = { ...review, contentHash: hash, reviewKey: key };
  let reply = result;
  const { verifyResult } = cadReview({
    records: {
      pending(context) {
        assert.deepEqual(context, expected);
        return true;
      },
      take(context) {
        assert.deepEqual(context, expected);
        return review;
      },
    },
    evaluate: async (owner, document, signal, requestId, actor, authorize) => {
      assert.equal(await authorize(), true);
      return reply;
    },
  });
  assert.equal(await verifyResult(request), true);
  for (const field of Object.keys(result)) {
    reply = { ...result, [field]: 'different' };
    assert.equal(await verifyResult(request), false, field);
  }
  reply = result;
  assert.equal(await verifyResult({ ...request, reviewKey: 'different' }), false);
  assert.equal(await verifyResult({ ...request, action: 'prepare' }), false);
  assert.equal(await verifyResult({ ...request, proof: undefined }), false);
  assert.equal(await verifyResult({ ...request, requestId: undefined }), false);
});

const entries = [{ kind: 'cad', jobClass: 'heavy' }];
const metrics = { cpuUs: 100, peakKiB: 234, processingMs: 1, outputBytes: 2 };
test('both CAD jobs require the heavy profile from the trusted catalog', async () => {
  const jobs = meteredCadJobs({
    storage: storage(),
    limits: limits(),
    entries: [{ kind: 'cad', jobClass: 'light' }],
  });
  await assert.rejects(jobs.evaluate('one', {}), /resource-limit:class/);
  await assert.rejects(
    jobs.isolated('one', { kind: 'cad', task: 'create' }),
    /resource-limit:class/,
  );
});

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

test('cancellation during authorization releases the slot but a lost worker reply retains it', async (t) => {
  const ledger = storage();
  const shape = t.mock.fn(async () => {
    throw Error('lost reply');
  });
  const { evaluate } = meteredCadJobs({ storage: ledger, limits: limits(), entries, shape });
  const controller = new globalThis.AbortController();
  await assert.rejects(
    evaluate('one', {}, controller.signal, 'r', 'human/one', async () => {
      controller.abort();
      return true;
    }),
    /cancelled/,
  );
  assert.equal(shape.mock.callCount(), 0);
  assert.deepEqual(ledger.get('active'), []);
  await assert.rejects(
    evaluate('one', {}, undefined, 'next', 'human/one', async () => true),
    /execution-unconfirmed/,
  );
  assert.equal(shape.mock.callCount(), 1);
  assert.equal(ledger.get('active').length, 1);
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
  // Outside the permitted distribution, alongside the executable itself.
  await writeFile(join(dir, 'private.txt'), 'outside');
  await writeFile(
    probe,
    `
    import {createSocket} from 'node:dgram';
    import {readFileSync} from 'node:fs';
    let outside = 'read';
    try { readFileSync(new URL('./private.txt', import.meta.url)); }
    catch (error) { outside = error.code; }
    const sock = createSocket('udp4');
    sock.once('error', e => console.log(JSON.stringify({
      code: e.code, outside,
      wasm: typeof WebAssembly,
      write: process.permission.has('fs.write'),
      spawn: process.permission.has('child'),
      stringsDisabled: process.execArgv.includes('--disallow-code-generation-from-strings')
    })));
    sock.bind(0, '127.0.0.1', () => { sock.close(); console.log('{}'); });
  `,
  );
  const result = await superviseShape({}, probe, process.env.CAD_CSP_DIST);
  assert.deepEqual(result.data, {
    code: 'EPERM',
    outside: 'ERR_ACCESS_DENIED',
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
