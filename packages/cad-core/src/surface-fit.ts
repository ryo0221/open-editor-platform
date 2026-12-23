import { facetVolume, type FacetShell } from './facets';
import type { Vec3 } from './model';
import { cross, sub } from './shells';

/** Recognise axis-aligned prisms and vertical circular cylinders, or interpolate
 * a rectangular height field with a single clamped cubic B-spline (unit weights).
 * A flat perimeter makes each boundary exactly coincide with the planar sides. */
function aligned(s: FacetShell, mm: number, mm3: number) {
  if (![mm, mm3].every((x) => Number.isFinite(x) && x >= 0)) throw Error('fit-tolerance');
  const { vertices: v, triangles: t } = s;
  const [x, y, z] = [0, 1, 2].map((k) => v.map((p) => p[k]));
  const a = Math.min(...x),
    b = Math.min(...y),
    c = Math.min(...z);
  const w = Math.max(...x) - a,
    d = Math.max(...y) - b,
    h = Math.max(...z) - c;
  const center: Vec3 = [a + w / 2, b + d / 2, c],
    radius = w / 2;
  const radial = (p: Vec3) => Math.hypot(p[0] - center[0], p[1] - center[1]);
  const points = t.map((f) => f.map((i) => v[i]));
  let deviation = 0,
    worst = 0,
    volume = 0;
  const report = (err: number, i: number) => {
    if (err > deviation) {
      deviation = err;
      worst = i;
    }
  };
  let kind: 'box' | 'cylinder' | 'spline';
  let poles: Vec3[][] = [];
  const sides = points.map((f) =>
    [
      [0, a],
      [0, a + w],
      [1, b],
      [1, b + d],
      [2, c],
      [2, c + h],
    ].findIndex(([k, x]) => f.every((p) => Math.abs(p[k] - x) < 1e-9)),
  );
  const faces: string[] = [];
  if (sides.every((i) => i >= 0)) {
    kind = 'box';
    volume = w * d * h;
    for (const side of sides) faces.push(['-x', '+x', '-y', '+y', 'bottom', 'top'][side]);
  } else if (
    Math.abs(w - d) < 1e-8 &&
    points.every((f, i) => sides[i] >= 4 || f.every((p) => Math.abs(radial(p) - radius) < 1e-8))
  ) {
    kind = 'cylinder';
    volume = Math.PI * radius ** 2 * h;
    points.forEach((f, i) => {
      faces.push(sides[i] === 4 ? 'bottom' : sides[i] === 5 ? 'top' : 'side');
      if (sides[i] >= 4) return;
      for (const [k, p] of f.entries()) {
        const q = f[(k + 1) % 3];
        report(Math.abs(radius - radial([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, c])), i);
      }
    });
  } else {
    kind = 'spline';
    const top = points.filter((f, i) => {
      if (sides[i] >= 0 && sides[i] < 5) {
        faces.push(['-x', '+x', '-y', '+y', 'bottom'][sides[i]]);
        return false;
      }
      if (cross(sub(f[1], f[0]), sub(f[2], f[0]))[2] <= 0) throw Error('fit-overhang:' + i);
      faces.push('top');
      return true;
    });
    const rim = top
      .flat()
      .filter((p) => p[0] === a || p[0] === a + w || p[1] === b || p[1] === b + d);
    const level = rim[0]?.[2];
    if (level === undefined || rim.some((p) => Math.abs(p[2] - level) > 1e-8))
      throw Error('fit-boundary');
    // Interpolate z at the 4 x 4 tensor grid by inverting the Bernstein collocation matrix.
    const grid = Array.from({ length: 4 }, (_, i) =>
      Array.from({ length: 4 }, (_, j) => {
        // The original triangulation need not contain the sample points.
        const X = a + (w * i) / 3,
          Y = b + (d * j) / 3;
        for (const [p, q, r] of top) {
          const u = sub(q, p),
            v = sub(r, p),
            den = u[0] * v[1] - u[1] * v[0];
          const l = ((X - p[0]) * v[1] - (Y - p[1]) * v[0]) / den;
          const m = ((Y - p[1]) * u[0] - (X - p[0]) * u[1]) / den;
          if (l >= -1e-10 && m >= -1e-10 && l + m <= 1 + 1e-10) return p[2] + l * u[2] + m * v[2];
        }
        throw Error('fit-grid:' + i + ',' + j);
      }),
    );
    const inverse = [
      [1, 0, 0, 0],
      [-5 / 6, 3, -1.5, 1 / 3],
      [1 / 3, -1.5, 3, -5 / 6],
      [0, 0, 0, 1],
    ];
    poles = inverse.map((u, i) =>
      inverse.map(
        (r, j) =>
          [
            a + (w * i) / 3,
            b + (d * j) / 3,
            u.reduce((sum, x, k) => sum + x * r.reduce((s, y, l) => s + y * grid[k][l], 0), 0),
          ] as Vec3,
      ),
    );
    if (poles.flat().some((p) => p[2] <= c)) throw Error('fit-floor');
    volume = (w * d * poles.flat().reduce((s, p) => s + p[2] - c, 0)) / 16;
    const basis = (u: number) => [(1 - u) ** 3, 3 * u * (1 - u) ** 2, 3 * u * u * (1 - u), u ** 3];
    // Bound interpolation error between samples using a bound on the Hessian
    // of the cubic patch in normalised coordinates (the triangle is affine).
    let bound = 0;
    for (let i = 0; i < 4; i++)
      for (let j = 0; j < 4; j++) {
        const Z = (k: number, l: number) => poles[k][l][2];
        if (i < 2) bound = Math.max(bound, 6 * Math.abs(Z(i, j) - 2 * Z(i + 1, j) + Z(i + 2, j)));
        if (j < 2) bound = Math.max(bound, 6 * Math.abs(Z(i, j) - 2 * Z(i, j + 1) + Z(i, j + 2)));
        if (i < 3 && j < 3)
          bound = Math.max(
            bound,
            9 * Math.abs(Z(i, j) - Z(i + 1, j) - Z(i, j + 1) + Z(i + 1, j + 1)),
          );
      }
    const N = 12;
    points.forEach((f, i) => {
      if (faces[i] !== 'top') return;
      const span = Math.max(
        ...f.map((p, k) =>
          Math.hypot((p[0] - f[(k + 1) % 3][0]) / w, (p[1] - f[(k + 1) % 3][1]) / d),
        ),
      );
      for (let l = 0; l <= N; l++)
        for (let m = 0; m <= N - l; m++) {
          const [x, y, z] = [0, 1, 2].map(
            (k) => (f[0][k] * l + f[1][k] * m + f[2][k] * (N - l - m)) / N,
          );
          const u = basis((x - a) / w),
            r = basis((y - b) / d);
          const height = u.reduce(
            (sum, x, k) => sum + x * r.reduce((s, y, l) => s + y * poles[k][l][2], 0),
            0,
          );
          report(Math.abs(height - z) + bound * (span / N) ** 2, i);
        }
    });
  }
  const delta = Math.abs(volume - facetVolume(s));
  if (deviation > mm || delta > mm3)
    throw Error('fit-tolerance: facet:' + worst + ' / ' + deviation + ' mm / ' + delta + ' mm³');
  return {
    kind,
    faces,
    volume,
    delta,
    deviation,
    poles,
    center,
    radius,
    origin: [a, b, c] as Vec3,
    w,
    d,
    h,
  };
}

