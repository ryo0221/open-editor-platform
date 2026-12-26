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
import {
  filmCadFrame,
  type FilmCadInput,
  type FilmCadScene,
  type FilmCadSceneV2,
  type PlacementKey,
} from './film-cad-frame';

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

it('travels in world mm independently of scale and local motion, carrying the mounted camera', () => {
  const { scene, input } = setup();
  const key: PlacementKey = {
    id: 'turn',
    at: time(1001, 1000),
    placement: { translationMm: [2000, 0, 0], rotation: [0, 0, 0, 1] },
    easing: 'linear',
  };
  const moving: FilmCadSceneV2 = {
    ...scene,
    schemaVersion: 2,
    instances: [scene.instances[0]!, { ...scene.instances[1]!, placementKeys: [key] }],
  };
  const json = JSON.stringify(moving);
  const frame = (index: number) =>
    filmCadFrame(JSON.parse(json), frameTime(index, time(30000, 1001)), () => input);
  const half = frame(15);
  expect(half.models[0]).toEqual(
    filmCadFrame(scene, frameTime(15, time(30000, 1001)), () => input).models[0],
  );
  const model = half.models[1]!;
  expect(model.instances[0]!.view.matrix.slice(12)).toEqual([1500, 0, 0, 1]);
  expect(model.camera!.position[0]).toBeCloseTo(2500);
  expect(model.camera!.position[1]).toBeCloseTo(0);
  expect(frame(30).camera).toMatchObject({
    instanceId: 'right',
    position: [2000, -1000, 200],
    target: [2000, 0, 0],
  });
  expect(frame(60).camera?.target).toEqual([2200, 0, 0]);
  expect(frame(0)).toEqual(filmCadFrame(scene, time(0), () => input));
  expect(frame(15)).toEqual(half);
  expect(JSON.stringify(moving)).toEqual(json);
});

it('preserves holds and shortest rotations and rejects ambiguous placement paths before playback', () => {
  const { scene, input } = setup();
  const first = { id: 'wait', at: time(1), placement: identityPose(), easing: 'linear' as const };
  const last = { id: 'move', at: time(3), placement: identityPose(), easing: 'easeInOut' as const };
  last.placement.rotation = [0, 0, 0, -1];
  last.placement.translationMm = [1000, 0, 0];
  const keys = [first, last];
  const model = { ...scene.instances[0]!, placementKeys: keys };
  const moving = { ...scene, schemaVersion: 2 as const, instances: [model, scene.instances[1]!] };
  const at = (t = 0) =>
    filmCadFrame(moving, time(t, 2), () => input).models[0]!.instances[0]!.view.matrix;
  expect(at(1)).toEqual(at(0));
  expect(at(2)).toEqual(at(0));
  expect(at(3)[12]).toBeCloseTo((1000 * (1 - Math.cos(Math.PI / 4))) / 2);
  expect(at(4).slice(0, 12)).toEqual(at(0).slice(0, 12));
  expect(at(6)[12]).toBe(1000);
  expect(() => filmCadFrame({ ...moving, schemaVersion: 1 }, time(0), () => input)).toThrow(
    'cad-placement',
  );
  last.id = first.id;
  expect(() => at()).toThrow('cad-placement-key');
  last.id = 'move';
  last.at = first.at;
  expect(() => at()).toThrow('cad-placement-key');
  last.at = time(3);
  last.placement.rotation[3] = 0;
  expect(() => at()).toThrow('cad-placement-key');
});
