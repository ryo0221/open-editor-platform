import { expect, it } from 'vitest';
import { sampledContacts } from './sampled-contacts';
import type { CadSweepReport } from './interference';

const f = {
  kind: 'intersect' as const,
  a: ['a/b'],
  b: ['c'],
  depthMm: 2,
  crossings: 2,
  contained: 0,
};
const report: Extract<CadSweepReport, { status: 'ok' }> = {
  status: 'ok',
  samples: 5,
  hits: [
    { tick: 0, findings: [f, { ...f, a: ['a', 'b'] }] },
    { tick: 2.5, findings: [{ ...f, a: f.b, b: f.a, depthMm: 5 }] },
    { tick: 11, findings: [f] },
    { tick: 15, findings: [{ ...f, kind: 'unknown' }] },
  ],
  unchecked: [['lost']],
  stale: [],
  jumps: [],
};
it('keeps gaps and unknown samples separate and selects the deepest observation', () => {
  const runs = sampledContacts(report, [0, 2.5, 7, 11, 15]);
  expect(runs.map((r) => [r.firstTick, r.lastTick, r.count, r.peakTick, r.peak.kind])).toEqual([
    [0, 2.5, 2, 2.5, 'intersect'],
    [0, 0, 1, 0, 'intersect'],
    [11, 11, 1, 11, 'intersect'],
    [15, 15, 1, 15, 'unknown'],
  ]);
  expect(runs[0]!.peak.depthMm).toBe(5);
  expect(report.unchecked).toEqual([['lost']]);
});
it('rejects incomplete or ambiguous time grids', () => {
  for (const grid of [
    [0, 2.5, 11, 15],
    [0, 2.5, 7, 11, 11],
    [0, 2, 7, 11, 15],
    [0, NaN, 7, 11, 15],
  ])
    expect(() => sampledContacts(report, grid)).toThrow();
});
