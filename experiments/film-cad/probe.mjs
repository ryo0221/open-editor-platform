// Offline verification of a flat, origin-connected assembly with version-pinned parts.
// Pass the form IDs in the intended order. Never infer motion from array order in a Host.
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import process from 'node:process';
import console from 'node:console';
import { pathToFileURL } from 'node:url';
import {
  assertCad,
  cadContentHash,
  parameterValues,
  solveJoints,
  motionStateAt,
  checkCadInterference,
  posesForJointValues,
  composePoses,
  identityPose,
  cadMotionLimits,
} from '@editor-platform/cad-core';
import { evaluateCad } from '@editor-platform/cad-kernel-occt';
import { cadKernelBuild as build } from '../../scripts/cad-kernel/build.mjs';

const [root, file, sequence, subset, divisions = '4', sample] = process.argv.slice(2);
const steps = Number(divisions);
if (!Number.isSafeInteger(steps) || steps < 1 || steps > 100)
  throw Error('Expected 1–100 intervals per transition');
if (!root || !file || !sequence)
  throw Error('root assembly.json form1,form2,... [part1,part2,...] [intervals] [sample-index]');
const base = realpathSync(root);
function read(name) {
  const path = realpathSync(resolve(base, name));
  const info = statSync(path);
  if (!path.startsWith(base + sep) || !info.isFile() || info.size > 16 * 1024 * 1024)
    throw Error('Invalid verification input');
  const body = JSON.parse(readFileSync(path, 'utf8'));
  assertCad(body);
  if (body.kernelProfile.buildHash !== 'sha256:' + build.wasmSha256) throw Error('Kernel mismatch');
  return body;
}
const assembly = read(file);
if (assembly.bodies.length || assembly.componentPatterns.length || assembly.mounts?.length)
  throw Error('Expected a flat assembly without mounts');
const ids = sequence.split(',');
if (
  ids.length < 2 ||
  ids.length > cadMotionLimits.steps + 1 ||
  ids.some((id) => !assembly.configurations?.some((f) => f.id === id && !f.mounts))
)
  throw Error('Invalid form sequence');
const last = (ids.length - 1) * steps;
const first = sample === undefined ? 0 : Number(sample);
if (!Number.isSafeInteger(first) || first < 0 || first > last) throw Error('Invalid sample index');
const motion = {
  id: 'probe',
  name: 'Probe',
  startFormId: ids[0],
  steps: ids.slice(1).map((formId) => ({ formId, durationMs: 1000, easing: 'linear' })),
};
const parts = new Map(),
  meshes = new Map();
for (const part of assembly.parts) {
  const s = part.source;
  if (s.kind !== 'version') throw Error('Pinned part required');
  const doc = read(s.artifactId);
  if (doc.components.length || cadContentHash(doc) !== s.contentHash)
    throw Error('Invalid part ' + part.id);
  parts.set(s.contentHash, doc);
}
const lookup = (hash) => parts.get(hash);
const solved = solveJoints(
  assembly,
  parameterValues(assembly),
  lookup,
  () => undefined,
  (p) => parts.has(p.contentHash),
);
if (solved.mismatch.length || Object.values(solved.joints).some((j) => j.status !== 'solved'))
  throw Error('Unresolved joint');
const doc = { ...assembly, solvedPoses: solved.poses };
const selected = subset ? subset.split(',') : assembly.parts.map((p) => p.id);
if (selected.some((id) => !assembly.parts.some((p) => p.id === id))) throw Error('Unknown part');
const dir = resolve('work/cad-kernel');
const wasmBinary = readFileSync(resolve(dir, build.wasm));
for (const [bytes, expected] of [
  [wasmBinary, build.wasmSha256],
  [readFileSync(resolve(dir, build.js)), build.jsSha256],
])
  if (createHash('sha256').update(bytes).digest('hex') !== expected)
    throw Error('Unverified kernel');
globalThis.require = createRequire(import.meta.url);
globalThis.__dirname = dir;
const { default: factory } = await import(pathToFileURL(resolve(dir, build.js)).href);
const oc = await factory({ wasmBinary });
for (const part of assembly.parts.filter((p) => selected.includes(p.id))) {
  const hash = part.source.contentHash;
  const result = await evaluateCad(oc, lookup(hash), hash);
  if (result.evaluation.status !== 'ok')
    throw Error(
      'Evaluation failed: ' +
        part.id +
        ' ' +
        result.evaluation.code +
        ' ' +
        JSON.stringify(result.evaluation).slice(0, 500),
    );
  meshes.set(hash, result.meshes);
  console.error('Evaluated', part.id);
}

// Hints only identify candidates. They never authorize skipping a kernel mesh check.
const boxes = doc.components.map((c) => {
  const [a, b] = doc.parts.find((p) => p.id === c.partId).hint.boundsMm;
  const corners = [a[0], b[0]].flatMap((x) =>
    [a[1], b[1]].flatMap((y) =>
      [a[2], b[2]].map((z) => ({ ...identityPose(), translationMm: [x, y, z] })),
    ),
  );
  return { id: c.id, corners };
});
const excluded = new Set(
  (doc.interferenceAllowances ?? [])
    .filter((x) => x.region.kind === 'pair')
    .map((x) => [x.a[0], x.b[0]].sort().join('/')),
);
function candidates(poses) {
  const world = boxes.map(({ id, corners }) => {
    const pts = corners.map((c) => composePoses(poses[id], c).translationMm);
    return {
      id,
      min: [0, 1, 2].map((k) => Math.min(...pts.map((v) => v[k]))),
      max: [0, 1, 2].map((k) => Math.max(...pts.map((v) => v[k]))),
    };
  });
  const pairs = [];
  for (let i = 0; i < world.length; i++)
    for (const y of world.slice(i + 1)) {
      const x = world[i];
      if (x.min.some((m, k) => m > y.max[k] || x.max[k] < y.min[k])) continue;
      const key = [x.id, y.id].sort().join('/');
      if (!excluded.has(key)) pairs.push(key);
    }
  return pairs;
}
for (let i = first; i <= (sample === undefined ? last : first); i++) {
  const state = motionStateAt(doc, motion, (i * 1000) / steps);
  if (!state) throw Error('Stale form');
  const result = checkCadInterference({
    batched: true,
    doc,
    joints: solved.joints,
    lookup,
    meshesOf: (h) => meshes.get(h),
    values: state.values,
  });
  const poses = posesForJointValues(doc, solved, state.values);
  console.log(
    JSON.stringify({ i, segment: state.segment, candidates: candidates(poses), ...result }),
  );
  if (
    result.status !== 'ok' ||
    result.unchecked.length ||
    result.stale.length ||
    result.findings.length
  )
    process.exitCode = 1;
}
