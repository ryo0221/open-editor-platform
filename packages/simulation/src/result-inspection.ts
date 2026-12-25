import type { ResultSource } from './results';

export function surfaceMinimum(source: ResultSource, field: string) {
  const values = source.scalars.find((s) => s.id === field)?.values;
  if (!values || !values.length || values.length * 3 !== source.nodes.length) return;
  let index = -1,
    value = Infinity,
    ties = 0;
  for (let i = 0; i < values.length; i++) {
    const n = values[i]!;
    if (!Number.isFinite(n)) continue;
    if (n < value) {
      value = n;
      index = i;
      ties = 1;
    } else if (n === value) ties++;
  }
  return index < 0
    ? undefined
    : { value, ties, at: Array.from(source.nodes.slice(3 * index, 3 * index + 3)) };
}

export function signedChange(a: number | undefined, b: number | undefined) {
  if (a === undefined || b === undefined || !Number.isFinite(a) || !Number.isFinite(b)) return '—';
  const diff = b - a;
  return (diff > 0 ? '+' : '') + diff.toPrecision(4);
}

export function safetyText(check: { result: string; factor?: number | null }, held: boolean) {
  if (held || check.result === '判定保留') return '△ 判定保留';
  if (check.factor == null || !Number.isFinite(check.factor)) return '— 未評価';
  const status =
    check.result === '指定基準内'
      ? '○ 適合'
      : check.result === '指定基準未達'
        ? '× 未達'
        : undefined;
  return status ? status + ' ×' + check.factor.toFixed(3) : '— 未評価';
}

/** Only paired node-motion trials carry both the parent mesh and the ordered
 * element-side sampling map. Independent remeshes may have identical counts. */
export function pairedDifference(a: ResultSource, b: ResultSource, field: string) {
  const x = a.sampling,
    y = b.sampling;
  const left = a.scalars.find((f) => f.id === field),
    right = b.scalars.find((f) => f.id === field);
  if (
    !x ||
    !y ||
    !x.input ||
    x.input !== y.input ||
    !x.original ||
    x.original !== x.frameId ||
    x.original !== y.original ||
    !x.sampleMap ||
    x.sampleMap !== y.sampleMap ||
    x.location !== y.location ||
    !left ||
    !right ||
    left.unit !== right.unit ||
    left.values.length !== right.values.length ||
    left.values.length * 3 !== a.nodes.length ||
    a.nodes.length !== b.nodes.length ||
    a.triangles.length !== b.triangles.length ||
    !a.triangles.every((v, i) => b.triangles[i] === v)
  )
    return;
  let max = 0,
    at = 0;
  const values = Float64Array.from(right.values, (v, i) => {
    const delta = v - left.values[i]!;
    if (Math.abs(delta) > max) {
      max = Math.abs(delta);
      at = i;
    }
    return delta;
  });
  if (!values.every(Number.isFinite) || !values.length) return;
  const range: [number, number] = [-max, max];
  return {
    source: { ...b, scalars: [{ ...right, values, range }] },
    range,
    at,
    delta: values[at],
    baseline: left.values[at],
    trial: right.values[at],
  };
}
