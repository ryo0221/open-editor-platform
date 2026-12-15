// Opt-in local check. No artifacts, grants or kernel binaries are published.
// The isolated job checks the model. A separate consumer of its exact result
// evaluates only the repository's plate fixture with the real pinned kernel.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL, URL } from 'node:url';
import { cadKernelBuild as spec } from '../../../../../scripts/cad-kernel/build.mjs';
import { contentHash, createHeadless } from '../../../../../work/remote-host/sdk/index.js';
import { checkNative } from './cad-browser-check.mjs';
import { admission } from './limits.mjs';
import { supervise } from './testing.mjs';

const kernel = { id: spec.id, buildHash: 'sha256:' + spec.wasmSha256 };
const kind = 'cad';
const entries = [{ kind, jobClass: 'heavy' }];
const inputs = { timeZone: 'UTC', kernel };
const baseOf = ({ artifactId, versionId, contentHash, content }) => ({
  base: { artifactId, versionId, contentHash },
  content,
});
async function job(task, args, expected = null) {
  const actor = task === 'accept' || task === 'undo' ? 'human/owner' : 'agent/proposer';
  const request = { task, inputs, kind, actor, ...args };
  const budget = admission(request, entries);
  assert.equal(budget.name, 'heavy');
  const result = await supervise(request, undefined, entries);
  assert.equal(result.error, expected, task + ' ' + result.error);
  assert.ok(result.peakKiB > 0 && result.cpuUs > 0);
  return result.data;
}
const proposal = (edit) => ({
  id: 'width',
  summary: 'Change width',
  operations: [{ id: 'cad.edits', version: '1.0.0', input: { edits: JSON.stringify([edit]) } }],
});
const dimension = proposal({ type: 'setParameter', parameterId: 'W', value: 100 });

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'cad-model-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const outfile = join(dir, 'model.mjs');
  await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('.', import.meta.url)),
      contents: `export { applyCadOperation, cadContentHash, f02Plate, f02Volume } from '@editor-platform/cad-core';
      export { commitVersion, createArtifact } from '@editor-platform/artifact-core';
      export { createKernelHost } from '@editor-platform/cad-kernel-occt';`,
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
  });
  const model = await import(pathToFileURL(outfile).href);
  const content = model.f02Plate();
  content.kernelProfile = { ...content.kernelProfile, ...kernel };
  const sdk = await createHeadless(inputs);
  assert.ok(sdk.validate(kind, content));
  const artifact = model.createArtifact(kind, 'Plate', content);
  const [parent] = (await model.commitVersion(artifact, 'human/owner', 'create')).versions;
  assert.equal(parent.contentHash, await contentHash(content));
  return { model, parent, current: baseOf(parent), dir };
}

function verify(bytes, digest) {
  if (createHash('sha256').update(bytes).digest('hex') !== digest)
    throw Error('kernel digest mismatch');
  return bytes;
}

test('CAD model jobs refuse a foreign kernel, prohibited edit, substituted candidate and invalid history', async (t) => {
  assert.throws(() => admission({ task: 'create', kind }), /class/);
  const { current, parent } = await fixture(t);
  const created = await job('create', {});
  assert.equal(created.version.content.kernelProfile.buildHash, kernel.buildHash);
  const wrong = { ...kernel, buildHash: 'sha256:' + 'a'.repeat(64) };
  await job(
    'prepare',
    { current, proposal: dimension, inputs: { ...inputs, kernel: wrong } },
    'invalid-content',
  );
  await job(
    'prepare',
    { current, proposal: proposal({ type: 'insertImportedBody' }) },
    'not-writable',
  );
  const { prepared } = await job('prepare', { current, proposal: dimension });
  await job(
    'accept',
    { current, prepared: { ...prepared, result: parent.content } },
    'result-changed',
  );
  const { version } = await job('accept', { current, prepared });
  await job(
    'undo',
    { current: baseOf(version), parent: { ...parent, contentHash: version.contentHash } },
    'invalid-history',
  );
});

test('the pinned CAD kernel measures the proposed, accepted and undone plate', async (t) => {
  const dist = process.env.CAD_OCCT_DIST;
  assert.ok(dist, 'Set CAD_OCCT_DIST to the pinned release directory');
  const { model, parent, current, dir } = await fixture(t);
  const wasm = verify(await readFile(join(dist, spec.wasm)), spec.wasmSha256);
  const loader = verify(await readFile(join(dist, spec.js)), spec.jsSha256);
  assert.throws(() => verify(wasm, spec.jsSha256), /digest mismatch/);
  const path = join(dir, 'loader.mjs');
  // The pinned Emscripten module uses CommonJS names under Node.
  const prelude =
    "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url); const __dirname = import.meta.dirname;\n";
  await writeFile(path, prelude + loader.toString('utf8'), { flag: 'wx' });
  const { default: factory } = await import(pathToFileURL(path).href);
  const oc = await factory({ wasmBinary: wasm });
  let result;
  const handle = model.createKernelHost({
    load: async () => oc,
    post(message) {
      if (message.type !== 'progress') result = message;
    },
    yieldTask: async () => {},
  });
  await handle({
    type: 'init',
    build: { buildHash: kernel.buildHash, moduleUrl: '', wasmUrl: '' },
  });
  assert.equal(result.type, 'ready');
  let generation = 0;
  async function measure(content, width) {
    result = undefined;
    const requestId = String(++generation);
    await handle({
      type: 'evaluate',
      requestId,
      generation,
      baseHash: '',
      candidateHash: model.cadContentHash(content),
      document: content,
    });
    assert.equal(result?.requestId, requestId);
    assert.equal(result.type, 'result');
    assert.equal(result.evaluation.status, 'ok');
    assert.equal(result.evaluation.contentHash, model.cadContentHash(content));
    assert.equal(result.evaluation.buildHash, kernel.buildHash);
    const { plate } = result.evaluation.bodies;
    assert.equal(plate.kind, 'solid');
    assert.ok(Math.abs(plate.bounds[1][0] - width) < 1e-6);
    assert.ok(Math.abs(plate.volumeMm3 - model.f02Volume(width)) < 1e-7 * model.f02Volume(width));
    const mesh = result.meshes.find((m) => m.bodyId === 'plate');
    assert.ok(mesh.indices.length > 0 && mesh.indices.length % 3 === 0);
    t.diagnostic(
      JSON.stringify({
        widthMm: width,
        volumeMm3: plate.volumeMm3,
        triangles: mesh.indices.length / 3,
      }),
    );
    return { evaluation: result.evaluation, meshes: result.meshes };
  }
  await measure(parent.content, 80);
  const { prepared } = await job('prepare', { current, proposal: dimension });
  await measure(prepared.result, 100);
  const { version } = await job('accept', { current, prepared });
  assert.equal(version.contentHash, prepared.record.resultHash);
  assert.equal(version.parentVersionId, parent.versionId);
  const accepted = await measure(version.content, 100);
  const changed = model.applyCadOperation(version.content, {
    type: 'setParameter',
    parameterId: 'W',
    value: 120,
  });
  const candidate = await measure(changed, 120);
  const draft = await checkNative(t, {
    content: version.content,
    kernel,
    wasm,
    loader,
    shapes: [accepted, candidate],
  });
  assert.equal(model.cadContentHash(draft), model.cadContentHash(changed));
  const { version: restored } = await job('undo', { current: baseOf(version), parent });
  assert.equal(restored.parentVersionId, version.versionId);
  assert.equal(restored.contentHash, parent.contentHash);
  await measure(restored.content, 80);
});
