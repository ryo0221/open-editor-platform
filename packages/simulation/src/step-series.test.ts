import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { optimizationFixture } from '@editor-platform/simulation-core';
// Answers of scripts/fem-mesher/study-step.py --audit-control (Gmsh 4.15.1, NGSolve 6.2.2608)
// for the 79.60% bar: 196000 MPa, 0.3, the five load cases of load-cases.ts, cubic displacement,
// 2.5 / 2 / 1.6 / 1.28 mm.
import solved from './step-series.fixture.json';
import { discretisationRange, measureOf } from './step-errors';
import { stepLoadCases } from './load-cases';
import {
  compareStepSeries,
  assessPairRows,
  comparePairRows,
  forLoadCase,
  solveStepSeries,
  type StepSeriesAnswers,
  type StepSeriesData,
} from './step-series';
import { seriesChart } from './step-series-chart';
import { StepSeriesView } from './step-series-panel';
import type { Allowables } from './independent';

const strength: Allowables = {
  yieldMPa: 275,
  tensileMPa: 340,
  required: 2.5,
  source: 'synthetic',
  conditions: '20 C, static',
  applicable: true,
};
function compare(edit?: (data: StepSeriesData) => void, values = strength) {
  const { doc } = optimizationFixture();
  const data = forLoadCase(
    structuredClone(solved) as unknown as StepSeriesAnswers,
    stepLoadCases[0],
  );
  edit?.(data);
  return compareStepSeries(doc, doc.studies[0]!.id, data, values);
}
const [shrink, balanced] = [0, 1];

describe('three STEP series on the solved 79.60% bar in tension', () => {
  it('gives factors to the reference and the volume-balanced STEP', () => {
    const r = compare();
    expect(r.reference.holds).toEqual([]);
    const b = r.variants[balanced]!;
    expect(b.independent.holds).toEqual([]);
    for (const e of Object.values(b.errors)) expect(e.verdict).toBe('within');
    const last = b.independent.levels.at(-1)!;
    expect(b.independent.yield).toMatchObject({
      result: '指定基準内',
      factor: 275 / last.vonMises!,
    });
    expect(b.independent.brittle).toMatchObject({ factor: 340 / last.principal! });
  });

  it('holds both factors of the contracted STEP, whose displacement moved by 2.78%', () => {
    const v = compare().variants[shrink]!;
    const u = v.errors.displacement;
    expect(u.verdict).toBe('exceeded');
    expect(u.independent).toBeCloseTo(0.0278, 4);
    // Moving nodes and rebuilding the STEP agree far below the 2% limit.
    expect(u.shape).toBeCloseTo(0.0278, 3);
    expect(Math.abs(u.remesh!)).toBeLessThan(2e-4);
    expect(u.distinguishable).toBe(true);
    expect(v.independent.holds).toEqual(['変位の境界誤差超過']);
    for (const s of [v.independent, v.sensitivity!]) {
      expect(s.yield).toEqual({ result: '判定保留' });
      expect(s.brittle).toEqual({ result: '判定保留' });
    }
  });

  it('adds up: shape plus remeshing is the whole difference', () => {
    for (const v of compare().variants)
      for (const e of Object.values(v.errors))
        expect(e.shape! + e.remesh!).toBeCloseTo(e.independent!, 14);
  });
});

