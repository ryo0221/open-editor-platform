import { facetProblem, facetVolume, type FacetShell, type Vec3 } from '@editor-platform/cad-core';
import type { CadAnalysisSurface } from '@editor-platform/cad-kernel-occt';
import {
  assembleReport,
  checkSurface,
  type MeshReport,
  type MesherSettings,
} from '@editor-platform/fem-mesher';
import { femVolume, tet10Edges, tetShape, shapeQualityMin } from '@editor-platform/geometry-fem';

type Tet = [number, number, number, number];
const sub = (a: Vec3, b: Vec3) => a.map((x, i) => x - b[i]) as Vec3;
const add = (a: Vec3, b: Vec3) => a.map((x, i) => x + b[i]) as Vec3;
const mul = (a: Vec3, b: number) => a.map((x) => x * b) as Vec3;
const dot = (a: Vec3, b: Vec3) => a.reduce((r, x, k) => r + x * b[k], 0);
const cross = ([a, b, c]: Vec3, [x, y, z]: Vec3): Vec3 => [
  b * z - c * y,
  c * x - a * z,
  a * y - b * x,
];
const norm = (a: Vec3) => Math.hypot(...a);
const dist = (a: Vec3, b: Vec3) => norm(sub(a, b));
const unit = (a: Vec3) => mul(a, 1 / norm(a));
const normal = ([i, j, k]: Vec3, q: Vec3[]) => cross(sub(q[j], q[i]), sub(q[k], q[i]));
const directions: Vec3[] = [];
for (let x = -1; x <= 1; x++)
  for (let y = -1; y <= 1; y++)
    for (let z = -1; z <= 1; z++) if (x || y || z) directions.push(unit([x, y, z]));
const point = (points: Float64Array, i: number): Vec3 => [
  points[3 * i],
  points[3 * i + 1],
  points[3 * i + 2],
];
const shape = (t: Tet, q: Vec3[]) => tetShape(t.map((i) => q[i]) as [Vec3, Vec3, Vec3, Vec3]);
function chainsOf(chains: number[][]) {
  const offsets = [0];
  for (const c of chains) offsets.push(offsets.at(-1)! + c.length);
  return { nodes: new Uint32Array(chains.flat()), offsets: new Uint32Array(offsets) };
}

/** Recover the exact unsplit CAD facets by name and history. Only the original
 * untransformed polyhedron is eligible. Never infer a tag from distance. */
function sourceFaces(s: CadAnalysisSurface, shell: FacetShell) {
  const { vertices: p, triangles: f } = shell;
  const tags = Array<number>(f.length).fill(-1);
  if (s.shapeFaces !== f.length || s.bodyTopology.faces.length !== f.length)
    throw Error('facet-face-count');
  s.bodyTopology.faces.forEach(({ name }, i) => {
    const h = s.history.faces[i],
      j = Number(name?.[0]?.slice(6));
    if (
      name?.length !== 1 ||
      name[0] !== 'facet:' + j ||
      tags[j] !== -1 ||
      h.deleted ||
      h.images.length !== 1 ||
      h.reversed
    )
      throw Error('facet-history');
    tags[j] = h.images[0];
  });
  if (new Set(tags).size !== f.length) throw Error('facet-tags');
  const ids = new Map(p.map((v, i) => [v.join(), i]));
  const vertex = (i: number) => {
    const j = ids.get(point(s.points, i).join());
    if (j === undefined) throw Error('facet-placement');
    return j;
  };
  const chains = Array.from({ length: s.shapeEdges }, (_, i) => {
    const a = s.edges.offsets[i],
      b = s.edges.offsets[i + 1];
    if (b - a < 2) throw Error('facet-chain');
    return [vertex(s.edges.nodes[a]), vertex(s.edges.nodes[b - 1])];
  });
  const corners = tags.map(() => new Set<number>());
  s.faces.forEach((tag, i) => {
    for (let k = 0; k < 3; k++) corners[tag].add(s.triangles[3 * i + k]);
  });
  for (const [j, tag] of tags.entries()) {
    const t = f[j],
      found = new Set([...corners[tag]].map((i) => ids.get(point(s.points, i).join())));
    const area = norm(normal(t, p)) / 2;
    if (
      !t.every((v) => found.has(v)) ||
      Math.abs(area - s.measures.faceAreas[tag]) > 1e-7 * Math.max(1, area)
    )
      throw Error('facet-geometry');
  }
  return { tags, chains };
}

