import type { ResultSource, ResultSection } from './results';
export function retained(p: readonly number[], s?: ResultSection) {
  return !s || (p[s.axis] - s.offset) * (s.reverse ? -1 : 1) <= 0;
}
export function sampleAt(source: ResultSource, id: number, gain = 0) {
  return Array.from(
    { length: 3 },
    (_, i) => source.nodes[id * 3 + i] + gain * (source.displacement?.[id * 3 + i] ?? 0),
  );
}
export function pickSample(
  source: ResultSource,
  face: number,
  p: number[],
  gain: number,
  section?: ResultSection,
) {
  const ids = Array.from(source.triangles.slice(3 * face, 3 * face + 3)).filter((id) =>
    retained(sampleAt(source, id), section),
  );
  const distance = (id: number) =>
    Math.hypot(...sampleAt(source, id, gain).map((v, k) => v - p[k]));
  return ids.sort((a, b) => distance(a) - distance(b))[0];
}
export function coincident(source: ResultSource, id: number) {
  const p = sampleAt(source, id),
    ids: number[] = [];
  for (let i = 0; i < source.nodes.length; i += 3)
    if (p.every((v, k) => Math.abs(source.nodes[i + k] - v) < 1e-8)) ids.push(i / 3);
  return ids;
}
export const xyz = (p: readonly number[]) => p.map((v) => v.toFixed(4)).join(', ') + ' mm';
