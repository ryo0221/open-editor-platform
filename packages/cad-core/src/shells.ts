import type { Vec3 } from './model';
import type { FacetShell } from './facets';

export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const norm = (a: Vec3) => Math.hypot(...a);
function bounds(s: FacetShell, i: number) {
  const ids = s.triangles[i],
    p = ids.map((j) => s.vertices[j]);
  const lo = [0, 1, 2].map((k) => Math.min(...p.map((v) => v[k])));
  const hi = [0, 1, 2].map((k) => Math.max(...p.map((v) => v[k])));
  return { i, p, ids, lo, hi };
}
// Separating axes for two triangles, including in-plane axes for coplanar pairs.
function intersect(a: Vec3[], b: Vec3[]) {
  const edges = (p: Vec3[]) => p.map((v, i) => sub(p[(i + 1) % 3], v));
  const u = edges(a),
    v = edges(b),
    n = cross(u[0], u[1]),
    m = cross(v[0], v[1]);
  for (const axis of [
    n,
    m,
    ...u.map((e) => cross(e, n)),
    ...v.map((e) => cross(e, m)),
    ...u.flatMap((e) => v.map((f) => cross(e, f))),
  ]) {
    const x = a.map((p) => dot(p, axis)),
      y = b.map((p) => dot(p, axis)),
      eps = 1e-8 * norm(axis);
    if (Math.max(...x) + eps < Math.min(...y) || Math.max(...y) + eps < Math.min(...x))
      return false;
  }
  return true;
}
function contains(s: FacetShell, faces: number[], p: Vec3) {
  // The oriented solid angle avoids ray/vertex tie breaking.
  let angle = 0;
  for (const i of faces) {
    const [a, b, c] = s.triangles[i].map((j) => sub(s.vertices[j], p));
    angle +=
      2 *
      Math.atan2(
        dot(a, cross(b, c)),
        norm(a) * norm(b) * norm(c) +
          dot(a, b) * norm(c) +
          dot(b, c) * norm(a) +
          dot(c, a) * norm(b),
      );
  }
  return Math.abs(angle) > 2 * Math.PI;
}
/** Input has already passed the directed edge and vertex fan checks. */
export function facetRegions(s: FacetShell) {
  const incident = s.vertices.map(() => [] as number[]);
  s.triangles.forEach((t, i) => t.forEach((j) => incident[j].push(i)));
  const seen = new Set<number>(),
    groups: number[][] = [];
  for (let i = 0; i < s.triangles.length; i++) {
    if (seen.has(i)) continue;
    const group = [i];
    seen.add(i);
    for (const f of group)
      for (const j of s.triangles[f])
        for (const k of incident[j])
          if (!seen.has(k)) {
            group.push(k);
            seen.add(k);
          }
    groups.push(group.sort((a, b) => a - b));
  }
  const boxes = s.triangles.map((_, i) => bounds(s, i)).sort((a, b) => a.lo[0] - b.lo[0]);
  for (const [i, a] of boxes.entries())
    for (let j = i + 1; j < boxes.length; j++) {
      const b = boxes[j];
      if (b.lo[0] > a.hi[0] + 1e-8) break;
      if (
        a.ids.some((k) => b.ids.includes(k)) ||
        [1, 2].some((k) => a.hi[k] + 1e-8 < b.lo[k] || b.hi[k] + 1e-8 < a.lo[k])
      )
        continue;
      if (intersect(a.p, b.p)) throw Error('facet-intersection');
    }
  const parents = groups.map((g) =>
    groups.filter((h) => g !== h && contains(s, h, s.vertices[s.triangles[g[0]][0]])),
  );
  const depths = new Map(groups.map((g, i) => [g, parents[i].length]));
  const depth = (g: number[]) => depths.get(g)!;
  for (const [i, g] of groups.entries()) {
    const o = s.vertices[s.triangles[g[0]][0]];
    const v = g.reduce((sum, f) => {
      const [a, b, c] = s.triangles[f].map((j) => sub(s.vertices[j], o));
      return sum + dot(a, cross(b, c));
    }, 0);
    if ((parents[i].length % 2 ? -v : v) <= 1e-9) throw Error('facet-orientation');
  }
  return groups
    .filter((g) => depth(g) % 2 === 0)
    .map((g) => [
      g,
      ...groups.filter((h, i) => depth(h) === depth(g) + 1 && parents[i].includes(g)),
    ]);
}
export function subsetShell(s: FacetShell, indices: number[]): FacetShell {
  const ids = new Map<number, number>(),
    vertices: Vec3[] = [];
  const triangles = indices.map(
    (i) =>
      s.triangles[i].map((j) => {
        if (!ids.has(j)) ids.set(j, vertices.push(s.vertices[j]) - 1);
        return ids.get(j)!;
      }) as Vec3,
  );
  return { vertices, triangles };
}
