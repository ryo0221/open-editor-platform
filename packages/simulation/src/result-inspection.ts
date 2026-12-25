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
