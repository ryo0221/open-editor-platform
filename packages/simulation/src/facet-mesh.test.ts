import { expect, it } from 'vitest';
import { type FacetShell } from '@editor-platform/cad-core';
import type { CadAnalysisSurface } from '@editor-platform/cad-kernel-occt';
import { assembleReport } from '@editor-platform/fem-mesher';
import {
  checkFemMesh,
  meshShapeQuality,
  localFaces,
  tet10Edges,
  cornerVolume6,
} from '@editor-platform/geometry-fem';
import { optimizationFixture, validateSimulation } from '@editor-platform/simulation-core';
import { nearestReentrant, conditionFacets, refineFacets, planarFlips } from './facet-mesh';

function fixture() {
  const shell: FacetShell = {
    vertices: [
      [0, 0, 0],
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ],
    triangles: localFaces.map(([a, b, c]) => [a, b, c]),
  };
  const images = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ deleted: false, images: [i] }));
  const areas = [Math.sqrt(3) / 2, 0.5, 0.5, 0.5];
  const s: CadAnalysisSurface = {
    points: new Float64Array(shell.vertices.flat()),
    triangles: new Uint32Array(shell.triangles.flat()),
    faces: new Uint32Array([0, 1, 2, 3]),
    shapeFaces: 4,
    shapeEdges: 6,
    edges: {
      nodes: new Uint32Array(tet10Edges.flat()),
      offsets: new Uint32Array([0, 2, 4, 6, 8, 10, 12]),
    },
    midpoints: { points: new Float64Array(), pairs: new Uint32Array() },
    history: {
      faces: images(4),
      edges: images(6),
      analysisFaces: 4,
      analysisEdges: 6,
      removed: [],
    },
    measures: {
      faceAreas: new Float64Array(areas),
      faceVectorAreas: new Float64Array(12),
      edgeLengths: new Float64Array(6),
    },
    bodyTopology: {
      faces: areas.map((area, i) => ({ name: ['facet:' + i], area, centroid: [0, 0, 0] })),
      edges: [],
      vertices: [],
    },
  };
  const run = () =>
    conditionFacets(
      s,
      shell,
      new Set([0, 1]),
      0.3,
      { type: 'tet10', size: 2, minSize: 1, grading: 1.5 },
      (surface) =>
        assembleReport(
          surface,
          {
            points: surface.points,
            tets: new Int32Array([0, 1, 2, 3]),
            triangles: new Int32Array(surface.triangles),
            triangleFaces: new Int32Array(surface.faces),
          },
          'tet10',
        ),
    );
  return { s, run };
}
it('refines a whole edge star with the same volume, tags and quadratic chains', () => {
  const { run } = fixture(),
    base = run();
  expect(base.deviation).toBe(0);
  expect(() => refineFacets(base, 1.1, 1)).toThrow('facet-mesh-limit');
  const m = refineFacets(base, 1.1, 20).mesh;
  checkFemMesh(m);
  expect(meshShapeQuality(m).below).toEqual([]);
  expect(new Set(m.boundary.tags)).toEqual(new Set([0, 1, 2, 3]));
  expect(m.elements.length).toBeGreaterThan(10);
  let six = 0;
  for (let i = 0; i < m.elements.length / 10; i++) six += cornerVolume6(m.nodes, m.elements, 10, i);
  expect(six).toBeCloseTo(1, 12);
  expect(m.edges.nodes.length).toBeGreaterThan(18);
  expect(refineFacets(base, 1.1, 20).mesh).toEqual(m);
});
it('refuses changed geometry or missing and ambiguous histories before meshing', () => {
  const { s, run } = fixture();
  s.history.faces[1].images = [1, 2];
  expect(run).toThrow('facet-history');
  s.history.faces[1].images = [1];
  s.bodyTopology.faces[2].name = null;
  expect(run).toThrow('facet-history');
  s.bodyTopology.faces[2].name = ['facet:2'];
  s.points[0] += 1e-7;
  expect(run).toThrow('facet-placement');
});
it('bounds the persisted facet tolerance and allows disabling repair', () => {
  const { doc } = optimizationFixture();
  for (const x of [0, 0.3, -0.1, 0.301, Infinity, NaN]) {
    doc.mesh.facetToleranceMm = x;
    expect(validateSimulation(doc).some((d) => d.path === '$.mesh.facetToleranceMm')).toBe(
      !(x >= 0 && x <= 0.3),
    );
  }
});

it('exchanges only planar, unprotected diagonals and leaves the CAD input unchanged', () => {
  const shell: FacetShell = {
    vertices: [
      [0, 0, 0],
      [3, 0, 0],
      [3, 3, 0],
      [0, 1, 0],
    ],
    triangles: [
      [0, 1, 2],
      [2, 3, 0],
    ],
  };
  const copy = structuredClone(shell);
  expect(planarFlips(shell, new Set()).swaps).toHaveLength(1);
  expect(shell).toEqual(copy);
  expect(planarFlips(shell, new Set([1])).swaps).toHaveLength(0);
  shell.vertices[3][2] = 1e-7;
  expect(planarFlips(shell, new Set()).swaps).toHaveLength(0);
});

it('distinguishes a re-entrant edge from an outward corner and clamps projection', () => {
  const s: FacetShell = {
    vertices: [
      [0, 0, 0],
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ],
    triangles: [
      [0, 1, 2],
      [1, 0, 3],
    ],
  };
  expect(nearestReentrant(s, [2, 0, 0])).toEqual({
    vertices: [0, 1],
    angleDeg: 270,
    distanceMm: 1,
  });
  expect(nearestReentrant(s, [0.5, 0, 0])?.distanceMm).toBe(0);
  s.vertices[3][2] = -1;
  expect(nearestReentrant(s, [0.5, 0, 0])).toBeUndefined();
});
