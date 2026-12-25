import { expect, it } from 'vitest';
import { surfaceMinimum, signedChange, safetyText } from './result-inspection';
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
