import { expect, it } from 'vitest';
import { optimizationFixture } from '@editor-platform/simulation-core';
import { stepActions, stepSurface } from './step-study';

it('maps only active actions on the selected STEP and rejects stale face references', () => {
  const { doc } = optimizationFixture();
  const s = doc.studies[0]!;
  const source = { hash: 'step', brep: 'solid', feature: 'placement', bytes: new Uint8Array() };
  for (const item of [...doc.constraints, ...doc.loads]) {
    if ('targets' in item)
      for (const t of item.targets) {
        t.ref.featureId = source.feature;
        t.ref.name = [['brep', source.brep, '0,2,3,4']];
      }
  }
  const action = doc.loads[0]!;
  if (action.kind !== 'force') throw Error();
  action.force = [15, 0, 10];
  doc.loads.push({ id: 'gravity', name: 'g', kind: 'gravity', acceleration: [0, -9810, 0] });
  const read = () => stepActions(doc, s.id, source);
  expect(read().at(-1)).toMatchObject({ kind: 'force', value: [15, 0, 10], faces: [[0, 2, 3, 4]] });
  s.loadIds.push('gravity');
  expect(read().at(-1)).toMatchObject({ kind: 'gravity', value: [0, -9810, 0] });
  doc.bodies = [{ bodyId: 'other', materialId: doc.materialId, idealisation: 'shell' }];
  doc.bonds = [{ id: 'join', name: 'join', on: [], follower: [], tolerance: 0.01 }];
  const pair = () => stepActions(doc, s.id, { ...source, parts: [source] });
  expect(pair).toThrow();
  doc.bodies[0]!.idealisation = 'solid';
  expect(pair).not.toThrow();
  delete doc.bodies;
  delete doc.bonds;
  source.brep = 'changed';
  expect(read).toThrow();
});

it('preserves per-element surface samples and rejects malformed or untraceable fields', () => {
  const skin = {
    nodes: [0, 0, 0, 1, 0, 0, 0, 1, 0],
    triangles: [0, 1, 2],
    displacement: [3, 4, 0, 0, 0, 0, 0, 0, 0],
    mises: [1, 2, 3],
    principal: [-1, 0, 1],
  };
  const source = stepSurface(skin, 'mesh')!;
  expect(source.sampling).toEqual({ frameId: 'mesh', location: 'element-side-p2' });
  expect(source.scalars.find((s) => s.id === 'displacement')!.values[0]).toBe(5);
  expect(stepSurface(skin, '')).toBeUndefined();
  for (const invalid of [
    { mises: [1] },
    { principal: [0, NaN, 2] },
    { triangles: [0, 1, 3] },
    { displacement: [] },
  ]) {
    expect(stepSurface({ ...skin, ...invalid }, 'mesh')).toBeUndefined();
  }
});