import { keyFrame } from './motions';
import { dot } from './shells';
import type { Quaternion } from './model';
const unit = (v: Vec3) => v.map((x) => x / Math.hypot(...v)) as Vec3;
type Fit = Omit<ReturnType<typeof aligned>, 'kind'> & {
  kind: 'box' | 'cylinder' | 'spline' | 'patches';
  rotation?: Quaternion;
  patches?: Record<number, Vec3[][]>;
  seams?: {
    ridge: number;
    smooth: number;
    maxAngleDeg: number;
    gap: number;
    angleBoundDeg: number;
    worstEdge: number[];
    worstT: number;
    intervals: number;
    refit: number;
    tangent: number;
    toleranceDeg: number;
  };
};
export function fitFacets(s: FacetShell, mm: number, mm3: number): Fit {
  if (![mm, mm3].every((x) => Number.isFinite(x) && x >= 0)) throw Error('fit-tolerance');
  try {
    return aligned(s, mm, mm3);
  } catch (e) {
    if ((e as Error).message.startsWith('fit-tolerance')) throw e;
  }
  const v = s.vertices;
  const normals = s.triangles.map(([a, b, c]) => unit(cross(sub(v[b], v[a]), sub(v[c], v[a]))));
  // Try cap normals and polygon edge/radial directions. Limit the number of frames.
  const groups = new Map<string, { n: Vec3; ids: number[] }>();
  normals.forEach((n, i) => {
    const key = n.map((x) => Math.round(1e7 * x)).join();
    const g = groups.get(key) ?? { n, ids: [] as number[] };
    g.ids.push(i);
    groups.set(key, g);
  });
  for (const { n: z, ids } of [...groups.values()]
    .sort((a, b) => b.ids.length - a.ids.length)
    .slice(0, 6)) {
    if (ids.length < 2) continue;
    const [a, b, c] = s.triangles[ids[0]].map((i) => v[i]);
    const points = [...new Set(ids.flatMap((i) => s.triangles[i]))].map((i) => v[i]);
    const center = [0, 1, 2].map((k) =>
      points.reduce((r, p) => r + p[k] / points.length, 0),
    ) as Vec3;
    for (const edge of [sub(a, center), sub(b, center), sub(b, a), sub(c, a), sub(c, b)]) {
      if (Math.hypot(...edge) < 1e-8) continue;
      const y = unit(cross(z, edge)),
        x = cross(y, z);
      const local = {
        ...s,
        vertices: v.map((p) => [dot(p, x), dot(p, y), dot(p, z)] as Vec3),
      };
      let fit;
      try {
        fit = aligned(local, mm, mm3);
      } catch {
        continue;
      }
      if (fit.kind === 'spline') continue;
      const world = (p: Vec3) => x.map((r, k) => r * p[0] + y[k] * p[1] + z[k] * p[2]) as Vec3;
      return {
        ...fit,
        origin: world(fit.origin),
        center: world(fit.center),
        rotation: keyFrame(z, y),
      };
    }
  }
  // Prefer a tangent pairing. For residual normal differences
  // re-fit the same input using the other diagonal priorities. Never relabel
  // a smooth seam as a ridge to evade the continuity test.
  let problem: unknown;
  let best: Fit | undefined;
  for (let rotation = 0; rotation < 3; rotation++) {
    try {
      const candidate = fitPairs(s, mm, mm3, normals, rotation);
      const audit = candidate.seams!;
      if (audit.smooth === audit.tangent) return candidate;
      if (!best || audit.angleBoundDeg < best.seams!.angleBoundDeg) best = candidate;
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !/^fit-(normal|seam-unresolved|tolerance: no admissible patch)/.test(error.message)
      )
        throw error;
      problem = error;
    }
  }
  if (best) return best;
  throw problem;
}
function fitPairs(s: FacetShell, mm: number, mm3: number, normals: Vec3[], rotation: number): Fit {
  const v = s.vertices;
  // Each paired quad has a tensor-product bilinear map, degree elevated
  // to cubic. Its difference from either triangular interpolant is bounded
  // by |a-b+c-d|/4. The volume change is half the signed diagonal flip.
  const patches: Record<number, Vec3[][]> = {},
    faces = s.triangles.map((_, i) => 'facet:' + i);
  const edges = new Map<string, number>();
  let deviation = 0,
    change = 0;
  const seams = {
    ridge: 0,
    smooth: 0,
    maxAngleDeg: 0,
    gap: 0,
    angleBoundDeg: 0,
    worstEdge: [] as number[],
    worstT: 0,
    intervals: 0,
    refit: rotation,
    tangent: 0,
    toleranceDeg: (Math.acos(0.95) * 180) / Math.PI,
  };
  const used = new Set<number>();
  const owner = s.triangles.map((_, i) => i);
  const corners = new Map<number, number[]>();
  for (const [i, t] of s.triangles.entries())
    for (let order = 0; order < 3; order++) {
      const k = (order + rotation) % 3;
      const from = t[k],
        to = t[(k + 1) % 3],
        j = edges.get(to + ',' + from);
      edges.set(from + ',' + to, i);
      if (j === undefined) continue;
      const cosine = dot(normals[i], normals[j]);
      if (cosine < 0.95) continue;
      if (used.has(i) || used.has(j)) continue;
      const [a, b, c, d] = [
        to,
        t[(k + 2) % 3],
        from,
        s.triangles[j].find((q) => q !== from && q !== to)!,
      ].map((q) => v[q]);
      const error = Math.hypot(...sub(sub(a, b), sub(d, c))) / 4;
      if (
        error > mm ||
        [cross(sub(b, a), sub(d, a)), cross(sub(c, b), sub(d, b))].some(
          (n) => !(dot(unit(n), normals[i]) > 0.95),
        )
      )
        continue;
      const delta = dot(sub(b, a), cross(sub(c, a), sub(d, a))) / 12;
      if (Math.abs(change + delta) > mm3) continue;
      patches[j] = Array.from({ length: 4 }, (_, u) =>
        Array.from(
          { length: 4 },
          (_, w) =>
            a.map(
              (q, k) =>
                (q * (3 - u) * (3 - w) + b[k] * u * (3 - w) + c[k] * u * w + d[k] * (3 - u) * w) /
                9,
            ) as Vec3,
        ),
      );
      owner[i] = j;
      corners.set(j, [
        to,
        t[(k + 2) % 3],
        from,
        s.triangles[j].find((q) => q !== from && q !== to)!,
      ]);
      used.add(i);
      used.add(j);
      faces[i] = faces[j] = 'patch:' + j;
      change += delta;
      deviation = Math.max(deviation, error);
    }
  // Bilinear boundaries are straight. Their endpoint errors bound the
  // entire seam gap. The unnormalised normal varies linearly on each edge.
  const frames = new Map<number, Map<number, { point: Vec3; normal: Vec3 }>>();
  for (const [index, ids] of corners) {
    const net = patches[index];
    const p = [net[0][0], net[3][0], net[3][3], net[0][3]];
    frames.set(
      index,
      new Map(
        ids.map((id, k) => [
          id,
          {
            point: p[k],
            normal: cross(sub(p[(k + 1) % 4], p[k]), sub(p[(k + 3) % 4], p[k])),
          },
        ]),
      ),
    );
  }
  const frame = (i: number, id: number) =>
    frames.get(owner[i])?.get(id) ?? { point: v[id], normal: normals[i] };
  for (const [key, i] of edges) {
    const [a, b] = key.split(',').map(Number),
      j = edges.get(b + ',' + a);
    if (j === undefined) throw Error('fit-open');
    if (i > j || owner[i] === owner[j]) continue;
    const ridge = dot(normals[i], normals[j]) < 0.95;
    if (ridge) seams.ridge++;
    else seams.smooth++;
    for (const id of [a, b]) {
      seams.gap = Math.max(seams.gap, Math.hypot(...sub(frame(i, id).point, frame(j, id).point)));
    }
    if (ridge) continue;
    // The cross product of affine normals is quadratic. Check the
    // Bernstein coefficients (including the mixed term) and scale by
    // lower bounds on both normal lengths to certify near-parallelism.
    const x = frame(i, a).normal,
      y = frame(i, b).normal,
      u = frame(j, a).normal,
      vv = frame(j, b).normal;
    auditNormals([x, u], [y, vv], a, b, seams);
    const mixed = cross(x, vv).map((q, k) => (q + cross(y, u)[k]) / 2);
    const minimum = (x: Vec3, y: Vec3) => {
      const d = sub(y, x),
        t = Math.min(1, Math.max(0, -dot(x, d) / (dot(d, d) || 1)));
      return Math.hypot(...x.map((q, k) => q + t * d[k]));
    };
    const scale = minimum(x, y) * minimum(u, vv);
    if (
      scale > 0 &&
      Math.max(Math.hypot(...cross(x, u)), Math.hypot(...mixed), Math.hypot(...cross(y, vv))) <=
        1e-9 * scale
    )
      seams.tangent++;
  }
  if (seams.gap > mm) throw Error('fit-seam-gap');
  if (!used.size) throw Error('fit-tolerance: no admissible patch');
  return {
    kind: 'patches',
    patches,
    faces,
    seams,
    volume: facetVolume(s) + change,
    delta: Math.abs(change),
    deviation,
    poles: [],
    center: [0, 0, 0],
    origin: [0, 0, 0],
    radius: 0,
    w: 0,
    d: 0,
    h: 0,
  };
}

