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