export function conditionFacets(
  s: CadAnalysisSurface,
  shell: FacetShell,
  protectedTags: Set<number>,
  tolerance: number,
  settings: MesherSettings,
  mesh: (s: CadAnalysisSurface, settings: MesherSettings) => MeshReport,
) {
  const p = shell.vertices;
  const { tags, chains } = sourceFaces(s, shell);
  const { faces: f, swaps } =
    tolerance === 0
      ? planarFlips(shell, new Set(tags.flatMap((tag, i) => (protectedTags.has(tag) ? [i] : []))))
      : { faces: shell.triangles, swaps: [] };
  for (const { before, after } of swaps) {
    const index = chains.findIndex(([a, b]) => before.includes(a) && before.includes(b));
    if (index < 0) throw Error('facet-chain');
    chains[index] = after;
  }
  const locked = new Set(f.filter((_, i) => protectedTags.has(tags[i])).flat());
  const inc = p.map(() => [] as number[]);
  f.forEach((t, i) => t.forEach((j) => inc[j].push(i)));
  const N = f.map((t) => unit(normal(t, p)));
  const q = p.map((a) => [...a] as Vec3);
  // Maximise the minimum normalised triangle area around each free vertex.
  // Reserve part of the allowed distance for volume conditioning.
  const limit = (tolerance * 5) / 6;
  const tri = (i: number) => {
    const t = f[i];
    return (
      (Math.sqrt(12) * norm(normal(t, q))) /
      t.reduce((sum, x, k) => sum + dist(q[x], q[t[(k + 1) % 3]]) ** 2, 0)
    );
  };
  for (let it = 0; it < 8; it++) {
    for (let i = 0; i < p.length; i++) {
      if (!tolerance || locked.has(i)) continue;
      const score = () => Math.min(...inc[i].map(tri));
      let best = score();
      if (best > 0.22) continue;
      const orig = q[i];
      let pick = orig;
      for (const d of [0.17, 0.065, 0.025, 0.01, 0.004])
        for (const dir of directions) {
          let c = add(orig, mul(dir, d));
          if (dist(c, p[i]) > limit) c = add(p[i], mul(unit(sub(c, p[i])), limit));
          q[i] = c;
          if (inc[i].some((k) => dot(normal(f[k], q), N[k]) < 0.7 * norm(normal(f[k], q))))
            continue;
          const a = score();
          if (a > best) {
            pick = c;
            best = a;
          }
        }
      q[i] = pick;
    }
  }
  const surface = {
    ...s,
    points: new Float64Array(q.flat()),
    triangles: new Uint32Array(f.flat()),
    faces: new Uint32Array(tags),
    edges: chainsOf(chains),
    midpoints: { points: new Float64Array(), pairs: new Uint32Array() },
  };
  const problem = facetProblem({ vertices: q, triangles: f });
  if (problem) throw Error(problem);
  checkSurface(surface);
  const m = mesh(surface, settings).mesh;
  const tet = Array.from(
    { length: m.elements.length / 10 },
    (_, i) => Array.from(m.elements.slice(i * 10, i * 10 + 4)) as Tet,
  );
  const count = tet.reduce((a, t) => Math.max(a, ...t), 0) + 1;
  for (let i = q.length; i < count; i++) q.push(point(m.nodes, i));
  const star = q.map(() => [] as number[]);
  tet.forEach((t, i) => t.forEach((j) => star[j].push(i)));
  const quality = (i: number) => {
    const a = shape(tet[i], q);
    return Math.min(
      a.radiusRatio,
      (a.dihedralDeg * shapeQualityMin.radiusRatio) / shapeQualityMin.dihedralDeg,
    );
  };
  for (let it = 0; it < 12; it++) {
    const qual = tet.map((_, i) => quality(i)),
      bad = qual
        .map((_, i) => i)
        .filter((i) => qual[i] < 0.058)
        .sort((a, b) => qual[a] - qual[b]);
    if (!bad.length) break;
    for (const j of new Set(bad.flatMap((i) => tet[i]))) {
      if (locked.has(j) || (!tolerance && j < p.length)) continue;
      const base = q[j],
        min = () => Math.min(...star[j].map(quality));
      let best = base,
        score = min();
      if (score >= 0.058) continue;
      for (const step of [0.25, 0.1, 0.04, 0.015, 0.005, 0.001]) {
        for (const dir of directions) {
          q[j] = add(base, mul(dir, step));
          if (
            j < p.length &&
            (dist(point(surface.points, j), q[j]) > tolerance / 6 ||
              inc[j].some((i) => dot(normal(f[i], q), N[i]) <= 0))
          )
            continue;
          const value = min();
          if (value > score) {
            score = value;
            best = q[j];
            if (score > 0.06) break;
          }
        }
        if (score > 0.06) break;
      }
      q[j] = best;
    }
  }
  // Orthogonal projection onto the original volume constraint. Each face
  // shares its barycentric coordinates with the original one, so the largest
  // vertex displacement bounds the deviation over the entire surface.
  const target = facetVolume(shell),
    current = () => facetVolume({ vertices: q, triangles: f });
  for (let it = 0; tolerance && it < 3; it++) {
    const grad = inc.map(
      (fs, i): Vec3 =>
        locked.has(i)
          ? [0, 0, 0]
          : mul(
              fs.reduce<Vec3>((a, j) => add(a, normal(f[j], q)), [0, 0, 0]),
              1 / 6,
            ),
    );
    const denom = grad.reduce((x, g) => x + dot(g, g), 0);
    if (!denom) break;
    const scale = (target - current()) / denom;
    grad.forEach((g, i) => (q[i] = add(q[i], mul(g, scale))));
  }
  const offsets = p.map((a, i) => dist(q[i], a));
  const deviation = Math.max(...offsets);
  const worst = p[offsets.indexOf(deviation)];
  const protectedCount = locked.size;
  const delta = current() - target;
  if (
    !(deviation <= tolerance && Math.abs(delta) <= target * 1e-9) ||
    f.some((t, i) => dot(normal(t, q), N[i]) <= 0) ||
    [...locked].some((i) => dist(q[i], p[i]) !== 0)
  )
    throw Error('facet-tolerance');
  // Reject inversions before assembleReport normalizes Netgen winding.
  if (tet.some((t) => !(shape(t, q).radiusRatio > 0))) throw Error('facet-inversion');
  const invalid = facetProblem({ vertices: q.slice(0, p.length), triangles: f });
  if (invalid) throw Error(invalid);
  const longest = Math.max(
    ...f.map((t) => Math.max(...t.map((v, k) => dist(p[v], p[t[(k + 1) % 3]])))),
  );
  return {
    q,
    tet,
    faces: f,
    tags,
    chains,
    longest,
    deviation,
    worst,
    protectedCount,
    swaps,
    delta,
    target,
    surface,
  };
}

