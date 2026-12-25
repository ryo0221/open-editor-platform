import type { ResultSource, ResultClass } from './results';
export type Geometry = {
  vertices: readonly (readonly number[])[];
  triangles: readonly (readonly number[])[];
};
export const states: ResultClass[] = [
  { label: '対応なし', color: [0.17, 0.14, 0.62] },
  { label: '離間・圧力ゼロ', color: [0.53, 0.65, 0.77] },
  { label: '固着', color: [0.02, 0.6, 0.48] },
  { label: '滑り', color: [0.87, 0.28, 0.04] },
  { label: '初期き裂', color: [0.2, 0.06, 0.42] },
  { label: '損傷進行', color: [0.97, 0.54, 0.04] },
  { label: '完全損傷', color: [0.83, 0.02, 0.04] },
  { label: '接合', color: [0.06, 0.36, 0.79] },
  { label: '前縁', color: [1, 0, 0.46] },
];
export type Samples = {
  points: number[][];
  values: number[];
  classes?: ResultClass[];
  range?: [number, number];
  front?: number[][][];
};
export function historySource(
  g: Geometry,
  values?: number[],
  classes?: ResultClass[],
): ResultSource {
  const nodes = Float64Array.from(g.vertices.flat()),
    triangles = Uint32Array.from(g.triangles.flat());
  return {
    origin: '記録された形状',
    nodes,
    triangles,
    tets: new Uint32Array(),
    scalars: [
      {
        id: 'history',
        label: '履歴',
        unit: '',
        values: values ? Float64Array.from(values) : new Float64Array(nodes.length / 3),
        classes,
      },
    ],
  };
}
/** Octahedra mark discrete samples. Never interpolate damage between unrelated nodes. */
export function pointSource(s: Samples, r: number) {
  const vertices: number[][] = [],
    triangles: number[][] = [],
    values: number[] = [];
  const add = (p: number[], v: number, radius: number) => {
    const n = vertices.length;
    for (let k = 0; k < 3; k++)
      for (const sign of [-1, 1]) {
        const xyz = p.slice();
        xyz[k] += sign * radius;
        vertices.push(xyz);
        values.push(v);
      }
    for (let x = 0; x < 2; x++)
      for (let y = 0; y < 2; y++)
        for (let z = 0; z < 2; z++) {
          const t = [n + x, n + 2 + y, n + 4 + z];
          triangles.push((x + y + z) % 2 ? t : t.reverse());
        }
  };
  s.points.forEach((p, i) => {
    if (Number.isFinite(s.values[i])) add(p, s.values[i], r);
  });
  for (const [a, b] of s.front ?? []) {
    if (!a || !b) continue;
    const n = Math.min(
      120,
      Math.max(1, Math.ceil(Math.hypot(...a.map((x, i) => x - b[i])) / (r * 0.6))),
    );
    for (let j = 0; j <= n; j++)
      add(
        a.map((x, i) => x + ((b[i] - x) * j) / n),
        8,
        r * 0.65,
      );
  }
  return historySource({ vertices, triangles }, values, s.classes);
}
export type InterfaceStep = {
  normalMPa: number[];
  opening: number[];
  slip: boolean[];
  damage: number[];
  masterTriangles?: number[] | null;
  crackFront?: number[][][];
  positions?: number[][];
  master?: number[][];
  slave?: number[][];
  growthArea: number;
  crackArea?: number;
  displacement?: number[];
  directionalWork?: { negative: boolean } | null;
};
export function stateAt(row: InterfaceStep, i: number, seed?: boolean[]) {
  if ((row.masterTriangles?.[i] ?? 0) < 0) return 0;
  if (seed?.[i]) return 4;
  if (row.damage[i] >= 1) return 6;
  if (row.damage[i] > 0) return 5;
  if (row.slip[i]) return 3;
  if (row.normalMPa[i] < 0) return 2;
  return row.opening[i] > 0 || row.masterTriangles ? 1 : 7;
}