// The two unnormalised normals of a bilinear patch pair vary affinely along their common edge.
export function auditNormals(
  start: [Vec3, Vec3],
  end: [Vec3, Vec3],
  a: number,
  b: number,
  seams: Pick<
    NonNullable<Fit['seams']>,
    'intervals' | 'worstEdge' | 'worstT' | 'maxAngleDeg' | 'angleBoundDeg'
  >,
) {
  const at = (k: number, t: number) => {
    const x = start[k],
      y = end[k];
    return unit(x.map((q, d) => q * (1 - t) + t * y[d]) as Vec3);
  };
  const angle = (x: Vec3, y: Vec3) =>
    (Math.atan2(Math.hypot(...cross(x, y)), dot(x, y)) * 180) / Math.PI;
  // On a nondegenerate affine normal segment the unit directions lie
  // on the shorter spherical arc. Bound the relative angle by arc lengths.
  function visit(l: number, r: number, depth: number) {
    if (++seams.intervals > 300000) throw Error('fit-seam-budget');
    const mid = (l + r) / 2;
    const sample = (t: number) => {
      const value = angle(at(0, t), at(1, t));
      if (!Number.isFinite(value) || value > (Math.acos(0.95) * 180) / Math.PI)
        throw Error('fit-normal: ' + a + ',' + b + ' t=' + t);
      if (value > seams.maxAngleDeg) {
        seams.maxAngleDeg = value;
        seams.worstEdge = [a, b];
        seams.worstT = t;
      }
      return value;
    };
    const left = sample(l),
      right = sample(r),
      center = sample(mid);
    const arc = angle(at(0, l), at(0, r)) + angle(at(1, l), at(1, r));
    const bound = Math.min(left, right) + arc;
    if (bound > (Math.acos(0.95) * 180) / Math.PI || bound > Math.max(left, right, center) + 0.5) {
      if (!depth) throw Error('fit-seam-unresolved');
      visit(l, mid, depth - 1);
      visit(mid, r, depth - 1);
    } else seams.angleBoundDeg = Math.max(seams.angleBoundDeg, bound);
  }
  visit(0, 1, 14);
}
