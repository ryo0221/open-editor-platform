import { expect, it } from 'vitest';
import { boxTetMesh, optimizeMaterial, type ElasticInput } from './index';
const beam: ElasticInput = {
  mesh: boxTetMesh({ type: 'tet4', size: [40, 10, 10], divisions: [6, 3, 2] }),
  material: { youngsModulus: 210000, poissonsRatio: 0.3, density: 7.85e-9 },
  loads: [{ kind: 'face-force', faces: [1], force: [0, 0, -100] }],
  constraints: [{ faces: [0], edges: [], displacement: [0, 0, 0] }],
  solver: { tolerance: 1e-9, maxIterations: 2000 },
};
it('redistributes material in bending at fixed volume, preserving specified elements', () => {
  const out = optimizeMaterial(beam, { fraction: 0.6, iterations: 8, preserve: [0] });
  expect(out.volume).toBeCloseTo(2400, 6);
  expect(out.density[0]).toBe(1);
  expect(out.history.at(-1)!).toBeLessThan(out.history[0]);
  expect(out.density.every((x) => x >= 0.01 && x <= 1)).toBe(true);
});
it('refuses infeasible volume and failed inner solves', () => {
  expect(() => optimizeMaterial(beam, { fraction: 0.001, iterations: 1 })).toThrow(
    'insufficient-volume',
  );
  expect(() =>
    optimizeMaterial(
      { ...beam, solver: { ...beam.solver, maxIterations: 1 } },
      { fraction: 0.6, iterations: 2 },
    ),
  ).toThrow('topology-solver');
});

for (const type of ['tet4', 'tet10'] as const)
  it(
    'filters sensitivities in mm on three ' + type + ' resolutions',
    () => {
      const rows = [];
      for (const k of [2, 3, 4]) {
        const mesh = boxTetMesh({ type, size: [40, 10, 10], divisions: [2 * k, k, 1] });
        const pair = [0, 9].map((filterRadius) =>
          optimizeMaterial(
            { ...beam, mesh },
            { fraction: 0.65, iterations: 8, preserve: [0], filterRadius },
          ),
        );
        const [raw, filtered] = pair;
        for (const out of pair) {
          expect(out.volume).toBeCloseTo(2600, 6);
          expect(out.density[0]).toBe(1);
          expect(out.history.at(-1)!).toBeLessThan(out.history[0]);
        }
        const difference =
          filtered.density.reduce((sum, x, i) => sum + Math.abs(x - raw.density[i]), 0) /
          filtered.density.length;
        expect(difference).toBeGreaterThan(0.001);
        rows.push([type, k, raw.history.at(-1), filtered.history.at(-1), difference]);
      }
      if (process.env.CAD_VERIFY) process.stderr.write(JSON.stringify(rows) + '\n');
    },
    180000,
  );

it('samples solved densities at the requested stride and at the final solve without mutating results', () => {
  const options = { fraction: 0.6, iterations: 8, preserve: [0] };
  const actual = new Map<number, Float64Array>();
  const sampled = optimizeMaterial(beam, {
    ...options,
    snapshots: {
      stride: 3,
      receive(step, values) {
        actual.set(step, values.slice());
        values.fill(0);
      },
    },
  });
  expect([...actual.keys()]).toEqual([0, 3, 6, 8]);
  expect(actual.get(8)).toEqual(sampled.density);
  expect(sampled).toEqual(optimizeMaterial(beam, options));
});
