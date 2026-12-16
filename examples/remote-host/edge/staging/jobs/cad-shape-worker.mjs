// One isolated evaluation. The launcher fixes the distribution at build time.
// Only the candidate document is read from stdin. No references are resolved.
import { contentHash } from '@editor-platform/artifact-core';
import { cadContentHash, validateCad } from '@editor-platform/cad-core';
import { evaluateCad } from '@editor-platform/cad-kernel-occt';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';

function pinned(name, digest) {
  const bytes = readFileSync(join(process.argv[2], name));
  if (createHash('sha256').update(bytes).digest('hex') !== digest)
    throw Error('kernel-digest-mismatch');
  return bytes;
}

async function evaluate(build) {
  const document = JSON.parse(readFileSync(0, 'utf8'));
  const buildHash = 'sha256:' + build.wasmSha256;
  if (
    validateCad(document).length ||
    document.kernelProfile.id !== build.id ||
    document.kernelProfile.buildHash !== buildHash ||
    document.parts.length ||
    document.components.length ||
    document.assets.length ||
    document.features.some((f) => f.type === 'imported')
  )
    return null;
  const active = document.bodies.filter((b) => b.state === 'active');
  if (!active.length) return null;

  // Import the exact verified bytes, never reopen a loader path after checking it.
  const loader = pinned(build.js, build.jsSha256);
  const wasmBinary = pinned(build.wasm, build.wasmSha256);
  // Emscripten probes this CommonJS global even with an in-memory Wasm.
  globalThis.__dirname = '';
  const { default: factory } = await import(
    'data:text/javascript;base64,' + loader.toString('base64')
  );
  const oc = await factory({ wasmBinary, print() {}, printErr() {} });
  const modelHash = cadContentHash(document);
  const { evaluation, meshes } = await evaluateCad(oc, document, modelHash);
  if (
    evaluation.status !== 'ok' ||
    evaluation.reference ||
    evaluation.assembly ||
    evaluation.contentHash !== modelHash ||
    evaluation.buildHash !== buildHash ||
    Object.keys(evaluation.bodies).length !== active.length ||
    meshes.length !== active.length
  )
    return null;
  const byId = new Map(meshes.map((m) => [m.bodyId, m]));
  for (const { id, kind } of active) {
    const body = evaluation.bodies[id];
    const mesh = byId.get(id);
    if (
      body?.kind !== kind ||
      !Number.isFinite(body.areaMm2) ||
      body.areaMm2 <= 0 ||
      (kind === 'solid' && (!Number.isFinite(body.volumeMm3) || body.volumeMm3 <= 0)) ||
      !body.bounds.flat().every(Number.isFinite) ||
      !mesh?.indices.length ||
      mesh.indices.length % 3 ||
      !mesh.positions.length ||
      !mesh.positions.every(Number.isFinite) ||
      mesh.indices.some((i) => i >= mesh.positions.length / 3)
    )
      return null;
  }
  return {
    contentHash: await contentHash(document),
    modelHash,
    reviewKey: build.reviewKey,
    geometryDigest: evaluation.geometryDigest,
    bodyCount: active.length,
  };
}

export async function runShape(build) {
  const result = await evaluate(build).catch(() => null);
  process.stdout.write(JSON.stringify(result ?? { error: 'unverified-result' }));
}