describe('holds', () => {
  const held = (r: ReturnType<typeof compare>, i: number) => {
    const s = r.variants[i]!.independent;
    expect(s.yield).toEqual({ result: '判定保留' });
    expect(s.brittle).toEqual({ result: '判定保留' });
    return s.holds.join();
  };
  it('needs two agreeing steps, not only the last one', () => {
    const r = compare((d) => {
      d.variants[balanced]!.series.rows[1]!.vm *= 1.03;
    });
    expect(held(r, balanced)).toContain('連続2段の収束未確認');
  });
  it('holds a difference that passes alone but not with the mesh range added', () => {
    const r = compare((d) => {
      const rows = d.variants[balanced]!.series.rows;
      // Every step stays inside 2%, and so does the plain difference (1.7%).
      const fine = d.reference.rows[3]!.vm * 1.017;
      [1.012, 0.988, 1.004, 1].forEach((k, i) => (rows[i]!.vm = fine * k));
    });
    const v = r.variants[balanced]!;
    expect(v.errors.vonMises.independent).toBeLessThan(0.02);
    expect(v.errors.vonMises.verdict).toBe('unresolved');
    expect(held(r, balanced)).toContain('ミーゼス応力はメッシュ離散化の幅を含めると');
  });
  it('holds a peak that keeps growing at one point', () => {
    const r = compare((d) => {
      d.variants[balanced]!.series.rows.forEach((row, i) => {
        row.vm = 3 * 1.1 ** i;
        row.trace.splice(0, 4, 9, 3, 3, 2 / 2 ** i);
      });
    });
    expect(r.variants[balanced]!.independent.peaks.suspect).toBe(true);
    expect(held(r, balanced)).toContain('ピーク未確定');
  });
  it('holds a peak whose elements did not become finer, however well the values agree (#395)', () => {
    const r = compare((d) => {
      const rows = d.variants[balanced]!.series.rows;
      rows[3]!.trace[3] = rows[2]!.trace[3]!;
    });
    expect(held(r, balanced)).toContain('peak-not-refined');
  });
  it('holds a load that the solver did not apply as asked', () => {
    const r = compare((d) => (d.variants[balanced]!.series.rows[3]!.asked = false));
    held(r, balanced);
  });
  it('holds when the reference itself is not resolved', () => {
    const r = compare((d) => (d.reference.rows[2]!.vm *= 1.05));
    expect(r.reference.yield).toEqual({ result: '判定保留' });
    held(r, balanced);
  });
  it('holds every comparison when the reference agrees only in its last step', () => {
    const r = compare((d) => {
      const rows = d.reference.rows;
      const fine = rows[3]!.vm;
      rows[1]!.vm = fine * 0.989;
      rows[2]!.vm = fine * 1.011;
    });
    // The difference itself would pass, with both mesh ranges added.
    expect(r.variants[balanced]!.errors.vonMises.verdict).toBe('within');
    expect(r.reference.holds).toContain('独立STEPで連続2段の収束未確認');
    const v = r.variants[balanced]!;
    for (const s of [v.independent, v.sensitivity!]) {
      expect(s.holds).toContain('基準形状が未確定：独立STEPで連続2段の収束未確認');
      expect(s.yield).toEqual({ result: '判定保留' });
      expect(s.brittle).toEqual({ result: '判定保留' });
    }
  });
  it('does not blame the reference solution for a requirement it misses', () => {
    const r = compare(undefined, { ...strength, required: 1000 });
    expect(r.variants[balanced]!.independent.holds.join()).not.toContain('基準形状が未確定');
  });
  it('holds failed quality, a reused mesh and an unproved correspondence', () => {
    expect(
      held(
        compare((d) => (d.variants[balanced]!.series.rows[3]!.quality.radius = 0.04)),
        balanced,
      ),
    ).toContain('メッシュ品質');
    for (const edit of [
      (d: StepSeriesData) =>
        (d.variants[balanced]!.series.rows[0]!.mesh = d.reference.rows[0]!.mesh),
      (d: StepSeriesData) => (d.variants[balanced]!.boundary.within = false),
      (d: StepSeriesData) => (d.variants[balanced]!.boundary.upperMm = 0.31),
    ])
      expect(held(compare(edit), balanced)).toContain('STEP間の対応');
  });
  it('holds without a strength, its source, its conditions or with a crack', () => {
    for (const change of [
      { yieldMPa: 0, tensileMPa: 0 },
      { source: ' ' },
      { conditions: '' },
      { applicable: false },
      { cracked: true },
    ]) {
      const r = compare(undefined, { ...strength, ...change });
      held(r, balanced);
      expect(r.reference.yield).toEqual({ result: '判定保留' });
    }
  });
  it('holds a requirement that only the finest mesh meets', () => {
    const levels = compare().variants[balanced]!.independent.levels;
    const required = 275 / levels.at(-1)!.vonMises! - 0.01;
    const r = compare(undefined, { ...strength, required });
    expect(held(r, balanced)).toContain('離散化の幅を含めると要求値を下回ります');
  });
  it('refuses rows of another shape, order or solver version', () => {
    for (const edit of [
      (d: StepSeriesData) => (d.variants[0]!.series.rows[1]!.hash = 'sha256:0'),
      (d: StepSeriesData) => (d.reference.rows[1]!.displacementOrder = 2),
      (d: StepSeriesData) => (d.reference.rows[1]!.solver = 'other'),
      (d: StepSeriesData) => (d.reference.rows[1]!.disp = NaN),
    ])
      expect(() => compare(edit)).toThrow();
  });
  it('keeps the independent result when one sensitivity run is missing', () => {
    const v = compare((d) => d.reference.rows[0]!.trials!.pop()).variants[balanced]!;
    expect(v.sensitivity).toBeUndefined();
    expect(v.errors.vonMises).toMatchObject({ shape: null, remesh: null, verdict: 'within' });
  });
});

