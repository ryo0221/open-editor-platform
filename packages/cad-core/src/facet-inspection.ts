import { facetVolume, facetProblem, reductionInputProblem, type FacetShell } from './facets';
import { sub, cross, dot, subsetShell } from './shells';
import type { Vec3 } from './model';

function normal([a, b, c]: Vec3[]) {
  const v = cross(sub(b, a), sub(c, a)),
    l = Math.hypot(...v);
  return v.map((x) => x / l) as Vec3;
}
function probe(s: FacetShell) {
  const faces = s.triangles.map((t) => t.map((i) => s.vertices[i])),
    normals = faces.map(normal);
  type Branch = { low: number[]; high: number[]; children?: Branch[]; ids?: number[] };
  const build = (ids: number[]): Branch => {
    const low = [Infinity, Infinity, Infinity],
      high = [-Infinity, -Infinity, -Infinity];
    for (const id of ids)
      for (const p of faces[id])
        for (let k = 0; k < 3; k++) {
          low[k] = Math.min(low[k], p[k]);
          high[k] = Math.max(high[k], p[k]);
        }
    if (ids.length <= 12) return { low, high, ids };
    const dims = high.map((x, k) => x - low[k]),
      axis = dims.indexOf(Math.max(...dims));
    ids.sort((a, b) => faces[a][0][axis] - faces[b][0][axis]);
    const mid = ids.length >> 1;
    return { low, high, children: [build(ids.slice(0, mid)), build(ids.slice(mid))] };
  };
  const tree = build(faces.map((_, i) => i));
  const cast = (i: number, p: Vec3) => {
    const d = normals[i].map((x) => -x) as Vec3;
    let hit = -1,
      best = Infinity;
    function query(branch: Branch) {
      let near = 0,
        far = best;
      for (let k = 0; k < 3; k++) {
        const a = branch.low[k] - p[k] - 1e-8,
          b = branch.high[k] - p[k] + 1e-8;
        if (!d[k]) {
          if (a > 0 || b < 0) return;
          continue;
        }
        near = Math.max(near, Math.min(a / d[k], b / d[k]));
        far = Math.min(far, Math.max(a / d[k], b / d[k]));
        if (far < near) return;
      }
      if (branch.children) {
        branch.children.forEach(query);
        return;
      }
      for (const j of branch.ids!) {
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
    }
    query(tree);
    return {
      distance: hit < 0 || !(dot(d, normals[hit]) >= 0.95) ? null : best,
      point: p,
      direction: d,
    };
  };
  // Clip candidate exit triangles against the three side planes of the
  // prism swept by the source face along its inward normal. Signed depth
  // is affine, so its minimum on each clipped polygon is at a vertex.
  let remaining = 2_000_000;
  const bound = (i: number, best: number) => {
    if (!Number.isFinite(best) || remaining <= 0) return null;
    const source = faces[i],
      n = normals[i],
      origin = source[0];
    const sides = source.map((a, k) => cross(n, sub(source[(k + 1) % 3], a)));
    let value = best,
      seen = false;
    const lo = n.map(
      (_, k) => Math.min(...source.map((p) => p[k])) - Math.max(0, n[k] * best) - 1e-8,
    );
    const hi = n.map(
      (_, k) => Math.max(...source.map((p) => p[k])) - Math.min(0, n[k] * best) + 1e-8,
    );
    function visit(node: Branch) {
      if (
        --remaining < 0 ||
        value <= 0 ||
        lo.some((x, k) => x > node.high[k] || hi[k] < node.low[k])
      )
        return;
      if (node.children) {
        node.children.forEach(visit);
        return;
      }
      for (const j of node.ids!) {
        if (i === j || dot(n, normals[j]) >= 0) continue;
        let poly = faces[j];
        for (const [k, side] of sides.entries()) {
          const out: Vec3[] = [];
          for (const [m, a] of poly.entries()) {
            const b = poly[(m + 1) % poly.length];
            const x = dot(side, sub(a, source[k])) + 1e-10,
              y = dot(side, sub(b, source[k])) + 1e-10;
            if (x >= 0) out.push(a);
            if (x < 0 !== y < 0) out.push(mix(a, b, x / (x - y)));
          }
          poly = out;
          if (!poly.length) break;
        }
        if (!poly.length) continue;
        const distances = poly.map((x) => dot(sub(origin, x), n));
        if (Math.max(...distances) <= 0) continue;
        seen = true;
        value = Math.min(value, ...distances);
      }
    }
    visit(tree);
    return remaining >= 0 && seen && value > 0 ? value : null;
  };
  return Object.assign(cast, { bound, boundExhausted: () => remaining <= 0 });
}
function mix(a: Vec3, b: Vec3, f = 0.5) {
  return a.map((x, k) => x * (1 - f) + f * b[k]) as Vec3;
}
/** Sample actual triangles, not an extrapolation of centroid values.
 * Spread is a sampling indicator, not a certified bound on unsampled regions. */
export function inspectThickness(s: FacetShell, minimum: number, depth = 0) {
  if (!Number.isFinite(minimum) || minimum < 0) throw Error('minimum-thickness');
  const cast = probe(s),
    thin: number[] = [],
    unknown: number[] = [],
    values: (number | null)[] = [];
  let samples = 0,
    minimumHit: ReturnType<typeof cast> | null = null,
    spread = 0;
  const regions: {
    face: number;
    center: Vec3;
    reason: string;
    samples: number;
    areaMm2: number;
    sampleMinimum: number | null;
    lowerBoundMm: number | null;
  }[] = [];
  const budget = Math.min(300000, Math.max(10000, 24 * s.triangles.length));
  for (const [i, t] of s.triangles.entries()) {
    const start = samples;
    let best = Infinity,
      uncertain = false;
    let exhausted = false,
      missing = false;
    function visit([a, b, c]: Vec3[], level: number) {
      if (samples >= budget) {
        exhausted = true;
        uncertain = true;
        return;
      }
      const center = mix(mix(a, b), c, 1 / 3);
      const probes = level ? [center, ...[a, b, c].map((q) => mix(q, center, 0.06))] : [center];
      const distances: number[] = [];
      for (const p of probes) {
        if (samples >= budget) {
          exhausted = true;
          uncertain = true;
          break;
        }
        samples++;
        const hit = cast(i, p);
        if (hit.distance === null) {
          missing = true;
          uncertain = true;
          continue;
        }
        distances.push(hit.distance);
        best = Math.min(best, hit.distance);
        if (hit.distance < (minimumHit?.distance ?? Infinity)) minimumHit = hit;
      }
      if (!level || !distances.length) return;
      const diff = Math.max(...distances) - Math.min(...distances);
      spread = Math.max(spread, diff);
      if (
        diff > Math.max(1e-6, minimum * 0.01) ||
        uncertain ||
        (level === depth && level > 1 && Math.abs(best - minimum) <= minimum * 0.02)
      ) {
        if (level === 1) {
          uncertain = true;
          return;
        }
        const x = mix(a, b),
          y = mix(b, c),
          z = mix(c, a);
        for (const tri of [
          [a, x, z],
          [b, y, x],
          [c, z, y],
          [x, y, z],
        ])
          visit(tri, level - 1);
      }
    }
    visit(
      t.map((j) => s.vertices[j]),
      depth,
    );
    if (depth > 0) {
      const [a, b, c] = t.map((j) => s.vertices[j]);
      const bound = uncertain ? null : cast.bound(i, best);
      regions.push({
        face: i,
        samples: samples - start,
        areaMm2: Math.hypot(...cross(sub(b, a), sub(c, a))) / 2,
        center: mix(mix(a, b), c, 1 / 3),
        sampleMinimum: Number.isFinite(best) ? best : null,
        lowerBoundMm: bound,
        reason: exhausted
          ? 'budget'
          : missing
            ? 'no-opposite'
            : uncertain
              ? 'depth'
              : best < minimum - 1e-8
                ? 'thin'
                : bound === null && cast.boundExhausted()
                  ? 'bound-budget'
                  : bound !== null && bound >= minimum
                    ? 'bounded'
                    : 'sample-only',
      });
    }
    values.push(best === Infinity ? null : best);
    if (uncertain) unknown.push(i);
    if (best < minimum - 1e-8) thin.push(i);
  }
  return {
    thin,
    unknown,
    values,
    regions,
    unverified: regions
      .filter((r) => r.reason !== 'bounded' && r.reason !== 'thin')
      .map((r) => r.face),
    unverifiedAreaMm2: regions.reduce((sum, r) => {
      if (r.reason === 'bounded' || r.reason === 'thin') return sum;
      return sum + r.areaMm2;
    }, 0),
    minimumHit: minimumHit as ReturnType<typeof cast> | null,
    samples,
    spread,
  };
}
export function inspectCadWall(
  m: { indices: Uint32Array; positions: Float32Array; origin: Vec3; faceIds: Uint32Array },
  minimum: number,
) {
  const vertices = Array.from(
    { length: m.positions.length / 3 },
    (_, i) => m.origin.map((x, k) => x + m.positions[3 * i + k]) as Vec3,
  );
  const triangles = Array.from(
    { length: m.indices.length / 3 },
    (_, i) => Array.from(m.indices.subarray(3 * i, 3 * i + 3)) as Vec3,
  );
  if (m.faceIds.length !== triangles.length) throw Error('wall-face-mapping');
  const report = inspectThickness({ vertices, triangles }, minimum, 3);
  return {
    ...report,
    regions: report.regions.map((region) => ({ ...region, cadFace: m.faceIds[region.face] })),
    tessellation: { vertices, triangles },
  };
}

/** An oriented fan projected on a common plane covers the same polygon
 * before and after collapse. Its height range bounds both directed errors.
 * Curved fans cannot share edited vertices. */
function shellTopology(s: FacetShell) {
  const parent = s.vertices.map((_, i) => i);
  const root = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  for (const [a, b, c] of s.triangles) {
    parent[root(b)] = root(a);
    parent[root(c)] = root(a);
  }
  const shells = new Set(s.triangles.map(([a]) => root(a))).size;
  // Closed orientable triangulations have 3F=2E.
  const euler = new Set(s.triangles.flat()).size - s.triangles.length / 2;
  return { shells, handles: shells - euler / 2 };
}
export function simplifyFacets(
  s: FacetShell,
  locked: Set<number>,
  limit = 8192,
  tolerance = 1e-7,
  volumeTolerance = 1e-5,
  minimumWall = 0,
) {
  let castWall: ReturnType<typeof probe> | undefined;
  const protectedRing = new Set<number>();
  const before = s.triangles.length;
  if (before > 65536 || s.vertices.length > 65536) throw Error('simplification-budget');
  // A collapse can hide a pre-existing intersection or seal an invalid input.
  const problem = reductionInputProblem(s);
  if (problem) throw Error(problem);
  const faces = s.triangles.slice(),
    removed = new Set<number>();
  const incident = s.vertices.map(() => new Set<number>());
  faces.forEach((t, i) => t.forEach((v) => incident[v].add(i)));
  let remaining = s.vertices.length,
    maxDeviation = 0;
  for (const [v, fan] of incident.entries()) {
    if (before - removed.size <= limit && remaining <= limit) break;
    if (protectedRing.has(v) || locked.has(v) || fan.size < 3) continue;
    const ring = [...fan],
      first = normal(faces[ring[0]].map((j) => s.vertices[j]));
    const around = (j: number) =>
      new Set([...incident[j]].flatMap((i) => faces[i]).filter((k) => k !== j));
    const neighbors = around(v);
    const heights = [
      0,
      ...[...neighbors].map((j) => dot(sub(s.vertices[j], s.vertices[v]), first)),
    ];
    const offset = Math.max(...heights) - Math.min(...heights);
    const curved = offset > 1e-9;
    if (
      offset > tolerance ||
      ring.some((i) => dot(normal(faces[i].map((j) => s.vertices[j])), first) < 0.98)
    )
      continue;
    if (curved && [...neighbors].some((j) => protectedRing.has(j) || locked.has(j))) continue;
    for (const u of neighbors) {
      const other = around(u);
      if ([...neighbors].filter((k) => other.has(k)).length !== 2) continue;
      const next = ring.map((i) => faces[i].map((j) => (j === v ? u : j)) as Vec3);
      if (
        next.some((t) => {
          if (new Set(t).size < 3) return false;
          const [a, b, c] = t.map((j) => s.vertices[j]);
          const n = cross(sub(b, a), sub(c, a));
          const length = Math.hypot(...n);
          // A nearly collinear cap can have a matching unit normal due
          // to round-off. Apply the same area floor as facetProblem.
          return length < 1e-10 || !(dot(n, first) > 0.98 * length);
        })
      )
        continue;
      if (curved) {
        const cast = (castWall ??= probe(s));
        const safe = ring.every((i) => {
          const [a, b, c] = s.triangles[i].map((j) => s.vertices[j]);
          const h = cast(i, mix(mix(a, b), c, 1 / 3)).distance;
          return h !== null && h > minimumWall + 2 * offset;
        });
        if (!safe) continue;
        neighbors.forEach((j) => protectedRing.add(j));
      }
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
  const protectedFaces = s.triangles.filter((t) => t.every((j) => locked.has(j))).length;
  if (
    kept.filter((i) => faces[i].every((j) => locked.has(j)) && faces[i] === s.triangles[i])
      .length !== protectedFaces
  )
    throw Error('simplification-protected-face');
  const shell = subsetShell({ vertices: s.vertices, triangles: faces }, kept);
  const issue = facetProblem(shell);
  if (issue) throw Error(issue);
  const original = shellTopology(s),
    topology = shellTopology(shell);
  if (original.shells !== topology.shells || original.handles !== topology.handles)
    throw Error('simplification-topology');
  if (minimumWall > 0) {
    const wall = inspectThickness(shell, minimumWall, 2);
    if (wall.thin.length || wall.unknown.length || wall.unverified.length)
      throw Error('simplification-tolerance: wall');
  }
  const delta = Math.abs(facetVolume(shell) - facetVolume(s));
  if (!(delta <= volumeTolerance && maxDeviation <= tolerance))
    throw Error('simplification-tolerance');
  return {
    shell,
    kept,
    before,
    after: shell.triangles.length,
    maxDeviation,
    protectedFaces,
    originalTopology: original,
    delta,
    topology,
    relativeVolumeError: delta / Math.abs(facetVolume(s)),
  };
}
