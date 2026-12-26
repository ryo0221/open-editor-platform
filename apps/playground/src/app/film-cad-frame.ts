/** Host projection for an individual Video frame. No geometry, solver state or media are persisted. */
import type { ViewInstance } from '@editor-platform/geometry-view';
import type { ArtifactVersion } from '@editor-platform/artifact-core';
import {
  cadAssemblyLimits,
  cadContentHash,
  cadMotionLimits,
  composePoses,
  expandAssembly,
  identityPose,
  poseMatrix,
  motionCameraAt,
  motionDeltas,
  motionStateAt,
  motionUnsolvedJoints,
  rotateVector,
  type CadAssemblyEvaluation,
  type CadDocument,
  type CadPartLookup,
  type CadPartVersionSource,
  type CadSolvedPose,
  type Vec3,
} from '@editor-platform/cad-core';
import { compare, subtract, time, type Time } from '@editor-platform/video-core';

export interface FilmCadInstance {
  id: string;
  source: CadPartVersionSource;
  /** Transform the CAD origin into scene space. Scale precedes this rigid pose. */
  placement: CadSolvedPose;
  scale: number;
  motion?: { id: string; start: Time };
}
export interface FilmCadScene {
  schemaVersion: 1;
  space: 'cad-mm-z-up';
  instances: readonly FilmCadInstance[];
  /** Select a placed CAD camera from this instant until the next cut. */
  cuts: readonly { at: Time; instanceId: string }[];
}

/** The Host must supply an authorized, validated immutable version and its matching
 * successful kernel evaluation, including access-checked retained versions. */
export interface FilmCadInput {
  version: Pick<
    ArtifactVersion<CadDocument>,
    'artifactId' | 'versionId' | 'contentHash' | 'content'
  >;
  lookup: CadPartLookup;
  assembly: CadAssemblyEvaluation;
}
const zero = time(0);
function checkedInput(pin: CadPartVersionSource, input: FilmCadInput | undefined) {
  if (!input || pin.kind !== 'version' || !pin.artifactId || !pin.versionId)
    throw Error('cad-version-unavailable');
  const { version, assembly, lookup } = input,
    doc = version.content;
  if (
    version.artifactId !== pin.artifactId ||
    version.versionId !== pin.versionId ||
    version.contentHash !== pin.contentHash ||
    cadContentHash(doc) !== pin.contentHash
  )
    throw Error('cad-version-mismatch');
  const parts = expandAssembly(doc, lookup);
  if (
    parts.limit ||
    parts.missing.size ||
    assembly.pending?.length ||
    assembly.poseMismatch?.length
  )
    throw Error('cad-incomplete');
  for (const [hash, part] of parts.versions) {
    const checked = assembly.versions[hash];
    if (
      checked?.state !== 'available' ||
      checked.buildHash !== doc.kernelProfile.buildHash ||
      part.kernelProfile.buildHash !== checked.buildHash ||
      cadContentHash(part) !== hash
    )
      throw Error('cad-part-unavailable');
  }
  return { doc, parts, joints: assembly.joints ?? {} };
}
function scaled([x, y, z]: Vec3, scale: number): Vec3 {
  const v: Vec3 = [x * scale, y * scale, z * scale];
  if (!v.every(Number.isFinite)) throw Error('cad-transform');
  return v;
}
function world(model: FilmCadInstance, local: CadSolvedPose) {
  const pose = composePoses(model.placement, {
    ...local,
    translationMm: scaled(local.translationMm, model.scale),
  });
  if (!pose.translationMm.every(Number.isFinite)) throw Error('cad-transform');
  return pose;
}
export function filmCadFrame(
  scene: FilmCadScene,
  at: Time,
  resolve: (pin: CadPartVersionSource) => FilmCadInput | undefined,
) {
  if (
    scene.schemaVersion !== 1 ||
    scene.space !== 'cad-mm-z-up' ||
    compare(at, zero) < 0 ||
    !scene.instances.length ||
    scene.instances.length > cadAssemblyLimits.components ||
    scene.cuts.length > cadMotionLimits.cameraKeys
  )
    throw Error('cad-scene');
  const ids = new Set<string>();
  let count = 0;
  const models = scene.instances.map((model) => {
    const { id, placement, scale, motion, source } = model;
    if (
      !id ||
      ids.has(id) ||
      !(scale > 0) ||
      !Number.isFinite(scale) ||
      placement.translationMm.length !== 3 ||
      placement.rotation.length !== 4 ||
      ![...placement.translationMm, ...placement.rotation].every(Number.isFinite) ||
      Math.abs(Math.hypot(...placement.rotation) - 1) > 1e-9
    )
      throw Error('cad-placement');
    ids.add(id);
    const { doc, parts, joints } = checkedInput(source, resolve({ ...source }));
    count += 1 + parts.occurrences.length;
    if (count > cadAssemblyLimits.instances) throw Error('limit-instances');
    const action = motion && doc.motions?.find((m) => m.id === motion.id);
    if (motion && (!action || compare(motion.start, zero) < 0)) throw Error('cad-motion');
    // CAD clamps to endpoint poses. Convert the absolute offset once, without rounding each frame.
    const local = motion ? subtract(at, motion.start) : zero;
    const ms = (1000 * local.value) / local.timescale;
    const state = action && motionStateAt(doc, action, ms);
    if ((action && !state) || motionUnsolvedJoints(doc, joints, state?.mounts).length)
      throw Error('cad-joint');
    const changes = state && motionDeltas(doc, joints, state.values, state.mounts);
    function instance(path: string[], contentHash: string, pose: CadSolvedPose) {
      // Scale the three local basis columns, never the world translation.
      const matrix = poseMatrix(world(model, pose)).map((n, i) => (i < 12 ? n * scale : n));
      if (!matrix.every(Number.isFinite)) throw Error('cad-transform');
      const view: ViewInstance = { path: [id, ...path], matrix, selected: false };
      return { contentHash, view };
    }
    const placed = parts.occurrences.map(({ path, part, pose }) => {
      const change = changes?.get(path[0]!);
      return instance(path, part.source.contentHash, change ? composePoses(change, pose) : pose);
    });
    const lens = motionCameraAt(action?.camera, ms);
    const point = (translationMm: Vec3) =>
      world(model, { ...identityPose(), translationMm }).translationMm;
    const camera = lens && {
      position: point(lens.camera.position),
      target: point(lens.camera.target),
      up: rotateVector(placement.rotation, lens.camera.up),
      fovRad: lens.fovRad,
    };
    return {
      id,
      scale,
      camera,
      instances: [instance([], source.contentHash, identityPose()), ...placed],
    };
  });
  let active;
  for (const [i, cut] of scene.cuts.entries()) {
    const selected = models.find((m) => m.id === cut.instanceId);
    if (
      !selected?.camera ||
      (i === 0 ? compare(cut.at, zero) !== 0 : compare(scene.cuts[i - 1]!.at, cut.at) >= 0)
    )
      throw Error('cad-cut');
    if (compare(cut.at, at) <= 0) active = { instanceId: selected.id, ...selected.camera };
  }
  return { models, camera: active };
}
