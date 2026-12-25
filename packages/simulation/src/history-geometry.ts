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
export function classColor(c: ResultClass) {
  return 'rgb(' + c.color.map((x) => Math.round(x * 255)).join(',') + ')';
}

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
  // An intact cohesive spring carries tensile traction across a positive
  // opening. Only an unloaded opening represents a traction-free gap.
  const traction = row.normalMPa[i];
  if (traction > 0) return 7;
  if (traction < 0) return row.slip[i] ? 3 : 2;
  return row.opening[i] > 0 || row.masterTriangles ? 1 : 7;
}

// Follow the same integration point across increments. A triangle ID is a
// projection, not a contact force. An unmatched sample has no measured pressure.
export function contactPhase(history: readonly InterfaceStep[], index: number) {
  const now = history[index];
  let missing = 0,
    open = 0,
    stick = 0,
    slip = 0,
    recovered = false;
  for (let i = 0; i < now.normalMPa.length; i++) {
    const code = stateAt(now, i);
    if (code === 0) {
      missing++;
      continue;
    }
    if (code === 1 && now.opening[i] > 0) open++;
    if (code !== 2 && code !== 3) continue;
    if (code === 2) stick++;
    else slip++;
    let separated = false,
      unknown = false;
    for (let k = index - 1; k >= 0; k--) {
      const prev = history[k],
        state = stateAt(prev, i);
      if (state === 2 || state === 3) {
        if (separated) return '再接触';
        if (unknown) recovered = true;
        break;
      }
      if (state === 0) unknown = true;
      if (state === 1 && prev.opening[i] > 0) separated = true;
    }
  }
  if (recovered) return '再接触（対応復帰）';
  if (slip) return '滑り';
  if (stick) return '押付け・固着';
  if (missing === now.normalMPa.length) return '対応なし・面圧未評価';
  if (open === now.normalMPa.length) return '完全離間';
  return missing ? '一部対応なし' : '面圧ゼロ';
}

export type FrameEvent = { index: number; label: string; points: number[]; reason: string };
export function interfaceEvents(rows: readonly InterfaceStep[], seed?: boolean[]) {
  const events: FrameEvent[] = [];
  const seen = new Set<number>(),
    gaps = new Set<number>(),
    missing = new Set<number>();
  rows.forEach((row, index) => {
    const groups = new Map<string, FrameEvent>();
    const add = (label: string, reason: string, i: number) => {
      let event = groups.get(label);
      if (!event) {
        event = { index, label, reason, points: [] };
        groups.set(label, event);
      }
      event.points.push(i);
    };
    const prev = rows[index - 1];
    row.normalMPa.forEach((p, i) => {
      const code = stateAt(row, i, seed);
      const before = prev && stateAt(prev, i, seed);
      if (code === 0) {
        if (before !== 0) add('対応喪失', '相手面なし・圧力未評価', i);
        missing.add(i);
        return;
      }
      if (missing.delete(i)) add('対応復帰', '相手面を再取得', i);
      if (code === 1 && row.opening[i] > 0) {
        if (!gaps.has(i)) add('離間', '開口正・法線応力ゼロ', i);
        gaps.add(i);
      }
      if (code === 2 || code === 3) {
        const gap = gaps.delete(i);
        if (!seen.has(i)) add('初回押付け', '初めて圧縮を記録', i);
        else if (gap) add('再接触', '離間後に圧縮を記録', i);
        if (before === 2 && code === 3) add('滑り開始', '固着から滑りへ変化', i);
        seen.add(i);
      }
      if (code === 5 || code === 6) {
        if (!prev?.damage[i]) add('損傷開始', '損傷が正になった最初の記録', i);
        else if (row.damage[i] > prev.damage[i]) add('損傷進展', '損傷値が増加', i);
        if (code === 6 && before !== 6) add('完全損傷', '損傷値が1に到達', i);
      }
    });
    events.push(...groups.values());
  });
  return events;
}