it('measures the mesh range over three levels, never fewer', () => {
  const level = (vm: number) => ({ metrics: { 'max-von-mises': vm } }) as never;
  expect(
    discretisationRange([level(9), level(97), level(102), level(100)], 'vonMises'),
  ).toBeCloseTo(0.03);
  expect(discretisationRange([level(97), level(100)], 'vonMises')).toBeNull();
  expect(measureOf(undefined, 'principal')).toBeNull();
});

it('draws every solved step, breaks at a missing one and shows the same words as the data', () => {
  const r = compare();
  const v = r.variants[shrink]!;
  const series = {
    reference: r.reference,
    sensitivity: v.sensitivity,
    independent: structuredClone(v.independent),
  };
  const whole = seriesChart('displacement', series, 0.02);
  expect(whole.lines.map((l) => l.runs.length)).toEqual([1, 1, 1]);
  expect(whole.lines[0]!.points.at(-1)!.value).toBe(0);
  expect(whole.lines[2]!.points.at(-1)!.y).toBeLessThan(whole.band.top);
  series.independent.levels[1]!.displacement = null;
  const broken = seriesChart('displacement', series, 0.02).lines[2]!;
  expect(broken.points[1]).toBeNull();
  expect(broken.runs).toHaveLength(1);
  const html = renderToStaticMarkup(
    createElement(StepSeriesView, { result: r, chosen: 'shrink30' }),
  );
  expect(html).toContain('変位の境界誤差超過');
  expect(html).toContain('✕ 許容差を超過');
});

it('asks for a new STEP per shape, a mesh per size, and stops when cancelled', async () => {
  const calls: [string, Record<string, unknown>][] = [];
  const job = new AbortController();
  const post = async (path: string, body: unknown) => {
    calls.push([path, body as Record<string, unknown>]);
    return path === 'variant'
      ? {
          hash: 'h' + calls.length,
          bytes: 'b',
          boundMm: 0.3,
          correspondence: { within: true, upperMm: 0.29, correspondenceLowerMm: 0.28 },
        }
      : {};
  };
  // The last level is turned 180 degrees and moved; the centres follow, the force stays.
  const placement = { rotation: [0, 0, 1, 0], translation: [1, -3, 8] };
  const editor = {
    builds: {},
    material: {},
    loads: [],
    constraints: [],
    levels: [{ settings: {}, boundaryAudit: { placement } }],
  } as unknown as Parameters<typeof solveStepSeries>[1];
  const data = await solveStepSeries(post, editor, job.signal, () => {});
  expect(calls.filter(([p]) => p === 'variant').map(([, b]) => b.variant)).toEqual([
    'reference',
    'shrink30',
    'balanced',
  ]);
  const audits = calls.filter(([p]) => p === 'audit').map(([, b]) => b);
  // The moved shapes of the reference are requests of their own, each on the reference's mesh.
  const sizes = [2.5, 2, 1.6, 1.28];
  expect(audits.map((b) => b.size)).toEqual([
    ...sizes.flatMap((size) => [size, size, size]),
    ...sizes,
    ...sizes,
  ]);
  for (const b of audits)
    expect(b).toMatchObject({
      placement,
      actions: [
        { kind: 'fixed', faces: [[1, -13, 18, 400]] },
        {
          kind: 'cases',
          faces: [[-59, -13, 18, 400]],
          cases: stepLoadCases.map(({ id, force, moment }) => ({ id, force, moment })),
        },
      ],
    });
  const moves = [undefined, { limit: 0.3, balanced: false }, { limit: 0.3, balanced: true }];
  expect(audits.map((b) => b.moved)).toEqual([
    ...sizes.flatMap(() => moves),
    ...Array(8).fill(undefined),
  ]);
  expect(data.variants.map((v) => v.boundary.referenceHash)).toEqual(['h1', 'h1']);
  await expect(
    solveStepSeries(post, editor, job.signal, (t) => t.includes('2 mm') && job.abort()),
  ).rejects.toThrow();
});

it('keeps a within-range comparison separate from a local stress guarantee', () => {
  const { doc } = optimizationFixture();
  const data = forLoadCase(
    structuredClone(solved) as unknown as StepSeriesAnswers,
    stepLoadCases[0],
  );
  const run = (s: StepSeriesData['reference']) =>
    assessPairRows(doc, doc.studies[0]!.id, s.hash, s.rows, strength);
  const result = comparePairRows(run(data.reference), run(data.variants[balanced]!.series));
  for (const row of Object.values(result.errors)) {
    expect(row.verdict).toBe('within');
    expect(row.shape).toBeNull();
  }
  expect(result.adoption).toBe('判定保留');
});
