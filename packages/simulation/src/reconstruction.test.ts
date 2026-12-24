import { describe, it, expect } from 'vitest';
import { boxTetMesh, nodesPerElement, optimizeMaterial } from '@editor-platform/geometry-fem';
import {
  facetProblem,
  insertFacetSolid,
  f01Empty,
  applyCadOperation,
  cadContentHash,
} from '@editor-platform/cad-core';
import { materialShell } from './reconstruction';

describe('topology reconstruction', () => {
  for (const type of ['tet4', 'tet10'] as const)
    it('clips ' + type + ' cells into a closed CAD history feature', () => {
      const mesh = boxTetMesh({ type, size: [30, 20, 15], divisions: [3, 2, 2] });
      const n = nodesPerElement(type);
      const density = Array.from({ length: mesh.elements.length / n }, (_, e) => {
        let x = 0;
        for (let i = 0; i < 4; i++) {
          const p = mesh.elements[e * n + i] * 3;
          x += mesh.nodes[p] + 0.3 * mesh.nodes[p + 1] + 0.2 * mesh.nodes[p + 2];
        }
        return x / (4 * 39);
      });
      const shell = materialShell(mesh, density, 0.411);
      expect(facetProblem(shell)).toBeUndefined();
      expect(shell.vertices.some(([x]) => x % 10 !== 0)).toBe(true);
      const doc = applyCadOperation(f01Empty(), insertFacetSolid(shell, 'result'));
      expect(cadContentHash(JSON.parse(JSON.stringify(doc)))).toBe(cadContentHash(doc));
      expect(facetProblem({ ...shell, triangles: shell.triangles.slice(1) })).toBe('facet-open');
      expect(facetProblem({ ...shell, triangles: [...shell.triangles, shell.triangles[0]] })).toBe(
        'facet-nonmanifold',
      );
    });
  it('uses quadratic shape functions for the analysis mesh', () => {
    const mesh = boxTetMesh({ type: 'tet10', size: [30, 10, 10], divisions: [3, 1, 1] });
    const out = optimizeMaterial(
      {
        mesh,
        material: { youngsModulus: 210000, poissonsRatio: 0.3, density: 7.85e-9 },
        loads: [{ kind: 'face-force', faces: [1], force: [0, 0, -100] }],
        constraints: [{ faces: [0], edges: [], displacement: [0, 0, 0] }],
        solver: { tolerance: 1e-9, maxIterations: 10000 },
      },
      { fraction: 0.7, iterations: 4 },
    );
    expect(out.history.at(-1)!).toBeLessThan(out.history[0]);
    expect(out.volume).toBeCloseTo(2100, 5);
  });
});

import {
  inspectThickness,
  simplifyFacets,
  facetVolume,
  facetRegions,
  type Vec3,
} from '@editor-platform/cad-core';
import { selectShell } from './reconstruction';
function block(x = 10, y = 10, z = 2, n = 1) {
  const mesh = boxTetMesh({ type: 'tet4', size: [x, y, z], divisions: [n, n, 1] });
  return materialShell(mesh, Array(n * n * 6).fill(1), 0.4);
}
it('shows measured thin walls, distinguishes an oblique exit and preserves a rib', () => {
  const plate = block();
  expect(inspectThickness(plate, 2).thin).toHaveLength(0);
  const measured = inspectThickness(plate, 2.1);
  expect(measured.thin).toHaveLength(4);
  expect(measured.thin.every((i) => measured.values[i] === 2)).toBe(true);
  expect(() => simplifyFacets(plate, new Set(), 10)).toThrow('simplification-tolerance');
  for (const p of plate.vertices) if (p[0] === 10 && p[2] === 2) p[2] += 6;
  expect(inspectThickness(plate, 2).unknown.length).toBeGreaterThan(0);
});
it('retains locked planar geometry while reducing triangle count and round-tripping CAD', () => {
  const s = block(10, 10, 2, 5);
  const locked = new Set(s.vertices.map((_, i) => i).filter((i) => s.vertices[i][2] === 2));
  const out = simplifyFacets(s, locked, s.triangles.length - 12);
  expect(out.after).toBeLessThan(out.before);
  expect(out.protectedFaces).toBe(50);
  expect(out.originalTopology).toEqual(out.topology);
  expect(out.delta).toBeLessThan(1e-8);
  expect(out.maxDeviation).toBe(0);
  for (const i of locked) expect(out.shell.vertices).toContainEqual(s.vertices[i]);
  const cad = applyCadOperation(f01Empty(), insertFacetSolid(out.shell, 'reduced'));
  expect(cadContentHash(cad)).toBe(cadContentHash(JSON.parse(JSON.stringify(cad))));
});
it('stops on intersecting and touching components', () => {
  for (const dx of [4, 10, 12]) {
    const s = block(),
      other = block();
    for (const p of other.vertices) p[0] += dx;
    for (const t of other.triangles) s.triangles.push(t.map((i) => i + s.vertices.length) as Vec3);
    s.vertices.push(...other.vertices);
    if (dx === 12) expect(facetRegions(s)).toHaveLength(2);
    else {
      expect(facetProblem(s)).toMatch(/intersection|coincident/);
      expect(() => simplifyFacets(s, new Set(), 10)).toThrow(/intersection|coincident/);
    }
  }
});
it('distinguishes empty, exact and over-budget surfaces', () => {
  const mesh = boxTetMesh({ type: 'tet4', size: [32, 32, 16], divisions: [32, 32, 16] });
  const field = Array(mesh.elements.length / 4).fill(1);
  const s = materialShell(mesh, field, 0.2);
  expect(s.triangles).toHaveLength(8192);
  expect(facetProblem({ ...s, triangles: [...s.triangles, s.triangles[0]] })).toBe('facet-count');
  expect(facetProblem({ ...s, vertices: Array(8193).fill([0, 0, 0]) })).toBe('facet-count');
  expect(() => materialShell(mesh, field.fill(0), 0.2)).toThrow('facet-empty');
}, 120000);
it('finds a deterministic threshold or reports the best valid volume outside tolerance', () => {
  const mesh = boxTetMesh({ type: 'tet4', size: [10, 10, 10], divisions: [3, 1, 1] });
  const options = {
    fraction: 0.5,
    iterations: 1,
    automatic: true,
    tolerance: 0.005,
    threshold: 0.25,
  };
  const density = Array.from({ length: 18 }, (_, i) => (i < 6 ? 1 : i < 12 ? 0.4 : 0.1));
  const run = () => selectShell(mesh, density, new Set([0]), 1000, options);
  const best = run();
  expect(best.error).toBeLessThanOrEqual(0.005);
  expect(run()).toEqual(best);
  expect(facetVolume(best.shell)).toBeCloseTo(best.fraction * 1000);
  const impossible = selectShell(mesh, density, new Set(density.keys()), 1000, options);
  expect(impossible.diagnostic).toContain('許容差外');
  expect(impossible.error).toBeCloseTo(0.5);
});

