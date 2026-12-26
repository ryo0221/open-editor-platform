import { expect, it } from 'vitest';
import {
  boundaryStudyKey,
  assess,
  trend,
  type Strength,
  stable,
  compareBoundaries,
} from './assessment';
import type { StudyRun } from './run';
import { simulationInputHash, optimizationFixture } from '@editor-platform/simulation-core';
const s: Strength = {
  mode: 'yield',
  unit: 'MPa',
  strength: 250,
  required: 2,
  conditions: '20°C isotropic tension',
  source: 'synthetic',
  applicable: true,
  halfCrackMm: 5,
  widthMm: 100,
  depthMm: 10,
  forceN: 100000,
};
it('uses independent static limits and refuses unverified and incomplete assessments', () => {
  expect(assess(s, 125, 125, 0, true)).toMatchObject({
    factor: 2,
    margin: 0,
    result: '指定基準内',
  });
  expect(assess({ ...s, strength: 0.25, unit: 'GPa' }, 126, 126, 0, true).result).toBe(
    '指定基準未達',
  );
  expect(assess({ ...s, mode: 'brittle' }, 90, 100, -10, true).factor).toBe(2.5);
  expect(assess({ ...s, mode: 'brittle' }, 120, -5, -120, true).factor).toBeUndefined();
  expect(assess(s, 100, 100, 0, false).factor).toBeUndefined();
  expect(assess(s, 0, 0, 0, true).factor).toBeUndefined();
  expect(assess({ ...s, source: '' }, 1, 1, 0, true).factor).toBeUndefined();
  const { doc } = optimizationFixture(),
    hash = simulationInputHash(doc);
  doc.materials[0].youngsModulus *= 2;
  expect(simulationInputHash(doc)).not.toBe(hash);
});
it('uses nominal tension and metres for the central crack and rejects unsupported ratios', () => {
  const crack: Strength = { ...s, mode: 'crack', strength: 40, unit: 'MPa√m' };
  const result = assess(crack, 1200, 1200, 0, true);
  expect(result.demand).toBeCloseTo(12.611, 2);
  expect(result.factor).toBeCloseTo(3.17, 2);
  expect(assess({ ...crack, widthMm: 12 }, 1, 1, 0, true).factor).toBeUndefined();
  expect(assess({ ...crack, applicable: false }, 1, 1, 0, true).factor).toBeUndefined();
});
it('keeps mesh convergence independent of the boundary comparison', () => {
  const make = (limit: number, v: number, principal = [0, 0, 0]) =>
    ({
      levels: [4, 2, 1].map((h, i) => ({
        trace: [0, 0, 0, h, principal[i], 0, 0],
        boundaryAudit: { deviation: limit },
        metrics: { 'max-von-mises': v, 'max-displacement': 0.1 },
        settings: { facetToleranceMm: limit },
        nodes: i + 1,
      })),
      status: { status: 'verified' },
    }) as unknown as StudyRun;
  const ref = make(0, 100),
    trial = make(0.3, 106);
  expect(compareBoundaries([trial], 0.02)[0].stressDeltaMPa).toBeNull();
  expect(compareBoundaries([ref, trial], 0.02)[1].stressDeltaMPa).toBe(6);
  const adjusted = make(0.3, 100, [100, 100, 100]);
  const compare = (values: number[]) =>
    compareBoundaries([make(0, 100, values), adjusted], 0.02)[1];
  const mismatch = compare([110, 110, 110]);
  expect(mismatch).toMatchObject({
    relativeToReference: { vonMises: 0, principal: 10 / 110, displacement: 0 },
    peakShiftMm: 0,
    principalDeltaMPa: -10,
    principalReady: false,
    stressDeltaMPa: 0,
    displacementDeltaMm: 0,
  });
  const brittle = { ...s, mode: 'brittle' as const, strength: 105, required: 1 };
  expect(assess(brittle, 100, 100, 0, mismatch.principalReady).factor).toBeUndefined();
  expect(compare([101, 101, 101]).principalReady).toBe(true);
  expect(compare([110, 110, 100]).principalReady).toBe(false);
  expect(compareBoundaries([adjusted], 0.02)[0].principalReady).toBe(false);
  trial.levels.forEach((l, i) => (l.metrics['max-von-mises'] = 100 + 10 * i));
  expect(trend(trial.levels).suspect).toBe(true);
  expect(stable(trial, 0.02)).toBe(false);
});

