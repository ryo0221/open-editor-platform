import { expect, it } from 'vitest';
import { pairedDifference, surfaceMinimum, signedChange, safetyText } from './result-inspection';
import type { ResultSource } from './results';
it('reports tied surface samples in rest coordinates and leaves absent fields missing', () => {
  const s = {
    nodes: Float64Array.of(1, 2, 3, 4, 5, 6),
    scalars: [{ id: 'x', values: Float64Array.of(-2, -2) }],
  } as ResultSource;
  expect(surfaceMinimum(s, 'x')).toEqual({ value: -2, ties: 2, at: [1, 2, 3] });
  expect(surfaceMinimum(s, 'wall')).toBeUndefined();
});
it('does not infer a local or relative result from two aggregate values', () => {
  expect(signedChange(0, 2)).toBe('+2.000');
  expect(signedChange(2, 1)).toBe('-1.000');
  expect(signedChange(undefined, 1)).toBe('—');
});
it('withholds factors for held or unknown outcomes', () => {
  expect(safetyText({ result: '指定基準内', factor: 3 }, true)).toBe('△ 判定保留');
  expect(safetyText({ result: '不明', factor: 3 }, false)).toBe('— 未評価');
  expect(safetyText({ result: '指定基準未達', factor: 1 }, false)).toContain('× 未達');
});

it('requires the same input, parent mesh, ordered owner and local sample map for signed B minus A', () => {
  const a: ResultSource = {
    nodes: new Float64Array(9),
    triangles: Uint32Array.of(0, 1, 2),
    tets: new Uint32Array(),
    origin: 'A',
    sampling: {
      frameId: 'a',
      original: 'a',
      input: 'study',
      location: 'element-side-p2',
      sampleMap: 'map',
    },
    scalars: [{ id: 'vm', unit: 'MPa', label: 'stress', values: Float64Array.of(4, 6, 5) }],
  };
  const b: ResultSource = {
    ...a,
    sampling: { ...a.sampling!, frameId: 'b' },
    scalars: [{ ...a.scalars[0], values: Float64Array.of(6, 2, 4) }],
  };
  expect(pairedDifference(a, b, 'vm')).toMatchObject({
    range: [-4, 4],
    delta: -4,
    baseline: 6,
    at: 1,
  });
  for (const key of ['sampleMap', 'input', 'original'])
    expect(
      pairedDifference(a, { ...b, sampling: { ...b.sampling!, [key]: 'other' } }, 'vm'),
    ).toBeUndefined();
  expect(pairedDifference(a, { ...b, triangles: Uint32Array.of(2, 1, 0) }, 'vm')).toBeUndefined();
});