/** Bisect the whole edge star, including tagged boundary triangles and edge
 * chains. A split is atomic and only admissible if both children of every
 * incident tetrahedron retain the standard quality limits. */
export function refineFacets(
  base: ReturnType<typeof conditionFacets>,
  limit: number,
  maxElements: number,
  focus?: number[],
) {
  const { surface } = base;
  const q = base.q.slice(),
    tet = base.tet.slice(),
    faces = base.faces.slice(),
    tags = base.tags.slice();
  const star = q.map(() => new Set<number>()),
    bd = q.map(() => new Set<number>());
  tet.forEach((t, i) => t.forEach((j) => star[j].add(i)));
  faces.forEach((t, i) => t.forEach((j) => bd[j].add(i)));
  const edge = new Map<number, { i: number; j: number; d: number }>();
  const key = (i: number, j: number) => Math.min(i, j) * 2 ** 26 + Math.max(i, j);
  for (const t of tet)
    for (const [a, b] of tet10Edges) {
      const i = Math.min(t[a], t[b]),
        j = Math.max(t[a], t[b]),
        d = dist(q[i], q[j]);
      if (
        d > limit ||
        (focus &&
          d > focus[3] / 2 &&
          Math.min(dist(q[i], focus.slice(0, 3) as Vec3), dist(q[j], focus.slice(0, 3) as Vec3)) <
            2 * focus[3])
      )
        edge.set(key(i, j), { i, j, d });
    }
  const mids = new Map<number, number>();
  for (const { i, j } of [...edge.values()].sort((a, b) => b.d - a.d)) {
    const ring = [...star[i]].filter((k) => star[j].has(k));
    const mid = q.length;
    q.push(mul(add(q[i], q[j]), 0.5));
    const children = <T extends Vec3 | Tet>(t: T) =>
      [i, j].map((x) => t.map((y) => (x === y ? mid : y)) as T);
    if (
      ring
        .flatMap((k) => children(tet[k]))
        .some((t) => {
          const a = shape(t, q);
          return !(
            a.radiusRatio >= shapeQualityMin.radiusRatio &&
            a.dihedralDeg >= shapeQualityMin.dihedralDeg
          );
        })
    ) {
      q.pop();
      continue;
    }
    if (tet.length + ring.length > maxElements) throw Error('facet-mesh-limit');
    mids.set(key(i, j), mid);
    function split<T extends Vec3 | Tet>(
      cells: T[],
      st: Set<number>[],
      ring: number[],
      boundary = false,
    ) {
      st.push(new Set());
      for (const k of ring) {
        const [a, b] = children(cells[k]);
        cells[k].forEach((x) => st[x].delete(k));
        cells[k] = a;
        a.forEach((x) => st[x].add(k));
        b.forEach((x) => st[x].add(cells.length));
        cells.push(b);
        if (boundary) tags.push(tags[k]);
      }
    }
    split(tet, star, ring);
    split(
      faces,
      bd,
      [...bd[i]].filter((k) => bd[j].has(k)),
      true,
    );
  }
  const chains = base.chains.map(([a, b]) => {
    const middle = mids.get(key(a, b));
    return middle === undefined ? [a, b] : [a, middle, b];
  });
  // Put boundary nodes first as required by assembleReport.
  const ids = new Map<number, number>();
  for (const t of faces) for (const v of t) if (!ids.has(v)) ids.set(v, ids.size);
  const np = ids.size;
  for (let i = 0; i < q.length; i++) if (!ids.has(i)) ids.set(i, ids.size);
  const index = (v: number) => ids.get(v)!;
  const points = new Float64Array([...ids.keys()].flatMap((i) => q[i]));
  const input = {
    ...surface,
    points: points.slice(0, 3 * np),
    triangles: new Uint32Array(faces.flat().map(index)),
    faces: new Uint32Array(tags),
    edges: chainsOf(chains.map((c) => c.map(index))),
  };
  checkSurface(input);
  return assembleReport(
    input,
    {
      points,
      tets: new Int32Array(tet.flat().map(index)),
      triangles: new Int32Array(input.triangles),
      triangleFaces: new Int32Array(tags),
    },
    'tet10',
  );
}
// Only free, exactly coplanar facets may exchange diagonals. Preserve all
// protected triangles and keep original facet indices grouped for audit.
export function planarFlips(shell: FacetShell, locked: Set<number>) {
  const p = shell.vertices,
    faces = shell.triangles.slice();
  const edges = new Map<string, number>();
  const register = (i: number) =>
    faces[i].forEach((a, k) => edges.set(a + ',' + faces[i][(k + 1) % 3], i));
  faces.forEach((_, i) => register(i));
  const swaps: { pair: number[]; before: number[]; after: number[] }[] = [];
  const score = (t: Vec3) =>
    norm(normal(t, p)) / t.reduce((sum, x, k) => sum + dist(p[x], p[t[(k + 1) % 3]]) ** 2, 0);
  for (let round = 0; round < 16; round++) {
    const count = swaps.length;
    for (const [i, t] of faces.entries()) {
      if (locked.has(i)) continue;
      for (let k = 0; k < 3; k++) {
        const a = t[k],
          b = t[(k + 1) % 3],
          c = t[(k + 2) % 3],
          j = edges.get(b + ',' + a);
        if (j === undefined || locked.has(j)) continue;
        const other = faces[j],
          d = other.find((x) => x !== a && x !== b)!;
        const n = normal(t, p);
        if (
          edges.has(c + ',' + d) ||
          dot(n, sub(p[d], p[a])) !== 0 ||
          dot(n, normal(other, p)) <= 0
        )
          continue;
        const u: Vec3 = [c, a, d],
          v: Vec3 = [d, b, c];
        if (
          dot(n, normal(u, p)) <= 0 ||
          dot(n, normal(v, p)) <= 0 ||
          Math.min(score(u), score(v)) <= Math.min(score(t), score(other)) + 1e-10
        )
          continue;
        edges.delete(a + ',' + b);
        edges.delete(b + ',' + a);
        faces[i] = u;
        faces[j] = v;
        register(i);
        register(j);
        swaps.push({ pair: [i, j], before: [a, b], after: [c, d] });
        break;
      }
    }
    if (swaps.length === count) break;
  }
  return { faces, swaps };
}