it('reduces a real over-budget grid to the storage limit without changing its volume', () => {
  const mesh = boxTetMesh({ type: 'tet4', size: [45, 45, 1], divisions: [45, 45, 1] });
  const field = Array(45 * 45 * 6).fill(1);
  expect(() => materialShell(mesh, field, 0.5)).toThrow('8193 faces');
  const selected = selectShell(mesh, field, new Set(), 2025, {
    fraction: 1,
    threshold: 0.5,
    iterations: 1,
    simplify: true,
  });
  expect(selected.reduction?.before).toBe(8460);
  expect(selected.reduction?.after).toBe(8192);
  expect(facetVolume(selected.shell)).toBeCloseTo(2025, 7);
  const doc = applyCadOperation(f01Empty(), insertFacetSolid(selected.shell, 'reduced'));
  expect(cadContentHash(JSON.parse(JSON.stringify(doc)))).toBe(cadContentHash(doc));
}, 240000);

it('bounds both directions on a curved grid over 8192 facets and refuses an impossible wall', () => {
  const mesh = boxTetMesh({ type: 'tet4', size: [45, 45, 1], divisions: [45, 45, 1] });
  for (let i = 0; i < mesh.nodes.length; i += 3) {
    const x = mesh.nodes[i] - 22,
      y = mesh.nodes[i + 1] - 22;
    mesh.nodes[i + 2] += 0.0003 * (x * x + y * y);
  }
  const field = Array(45 * 45 * 6).fill(1);
  const opt = {
    threshold: 0.5,
    fraction: 1,
    iterations: 1,
    simplify: true,
    deviation: 0.005,
    volumeTolerance: 1,
  };
  const result = selectShell(mesh, field, new Set(), 2025, opt);
  expect(result.reduction?.maxDeviation).toBeGreaterThan(0);
  expect(result.reduction?.maxDeviation).toBeLessThanOrEqual(0.005);
  expect(result.shell.triangles.length).toBeLessThanOrEqual(8192);
  expect(() => selectShell(mesh, field, new Set(), 2025, { ...opt, minimumWall: 2 })).toThrow();
}, 180000);

it('reports directional lower bounds separately from sampled wall distances', async () => {
  const { inspectThickness } = await import('@editor-platform/cad-core');
  const { boxTetMesh } = await import('@editor-platform/geometry-fem');
  const { materialShell } = await import('./reconstruction');
  const plate = materialShell(
    boxTetMesh({ type: 'tet4', size: [10, 10, 2], divisions: [1, 1, 1] }),
    Array(6).fill(1),
    0.5,
  );
  const exact = inspectThickness(plate, 2, 3);
  expect(exact.thin).toHaveLength(0);
  expect(exact.regions.reduce((n, r) => n + r.samples, 0)).toBe(exact.samples);
  expect(exact.regions.reduce((a, r) => a + r.areaMm2, 0)).toBeCloseTo(280);
  expect(exact.regions.filter((r) => r.lowerBoundMm === 2).every((r) => r.samples > 4)).toBe(true);
  expect(exact.regions.filter((r) => r.lowerBoundMm === 2)).toHaveLength(4);
  expect(inspectThickness(plate, 2.01, 3).thin).toHaveLength(4);
  expect(inspectThickness(plate, 1.99, 3).thin).toHaveLength(0);
});
