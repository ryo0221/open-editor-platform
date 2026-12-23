import { facetVolume, facetProblem, type FacetShell } from './facets';
import { sub, cross, dot, subsetShell } from './shells';
import type { Vec3 } from './model';

function normal([a, b, c]: Vec3[]) {
  const v = cross(sub(b, a), sub(c, a)),
    l = Math.hypot(...v);
  return v.map((x) => x / l) as Vec3;
}
/** Inward ray from each triangle centroid. Oblique or absent opposite walls are uncertain. */
export function inspectThickness(s: FacetShell, minimum: number) {
  if (!Number.isFinite(minimum) || minimum < 0) throw Error('minimum-thickness');
  const faces = s.triangles.map((t) => t.map((i) => s.vertices[i])),
    normals = faces.map(normal);
  const thin: number[] = [],
    unknown: number[] = [],
    values: (number | null)[] = [];
  for (const [i, f] of faces.entries()) {
    const p = [0, 1, 2].map((k) => (f[0][k] + f[1][k] + f[2][k]) / 3) as Vec3;
    const d = normals[i].map((x) => -x) as Vec3;
    let hit = -1,
      best = Infinity;
    for (let j = 0; j < faces.length; j++) {
      if (i === j) continue;
      const [a, b, c] = faces[j],
        n = normals[j],
        den = dot(d, n);
      if (den <= 1e-9) continue;
      const t = dot(sub(a, p), n) / den;
      if (t < 1e-8 || t >= best) continue;
      const q: Vec3 = [p[0] + t * d[0], p[1] + t * d[1], p[2] + t * d[2]];
      if (
        dot(cross(sub(b, a), sub(q, a)), n) < -1e-9 ||
        dot(cross(sub(c, b), sub(q, b)), n) < -1e-9 ||
        dot(cross(sub(a, c), sub(q, c)), n) < -1e-9
      )
        continue;
      best = t;
      hit = j;
    }
    if (hit < 0 || dot(d, normals[hit]) < 0.95) {
      unknown.push(i);
      values.push(null);
    } else {
      values.push(best);
      if (best < minimum - 1e-8) thin.push(i);
    }
  }
  return { thin, unknown, values };
}

/** Collapse only interior vertices of a planar fan. The link condition and
 * unchanged normals prevent bridging holes, folding triangles or removing ribs. */
export function simplifyFacets(
  s: FacetShell,
  locked: Set<number>,
  limit = 8192,
  tolerance = 1e-7,
  volumeTolerance = 1e-5,
) {
  const before = s.triangles.length;
  if (before > 65536 || s.vertices.length > 65536) throw Error('simplification-budget');
  const faces = s.triangles.slice(),
    removed = new Set<number>();
  const incident = s.vertices.map(() => new Set<number>());
  faces.forEach((t, i) => t.forEach((v) => incident[v].add(i)));
  let remaining = s.vertices.length,
    maxDeviation = 0;
  for (const [v, fan] of incident.entries()) {
    if (before - removed.size <= limit && remaining <= limit) break;
    if (locked.has(v) || fan.size < 3) continue;
    const ring = [...fan],
      first = normal(faces[ring[0]].map((j) => s.vertices[j]));
    const around = (j: number) =>
      new Set([...incident[j]].flatMap((i) => faces[i]).filter((k) => k !== j));
    const neighbors = around(v);
    if (ring.some((i) => dot(normal(faces[i].map((j) => s.vertices[j])), first) < 1 - 1e-13))
      continue;
    const offset = Math.max(
      ...[...neighbors].map((j) => Math.abs(dot(sub(s.vertices[j], s.vertices[v]), first))),
    );
    if (offset > Math.min(1e-9, tolerance)) continue;
    for (const u of neighbors) {
      const other = around(u);
      if ([...neighbors].filter((k) => other.has(k)).length !== 2) continue;
      const next = ring.map((i) => faces[i].map((j) => (j === v ? u : j)) as Vec3);
      if (
        next.some(
          (t) =>
            new Set(t).size === 3 && !(dot(normal(t.map((j) => s.vertices[j])), first) > 1 - 1e-12),
        )
      )
        continue;
      ring.forEach((i, k) => {
        faces[i].forEach((j) => incident[j].delete(i));
        faces[i] = next[k];
        if (new Set(faces[i]).size < 3) removed.add(i);
        else faces[i].forEach((j) => incident[j].add(i));
      });
      remaining--;
      maxDeviation = Math.max(maxDeviation, offset);
      break;
    }
  }
  if (before - removed.size > limit || remaining > limit)
    throw Error(
      'simplification-tolerance: ' +
        remaining +
        ' vertices / ' +
        (before - removed.size) +
        ' faces, limit ' +
        limit,
    );
  const kept = faces.map((_, i) => i).filter((i) => !removed.has(i));
  const shell = subsetShell({ vertices: s.vertices, triangles: faces }, kept);
  const issue = facetProblem(shell);
  if (issue) throw Error(issue);
  const delta = Math.abs(facetVolume(shell) - facetVolume(s));
  if (!(delta <= volumeTolerance && maxDeviation <= tolerance))
    throw Error('simplification-tolerance');
  return { shell, kept, before, after: shell.triangles.length, maxDeviation, delta };
}
