import type { CadAnalysisSurface } from '@editor-platform/cad-kernel-occt';
import { localFaces, tetShape, type FemMesh } from '@editor-platform/geometry-fem';

/** Associate bad tet10 corners with source faces via mesh tags and kernel history.
 * An interior element can have no adjacent CAD face. Never infer one by proximity. */
export function qualityDiagnostics(mesh: FemMesh, surface: CadAnalysisSurface, below: number[]) {
  const topology = surface.bodyTopology;
  const originals = new Map<number, number[]>();
  surface.history.faces.forEach((row, face) => {
    for (const tag of row.images) {
      const ids = originals.get(tag) ?? [];
      ids.push(face);
      originals.set(tag, ids);
    }
  });
  const neighbors = new Map<number, Set<number>>();
  mesh.boundary.elements.forEach((e, i) => {
    const ids = originals.get(mesh.boundary.tags[i]);
    if (!ids) return;
    for (const k of localFaces[mesh.boundary.localFaces[i]]) {
      const node = mesh.elements[10 * e + k];
      const adjacent = neighbors.get(node) ?? new Set<number>();
      for (const id of ids) adjacent.add(id);
      neighbors.set(node, adjacent);
    }
  });
  const shortest = new Map<number, number>();
  topology.edges.forEach((edge, i) => {
    for (const face of edge.faces) {
      const old = shortest.get(face);
      if (old === undefined || topology.edges[old].length > edge.length) shortest.set(face, i);
    }
  });
  return below.map((element) => {
    const adjacent = new Set<number>();
    const point = (k: number): [number, number, number] => {
      const node = mesh.elements[element * 10 + k];
      neighbors.get(node)?.forEach((face) => adjacent.add(face));
      return [mesh.nodes[node * 3], mesh.nodes[node * 3 + 1], mesh.nodes[node * 3 + 2]];
    };
    const vertices = [point(0), point(1), point(2), point(3)] as const;
    const edges = vertices.flatMap((p, i) =>
      vertices.slice(i + 1).map((q) => Math.hypot(...p.map((x, k) => x - q[k]))),
    );
    const faces = [...adjacent].map((face) => {
      const edge = shortest.get(face);
      return {
        face,
        name: topology.faces[face].name,
        areaMm2: topology.faces[face].area,
        edge,
        edgeMm: edge === undefined ? null : topology.edges[edge].length,
      };
    });
    return {
      element,
      vertices,
      centre: vertices[0].map((_, k) => vertices.reduce((sum, v) => sum + v[k] / 4, 0)),
      shortestMm: Math.min(...edges),
      longestMm: Math.max(...edges),
      ...tetShape(vertices),
      faces,
    };
  });
}
