import { facetRegions, subsetShell } from './shells';
export { facetRegions, subsetShell } from './shells';
import type { Vec3 } from './model';
import type { CadOperation } from './operations';

export interface FacetShell {
  fit?: [number, number];
  vertices: Vec3[];
  triangles: Vec3[];
}

/** Validate before allocating OCCT objects. A closed shell has exactly two
 * opposite uses of every edge and a single connected fan at every vertex. */
export function facetProblem(shell: FacetShell, singleBody = false): string | undefined {
  return checkShell(shell, singleBody, 8192);
}

/** Preflight the larger reconstruction input without relaxing the CAD storage limit. */
export function reductionInputProblem(shell: FacetShell) {
  return checkShell(shell, false, 65536);
}

function checkShell(shell: FacetShell, singleBody: boolean, limit: number) {
  const { vertices, triangles } = shell;
  if (
    !Array.isArray(vertices) ||
    !Array.isArray(triangles) ||
    triangles.length < 4 ||
    triangles.length > limit ||
    vertices.length > limit
  )
    return 'facet-count';
  if (
    vertices.some(
      (p) =>
        !Array.isArray(p) ||
        p.length !== 3 ||
        p.some((x) => !Number.isFinite(x) || Math.abs(x) > 1e7),
    )
  )
    return 'facet-coordinate';
  if (new Set(vertices.map((p) => p.join(','))).size !== vertices.length) return 'facet-coincident';
  const edges = new Map<string, number>();
  const fans = vertices.map(() => new Map<number, number>());
  const neighbors = triangles.map(() => [] as number[]);
  let volume6 = 0;
  const origin = vertices[0];
  for (const [i, t] of triangles.entries()) {
    if (
      !Array.isArray(t) ||
      t.length !== 3 ||
      new Set(t).size !== 3 ||
      t.some((j) => !Number.isInteger(j) || !vertices[j])
    )
      return 'facet-index';
    const signed = triangleVolume6(vertices, t, origin);
    if (signed === undefined) return 'facet-degenerate';
    volume6 += signed;
    for (let j = 0; j < 3; j++) {
      const p = t[j],
        q = t[(j + 1) % 3],
        key = p + ':' + q;
      if (edges.has(key)) return 'facet-nonmanifold';
      edges.set(key, i);
      fans[p].set(q, t[(j + 2) % 3]);
      const other = edges.get(q + ':' + p);
      if (other !== undefined) {
        neighbors[other].push(i);
        neighbors[i].push(other);
      }
    }
  }
  if (neighbors.some((a) => a.length !== 3)) return 'facet-open';
  for (const fan of fans) {
    if (!fan.size) return 'facet-unused';
    let p = fan.keys().next().value!;
    while (fan.has(p)) {
      const next = fan.get(p)!;
      fan.delete(p);
      p = next;
    }
    if (fan.size) return 'facet-pinched';
  }
  if (!(volume6 > 1e-9)) return 'facet-orientation';
  try {
    const regions = facetRegions(shell);
    if (singleBody && regions.length !== 1) return 'facet-disconnected';
    if (shell.fit && (regions.length !== 1 || regions[0].length !== 1))
      return 'fit-multiple-shells';
  } catch (e) {
    return (e as Error).message;
  }
}
export function insertFacetSolid(shell: FacetShell, id: string): CadOperation {
  const problem = facetProblem(shell);
  if (problem) throw Error(problem);
  const regions = facetRegions(shell);
  const parts = regions.map((r, i) => ({
    id: i ? id + '-' + i : id,
    args:
      regions.length === 1
        ? shell
        : subsetShell(
            shell,
            r.flat().sort((a, b) => a - b),
          ),
  }));
  return {
    type: 'insertFeatures',
    features: parts.map((p) => ({
      id: p.id + '-shape',
      type: 'facetSolid',
      name: 'Topology',
      inputFeatureIds: [],
      args: p.args,
    })),
    bodies: parts.map((p) => ({
      id: p.id,
      name: 'Topology',
      sourceFeatureId: p.id + '-shape',
      placementFeatureId: p.id + '-placement',
      appearance: { color: '#269584', opacity: 1 },
    })),
  };
}

function triangleVolume6(vertices: Vec3[], triangle: Vec3, origin: Vec3) {
  const [a, b, c] = triangle.map((i) => vertices[i]);
  const u = b.map((x, k) => x - a[k]),
    v = c.map((x, k) => x - a[k]);
  const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  if (Math.hypot(...n) < 1e-10) return undefined;
  return n.reduce((sum, x, k) => sum + x * (a[k] - origin[k]), 0);
}
/** Enclosed volume of a validated, outward wound shell in mm³. */
export function facetVolume({ vertices, triangles }: FacetShell) {
  return triangles.reduce((sum, t) => sum + triangleVolume6(vertices, t, vertices[0])!, 0) / 6;
}