it('keeps a converged displacement of a run held for its stress peak alone (#395)', () => {
  const make = (reasons: string[]) =>
    ({
      levels: [4, 2].map((h, i) => ({
        trace: [0, 0, 0, h, 0, 0, 0],
        boundaryAudit: { deviation: 0 },
        checks: [],
        metrics: { 'max-von-mises': 100 + 30 * i, 'max-displacement': 0.1 },
        settings: { facetToleranceMm: 0 },
        nodes: i + 1,
      })),
      status: { status: 'reference', reasons },
    }) as unknown as StudyRun;
  const stress = 'convergence: max-von-mises changed 23.08% (limit 2%)';
  const delta = (reasons: string[]) =>
    compareBoundaries([make(reasons)], 0.02)[0].displacementDeltaMm;
  expect(delta([stress, 'peak-moved: the stress peak moved 3.00 mm (element size 2.00 mm)'])).toBe(
    0,
  );
  expect(delta(['peak-not-refined: element size at the stress peak 2.12 → 2.12 mm'])).toBe(0);
  // A missing level, or a failed check, still withholds it.
  expect(delta([stress, 'mesh-too-large: level 3 has 40000 nodes'])).toBeNull();
  expect(delta(['mesh-quality'])).toBeNull();
});

it('withholds a stationary peak under stalled refinement and distinguishes migration', () => {
  const sample = (r: number, x: number) => ({
    trace: [x, 0, 0, r, 105, -10, 0],
    metrics: { 'max-von-mises': 100, 'max-displacement': 0.1 },
    settings: { refinePeak: true, facetToleranceMm: 0 },
  });
  const run = {
    levels: [sample(4, 0), sample(2, 0), sample(2, 0)],
    status: { status: 'verified' },
  } as unknown as StudyRun;
  expect(trend(run.levels).steps).toEqual(['refined', 'stalled']);
  expect(stable(run, 0.02)).toBe(false);
  run.levels[2].trace![3] = 1;
  expect(stable(run, 0.02)).toBe(true);
  run.levels[2].trace![0] = 20;
  expect(trend(run.levels).steps).toEqual(['refined', 'moved']);
  expect(stable(run, 0.02)).toBe(false);
});
it.each(['yield', 'brittle'] as const)('checks both sides and equality of the %s limit', (mode) => {
  for (const strength of [199, 200, 201]) {
    const result = assess(
      { ...s, mode, strength },
      mode === 'yield' ? 100 : 75,
      mode === 'yield' ? 125 : 100,
      0,
      true,
    );
    expect(result.factor).toBeCloseTo(strength / 100, 10);
    expect(result.margin).toBeCloseTo(strength / 200 - 1, 10);
    expect(result.result).toBe(strength < 200 ? '指定基準未達' : '指定基準内');
  }
});

it('retains trials across level counts but invalidates them on material and tolerance changes', () => {
  const { doc } = optimizationFixture();
  const key = () => boundaryStudyKey(doc, doc.studies[0].id);
  const baseline = key();
  doc.mesh.facetToleranceMm = 0.3;
  doc.studies[0].convergence.levels = 3;
  expect(key()).toBe(baseline);
  doc.studies[0].convergence.tolerance /= 2;
  expect(key()).not.toBe(baseline);
  doc.studies[0].convergence.tolerance *= 2;
  doc.materials[0].youngsModulus *= 2;
  expect(key()).not.toBe(baseline);
});

it('does not use a stationary sharp-edge plateau for strength even without explicit local refinement', () => {
  const run = {
    status: { status: 'verified' },
    levels: [2, 1, 1].map((h) => ({
      settings: { facetToleranceMm: 0 },
      trace: [0, 0, 0, h, 10, 0, 0],
      metrics: { 'max-von-mises': 10, 'max-displacement': 0.5 },
      boundaryAudit: { misesEdge: { distanceMm: 0, angleDeg: 270, vertices: [1, 2] } },
    })),
  } as unknown as StudyRun;
  expect(trend(run.levels)).toMatchObject({ nearCorner: true, unresolved: true });
  expect(stable(run, 0.02)).toBe(false);
  expect(compareBoundaries([run], 0.02)[0].stressDeltaMPa).toBeNull();
});

it('requires two stable increments at a re-entrant principal peak', () => {
  const samples = [4, 2, 1].map((h, i) => ({
    settings: {},
    trace: [0, 0, 0, h, i === 0 ? 75 : 100, 0, 0],
    metrics: { 'max-von-mises': 90 },
    boundaryAudit: { principalEdge: { distanceMm: 0 }, principalPoint: [0, 0, 0] },
  })) as unknown as StudyRun['levels'];
  expect(trend(samples).unresolved).toBe(true);
  samples[0]!.trace![4] = 99;
  expect(trend(samples).unresolved).toBe(false);
  samples[2]!.boundaryAudit!.principalPoint = [0, 3, 0];
  expect(trend(samples).unresolved).toBe(true);
});
