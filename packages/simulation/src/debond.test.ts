import { it, expect } from 'vitest';
import { debond } from './debond';
const spec = {
  thickness: '0.2',
  temperature: '20',
  normal: '10',
  shear: '20',
  source: 'fixture',
  evidence: 'measured' as const,
  range: 'ambient',
  confirmed: true,
};
const peak = { normalMPa: 3, shearMPa: 8 };
it('separates tension and shear, excluding compressive traction', () => {
  expect(debond(spec, [peak, peak], false, 0.02).factor).toBe(2);
  const compression = { normalMPa: -5, shearMPa: 8 };
  expect(debond(spec, [compression, compression], false, 0.02).factor).toBe(2.5);
});
it('withholds unqualified or unresolved interface results', () => {
  for (const change of [
    { source: '' },
    { temperature: '' },
    { shear: 'NaN' },
    { confirmed: false },
  ])
    expect(debond({ ...spec, ...change }, [peak, peak], false, 0.02).factor).toBeNull();
  for (const prior of [undefined, { normalMPa: 2, shearMPa: 8 }, {}])
    expect(debond(spec, [prior, peak], false, 0.02).factor).toBeNull();
  expect(debond(spec, [peak, peak], true, 0.02).factor).toBeNull();
});

it('keeps reference and synthetic multipliers out of measured safety factors', () => {
  for (const evidence of ['synthetic', 'reference', undefined] as const) {
    const result = debond({ ...spec, evidence }, [peak, peak], false, 0.02);
    expect(result.multiplier).toBe(2);
    expect(result.factor).toBeNull();
  }
});

it('retains an unresolved shear change across the last two refinements', () => {
  const spike = { ...peak, shearMPa: 12 };
  expect(debond(spec, [spike, peak, peak], false, 0.02).factor).toBeNull();
  expect(debond(spec, [spike, peak, peak, peak], false, 0.02).factor).toBe(2);
  expect(debond(spec, [peak, peak], false, Infinity).factor).toBeNull();
});

it('checks the declared test interval before reporting a load multiplier', () => {
  const bounded = { ...spec, minimumC: '-10', maximumC: '20' };
  expect(debond(bounded, [peak, peak, peak], false, 0.02).factor).toBe(2);
  for (const change of [
    { temperature: '21' },
    { temperature: '-11' },
    { minimumC: '' },
    { maximumC: 'Infinity' },
  ]) {
    const result = debond({ ...bounded, ...change }, [peak, peak, peak], false, 0.02);
    expect(result.factor).toBeNull();
    expect(result.multiplier).toBeNull();
  }
});

it('rejects a partial or inapplicable bondline test interval', () => {
  const bounded = { ...spec, minimumThickness: '0.2', maximumThickness: '0.3' };
  expect(debond(bounded, [peak, peak, peak], false, 0.02).factor).toBe(2);
  for (const change of [
    { thickness: '0.199' },
    { thickness: '0.301' },
    { minimumThickness: '' },
    { maximumThickness: '0.1' },
    { minimumThickness: '-1' },
  ]) {
    const result = debond({ ...bounded, ...change }, [peak, peak, peak], false, 0.02);
    expect(result.withinThicknessRange).toBe(false);
    expect(result.factor).toBeNull();
    expect(result.multiplier).toBeNull();
  }
});

// From CAD_DEBOND_SERIES=... python -m unittest test_step_joint -k test_pair.
// Exact affine fields (nu=0) give uniform traction on both 4 x 4 mm
// interfaces. The entire weaker plane initiates, with no unique peak point.
it('matches the analytical onset resultant and plane in a three-body STEP chain', async () => {
  const { default: series } = await import('./debond-step.fixture.json');
  // Limit surface at x=16 is (N+/160)^2 + (T/320)^2 = 1.
  for (const [normal, shear, limit] of [
    [5, 0, 160],
    [0, 4, 320],
    [3, 4, 800 / Math.sqrt(13)],
    [-3, 4, 400],
  ] as const) {
    const rows = series.filter((r) => r.normal === normal && r.shear === shear);
    expect(rows.map((r) => r.h)).toEqual([2, 1.5, 1]);
    const loads = [2, 1].map((scale, bond) => {
      const peaks = rows.map((r) => r.peaks[bond]!);
      for (const p of peaks) {
        for (const point of [p.normalPoint, p.shearPoint]) {
          expect(point[0]).toBeCloseTo(8 * (bond + 1), 5);
          for (const v of point.slice(1)) {
            expect(v).toBeGreaterThanOrEqual(-1e-6);
            expect(v).toBeLessThanOrEqual(4 + 1e-6);
          }
        }
      }
      const result = debond(
        { ...spec, evidence: 'synthetic', normal: String(10 * scale), shear: String(20 * scale) },
        peaks,
        false,
        0.02,
      );
      expect(result.converged).toBe(true);
      expect(result.factor).toBeNull();
      const onset = result.multiplier! * 16 * Math.hypot(normal, shear);
      expect(onset).toBeCloseTo(limit * scale, 4);
      return onset;
    });
    expect(loads[1]).toBeLessThan(loads[0]!);
  }
});