/** Offline constrained mesh, generated from a verified facet feature. The
 * Host is responsible for authenticating the archive before passing it on. */
export interface FacetReference {
  sourceHash?: string;
  shell: FacetShell;
  protected: number[];
  levels: {
    nodes: number[];
    boundary: number;
    triangles: number[];
    tags: number[];
    tets: number[];
    planeErrorMm: number;
    areaErrorMm2: number;
  }[];
}
export function referenceReport(
  input: FacetReference,
  level: number,
  s: CadAnalysisSurface,
  shell: FacetShell,
  protectedTags: Set<number>,
) {
  const { tags } = sourceFaces(s, shell);
  if (
    JSON.stringify([input.shell.vertices, input.shell.triangles]) !==
    JSON.stringify([shell.vertices, shell.triangles])
  )
    throw Error('reference-source');
  const locked = new Set(input.protected);
  if (tags.some((tag, i) => protectedTags.has(tag) && !locked.has(i)))
    throw Error('reference-target');
  const l = input.levels[level];
  if (
    !l ||
    !(
      l.planeErrorMm >= 0 &&
      l.planeErrorMm <= 1e-9 &&
      l.areaErrorMm2 >= 0 &&
      l.areaErrorMm2 <= 1e-8
    )
  )
    throw Error('reference-boundary');
  const { nodes, boundary, triangles, tets } = l;
  if (
    !Number.isSafeInteger(boundary) ||
    boundary < 4 ||
    boundary > nodes.length / 3 ||
    !nodes.every(Number.isFinite) ||
    nodes.length % 3 ||
    tets.length % 4 ||
    triangles.length !== l.tags.length * 3 ||
    ![tets, triangles, l.tags].every((a) =>
      a.every((n) => Number.isSafeInteger(n) && n >= 0 && n < 2147483647),
    )
  )
    throw Error('reference-data');
  const points = new Float64Array(nodes);
  const faces = Uint32Array.from(l.tags, (i) => tags[i]);
  const areas = new Map<number, number>();
  for (const [k, j] of l.tags.entries()) {
    if (tags[j] === undefined) throw Error('reference-tag');
    const t = shell.triangles[j],
      n = unit(normal(t, shell.vertices)),
      o = shell.vertices[t[0]];
    const v = triangles.slice(3 * k, 3 * k + 3).map((i) => point(points, i));
    if (v.some((x) => Math.abs(dot(n, sub(x, o))) > 1e-9)) throw Error('reference-plane');
    const area = dot(n, cross(sub(v[1], v[0]), sub(v[2], v[0]))) / 2;
    if (!(area > 0)) throw Error('reference-winding');
    if (locked.has(j)) {
      for (const x of v)
        for (let i = 0; i < 3; i++) {
          const a = shell.vertices[t[i]],
            b = shell.vertices[t[(i + 1) % 3]];
          if (dot(n, cross(sub(b, a), sub(x, a))) < -1e-8) throw Error('reference-target-point');
        }
      areas.set(j, (areas.get(j) ?? 0) + area);
    }
  }
  for (const j of locked)
    if (!(Math.abs((areas.get(j) ?? 0) - s.measures.faceAreas[tags[j]]) < 1e-8))
      throw Error('reference-target-area');
  const surface = {
    points: points.slice(0, boundary * 3),
    triangles: new Uint32Array(triangles),
    faces,
    shapeFaces: s.shapeFaces,
    shapeEdges: 0,
    edges: { offsets: new Uint32Array([0]), nodes: new Uint32Array() },
  };
  checkSurface(surface);
  const report = assembleReport(
    surface,
    {
      points,
      triangles: new Int32Array(triangles),
      triangleFaces: new Int32Array(faces),
      tets: new Int32Array(tets),
    },
    'tet10',
  );
  if (
    !(Math.abs(femVolume(report.mesh) - facetVolume(shell)) < 1e-8 * Math.abs(facetVolume(shell)))
  )
    throw Error('reference-volume');
  return report;
}

