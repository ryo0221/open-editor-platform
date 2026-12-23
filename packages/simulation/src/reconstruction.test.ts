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
