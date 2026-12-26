import { expect, it } from 'vitest';
import {
  applyCadOperation,
  assertCad,
  cadContentHash,
  identityPose,
  mr2ArmWingsForms,
  parameterValues,
  solveJoints,
  type CadPartVersionSource,
  type CadMotionCameraKey,
} from '@editor-platform/cad-core';
import { time, frameTime } from '@editor-platform/video-core';
import { filmCadFrame, type FilmCadInput, type FilmCadScene } from './film-cad-frame';

function setup() {
  const arm = mr2ArmWingsForms();
  const key = (atMs: number, x: number): CadMotionCameraKey => ({
    atMs,
    camera: { position: [x, -500, 100], target: [x, 0, 0], up: [0, 0, 1] },
    fovRad: 1,
  });
  const doc = applyCadOperation(arm.assembly, {
    type: 'setMotions',
    motions: [
      {
        id: 'fly',
        name: 'Fly',
        startFormId: 'form-stand',
        steps: [{ formId: 'form-flight', durationMs: 1001, easing: 'linear' }],
        camera: [key(0, 0), key(1001, 100)],
      },
    ],
  });
  assertCad(doc);
  const source: CadPartVersionSource = {
    kind: 'version',
    artifactId: 'arm',
    versionId: 'a',
    contentHash: cadContentHash(doc),
  };
  const lookup = (h: string) => arm.closure.get(h);
  const joints = solveJoints(
    doc,
    parameterValues(doc),
    lookup,
    () => undefined,
    () => true,
  ).joints;
  const input: FilmCadInput = {
    version: { ...source, content: doc },
    lookup,
    assembly: {
      joints,
      versions: Object.fromEntries(
        [...arm.closure.keys()].map((h) => [
          h,
          { state: 'available', buildHash: doc.kernelProfile.buildHash },
        ]),
      ),
    },
  };
  const scene: FilmCadScene = {
    schemaVersion: 1,
    space: 'cad-mm-z-up',
    instances: [
      {
        id: 'left',
        placement: identityPose(),
        scale: 1,
        source,
        motion: { id: 'fly', start: time(0) },
      },
      {
        id: 'right',
        placement: { translationMm: [1000, 0, 0], rotation: [0, 0, 1, 0] },
        scale: 2,
        source,
        motion: { id: 'fly', start: time(1001, 1000) },
      },
    ],
    cuts: [
      { at: time(0), instanceId: 'left' },
      { at: time(1001, 1000), instanceId: 'right' },
    ],
  };
  return { scene, input, source };
}
it('evaluates two independent CAD instances and cuts on the exact Video boundary after reload', () => {
  const { scene, input, source } = setup();
  const before = JSON.stringify(scene);
  const at = (t: ReturnType<typeof time>) => filmCadFrame(JSON.parse(before), t, () => input);
  const start = at(time(0));
  const cut = at(frameTime(30, time(30000, 1001)));
  expect(at(frameTime(29, time(30000, 1001))).camera?.instanceId).toBe('left');
  expect(cut.camera).toEqual({
    instanceId: 'right',
    position: [1000, 1000, 200],
    target: [1000, 0, 0],
    up: [0, 0, 1],
    fovRad: 1,
  });
  expect(cut.models[0]!.camera?.target).toEqual([100, 0, 0]);
  expect(cut.models[0]!.instances).not.toEqual(start.models[0]!.instances);
  expect(cut.models[1]!.instances[0]!.view).toMatchObject({
    path: ['right'],
    matrix: [-2, 0, 0, 0, 0, -2, 0, 0, 0, 0, 2, 0, 1000, 0, 0, 1],
  });
  expect(cut.models[1]!).toEqual(start.models[1]!);
  expect(at(time(3)).models[1]!.instances).not.toEqual(cut.models[1]!.instances);
  for (const fps of [24, 30, 60]) expect(at(frameTime(fps, time(fps)))).toEqual(at(time(1)));
  expect(at(time(0))).toEqual(start);
  expect(cadContentHash(input.version.content)).toBe(source.contentHash);
});
it('refuses mismatched, missing, revoked, stale, or unevaluated CAD inputs', () => {
  const { scene, input } = setup();
  const at = (resolved?: FilmCadInput) => filmCadFrame(scene, time(0), () => resolved);
  expect(() => at()).toThrow('unavailable');
  expect(() =>
    at({
      ...input,
      version: { ...input.version, content: { ...input.version.content, motions: [] } },
    }),
  ).toThrow('mismatch');
  expect(() => at({ ...input, assembly: { ...input.assembly, pending: ['a'] } })).toThrow(
    'incomplete',
  );
  expect(() => at({ ...input, lookup: (h) => ({ ...input.lookup(h)!, motions: [] }) })).toThrow(
    'part-unavailable',
  );
  expect(() => at({ ...input, version: { ...input.version, versionId: 'b' } })).toThrow('mismatch');
  expect(() => at({ ...input, lookup: () => undefined })).toThrow('incomplete');
  expect(() => at({ ...input, assembly: { versions: {} } })).toThrow('part-unavailable');
  expect(() => at({ ...input, assembly: { ...input.assembly, joints: {} } })).toThrow('joint');
  scene.instances[0]!.motion!.id = 'removed';
  expect(() => at(input)).toThrow('motion');
});
it('rejects invalid scale, duplicate identities and ambiguous cuts', () => {
  const { scene, input } = setup();
  const read = () => filmCadFrame(scene, time(0), () => input);
  scene.cuts[1]!.at = time(0);
  expect(read).toThrow('cut');
  scene.instances[1]!.id = 'left';
  expect(read).toThrow('placement');
  scene.instances[0]!.scale = 0;
  expect(read).toThrow('placement');
});