/** Closest re-entrant edge of a closed, outward oriented faceted solid.
 * Measure the distance to the segment, not to its infinite extension.
 * A sharp corner is a diagnostic, not by itself proof of singularity. */
export function nearestReentrant(
  shell: FacetShell,
  point: Vec3,
  /** Only edges folded in by more than this (degrees): 200 leaves a faceted concave fillet out. */
  minAngleDeg = 180 + 1e-6,
) {
  const p = shell.vertices;
  const normals = shell.triangles.map((t) => unit(normal(t, p)));
  const owner = new Map<string, number>();
  let best: { vertices: [number, number]; angleDeg: number; distanceMm: number } | undefined;
  for (const [i, t] of shell.triangles.entries()) {
    for (let k = 0; k < 3; k++) {
      const a = t[k],
        b = t[(k + 1) % 3],
        j = owner.get(b + ',' + a);
      if (j === undefined) {
        owner.set(a + ',' + b, i);
        continue;
      }
      const e = sub(p[b], p[a]);
      const angleDeg =
        180 -
        (Math.atan2(dot(unit(e), cross(normals[i], normals[j])), dot(normals[i], normals[j])) *
          180) /
          Math.PI;
      if (!(angleDeg > minAngleDeg)) continue;
      const s = Math.min(1, Math.max(0, dot(sub(point, p[a]), e) / dot(e, e)));
      const distanceMm = dist(point, add(p[a], mul(e, s)));
      if (
        !best ||
        distanceMm < best.distanceMm - 1e-10 ||
        (Math.abs(distanceMm - best.distanceMm) <= 1e-10 && angleDeg > best.angleDeg)
      )
        best = { vertices: [Math.min(a, b), Math.max(a, b)], angleDeg, distanceMm };
    }
  }
  return best;
}
