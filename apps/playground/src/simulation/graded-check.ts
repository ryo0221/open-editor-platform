import {
  jacobianRatio,
  meshShapeQuality,
  shapeGradients,
  principalOf,
  vonMisesOf,
  tet10Edges,
  type FemMesh,
} from '@editor-platform/geometry-fem';

// Independent replay of the free-wall reference studies. These material constants
// apply only to the supplied synthetic end-traction verification series.
interface Level {
  nodes: number[];
  u: number[];
  cells: number[];
  stepHash: string;
  meshHash: string;
  vmAt?: number[];
  principalAt?: number[];
  maxh: number;
  volume: number;
  meshVolume: number;
  reaction: number;
  residual: number;
  vm: number;
  principal: number;
  displacement: number;
  elements: number;
  area: number;
}
type Study = { kind: string; part: string; sides: Level[][] };
const positions: [number, number, number][] = [
  [0, 0, 0],
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];
for (const [a, b] of tet10Edges)
  positions.push(
    positions[a]!.map((v, k) => (v + positions[b]![k]!) / 2) as [number, number, number],
  );
function check(ok: boolean) {
  if (!ok) throw Error('形状、品質、荷重または解析値が一致しません');
}
function solveLevel(r: Level) {
  const n = r.nodes.length / 3;
  check(
    Number.isInteger(n) &&
      n > 0 &&
      n < 500000 &&
      r.cells.length === 10 * r.elements &&
      r.elements > 0 &&
      r.elements < 200000 &&
      Array.isArray(r.cells) &&
      r.cells.every((x) => Number.isInteger(x) && x >= 0 && x < n) &&
      Array.isArray(r.nodes) &&
      r.nodes.every(Number.isFinite) &&
      Array.isArray(r.u) &&
      r.u.length === 3 * n &&
      r.u.every(Number.isFinite),
  );
  check(
    [r.area, r.volume, r.maxh, r.meshVolume, r.vm, r.principal, r.displacement].every(
      (v) => Number.isFinite(v) && v > 0,
    ) &&
      Number.isFinite(r.reaction) &&
      Math.abs(r.reaction + 500) < 1e-4 &&
      Number.isFinite(r.residual) &&
      r.residual >= 0 &&
      r.residual < 1e-8,
  );
  const mesh: FemMesh = {
    type: 'tet10',
    nodes: new Float64Array(r.nodes),
    elements: new Uint32Array(r.cells),
    shapeFaces: 0,
    shapeEdges: 0,
    boundary: {
      elements: new Uint32Array(),
      localFaces: new Uint8Array(),
      tags: new Uint32Array(),
    },
    edges: { nodes: new Uint32Array(), offsets: new Uint32Array(1) },
  };
  const quality = meshShapeQuality(mesh);
  check(!quality.below.length);
  let jac = Infinity,
    vm = 0,
    principal = 0,
    displacement = 0,
    volume = 0;
  const u = new Float64Array(r.u);
  for (let i = 0; i < u.length; i += 3)
    displacement = Math.max(displacement, Math.hypot(u[i]!, u[i + 1]!, u[i + 2]!));
  for (let e = 0; e < r.elements; e++) {
    jac = Math.min(jac, jacobianRatio(mesh, e));
    check(jac >= 0.1);
    for (const p of positions) {
      const { dN } = shapeGradients(mesh, e, 10, p);
      const s = [0, 0, 0, 0, 0, 0];
      for (let i = 0; i < 10; i++) {
        const a = r.cells[10 * e + i]! * 3,
          x = u[a]!,
          y = u[a + 1]!,
          z = u[a + 2]!,
          g = dN[i]!;
        s[0]! += x * g[0]!;
        s[1]! += y * g[1]!;
        s[2]! += z * g[2]!;
        s[3]! += (x * g[1]! + y * g[0]!) / 2;
        s[4]! += (y * g[2]! + z * g[1]!) / 2;
        s[5]! += (z * g[0]! + x * g[2]!) / 2;
      }
      // nu = 0, sigma = E epsilon
      vm = Math.max(vm, 210000 * vonMisesOf(s));
      principal = Math.max(principal, 210000 * principalOf(s)[0]);
    }
    // Exact integration of the cubic determinant using the five point tetrahedron rule.
    volume -= (0.8 * shapeGradients(mesh, e, 10, [0.25, 0.25, 0.25]).det) / 6;
    for (let k = 0; k < 4; k++)
      volume +=
        (0.45 *
          shapeGradients(mesh, e, 10, [
            k === 1 ? 0.5 : 1 / 6,
            k === 2 ? 0.5 : 1 / 6,
            k === 3 ? 0.5 : 1 / 6,
          ]).det) /
        6;
  }
  check(
    [
      vm / r.vm,
      principal / r.principal,
      displacement / r.displacement,
      volume / r.meshVolume,
    ].every((v) => Math.abs(v - 1) < 1e-6),
  );
  return {
    vm,
    principal,
    displacement,
    volume,
    jac,
    radius: quality.minRadiusRatio,
    angle: quality.minDihedralDeg,
    elements: r.elements,
    h: r.maxh,
    vmAt: r.vmAt,
    principalAt: r.principalAt,
    mesh: r.meshHash,
    step: r.stepHash,
    area: r.area,
    reaction: r.reaction,
    residual: r.residual,
  };
}
const keys = ['vm', 'principal', 'displacement'] as const;
export function replay(input: unknown, step: string) {
  const data = input as Study;
  const volumes = new Map([
    ['multi0', 10500],
    ['double0', 18000],
    ['cross0', 3680],
  ]);
  const expected = volumes.get(data.part);
  check(
    data.kind === 'free-wall-1' &&
      !!expected &&
      data.sides.length === 2 &&
      data.sides[0]!.length === data.sides[1]!.length,
  );
  const [a, b] = data.sides.map((s) => s[0]!.stepHash);
  check(
    a !== b &&
      step === 'sha256:' + a &&
      [a, b].every((x) => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x)),
  );
  const sides = data.sides.map((series) => {
    check(series.length >= 3 && series.length <= 10);
    const levels = series.map((r, i) => {
      check(
        r.stepHash === series[0]!.stepHash &&
          Math.abs(r.volume - expected!) < 1e-5 &&
          Math.abs(r.area - series[0]!.area) < 1e-5 &&
          (!i || (r.maxh < series[i - 1]!.maxh && r.elements > series[i - 1]!.elements)) &&
          r.maxh === data.sides[0]![i]!.maxh,
      );
      return solveLevel(r);
    });
    const last = levels.at(-1)!,
      prev = levels.at(-2)!;
    return {
      levels,
      last,
      changes: keys.map((k) => Math.abs(last[k] - prev[k]) / Math.max(last[k], prev[k])),
    };
  });
  const converged = sides.every((s) => s.changes.every((x) => x <= 0.02));
  const errors = converged
    ? keys.map((k) => (sides[1]!.last[k] - sides[0]!.last[k]) / sides[0]!.last[k])
    : null;
  const factors = errors?.every((x) => Math.abs(x) <= 0.02)
    ? sides.map((s) => [250 / s.last.vm, 250 / s.last.principal])
    : null;
  return {
    part: data.part,
    sides,
    errors,
    factors,
    margins: factors?.map((pair) => pair.map((f) => f / 2 - 1)) ?? null,
    delta: errors ? keys.map((k) => sides[1]!.last[k] - sides[0]!.last[k]) : null,
  };
}
