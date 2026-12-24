import { expect, it } from 'vitest';
import { auditNormals } from './surface-fit';
it('rejects excessive normal rotation away from ends and midpoint', () => {
  const report = {
    intervals: 0,
    worstEdge: [] as number[],
    worstT: 0,
    maxAngleDeg: 0,
    angleBoundDeg: 0,
  };
  const difference = (t: number) =>
    (Math.abs(Math.atan2(14 * t, 1 - t) - Math.atan2(5 * t, 1 - t)) * 180) / Math.PI;
  for (const t of [0, 0.5, 1]) expect(difference(t)).toBeLessThan(18);
  expect(difference(0.125)).toBeGreaterThan(18.2);
  expect(() =>
    auditNormals(
      [
        [1, 0, 0],
        [1, 0, 0],
      ],
      [
        [0, 5, 0],
        [0, 14, 0],
      ],
      1,
      2,
      report,
    ),
  ).toThrow(/fit-normal: 1,2 t=0\.[12]/);
  expect(report.intervals).toBeGreaterThan(1);
});
