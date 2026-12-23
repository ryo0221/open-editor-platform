import { facetVolume, type FacetShell } from './facets';
import type { Vec3 } from './model';
import { cross, sub } from './shells';

/** Recognise axis-aligned prisms and vertical circular cylinders, or interpolate
 * a rectangular height field with a single clamped cubic B-spline (unit weights).
 * A flat perimeter makes each boundary exactly coincide with the planar sides. */
export function fitFacets(s: FacetShell, mm: number, mm3: number) {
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
