import type { CadInterferenceFinding, CadSweepReport } from './interference';

export interface CadSampledContact {
  firstTick: number;
  lastTick: number;
  count: number;
  peakTick: number;
  peak: CadInterferenceFinding;
}

/** Runs of adjacent observations only. No inference about motion between samples. */
export function sampledContacts(
  report: Extract<CadSweepReport, { status: 'ok' }>,
  ticks: readonly number[],
) {
  if (
    ticks.length !== report.samples ||
    !ticks.every((t, i) => Number.isFinite(t) && (!i || t > ticks[i - 1]!))
  )
    throw Error('Invalid sweep times');
  const runs: CadSampledContact[] = [];
  let previous = new Map<string, CadSampledContact>();
  let index = 0;
  for (const tick of ticks) {
    const current = new Map<string, CadSampledContact>();
    const hit = report.hits[index];
    if (hit?.tick === tick) {
      index++;
      for (const f of hit.findings) {
        const key = JSON.stringify([f.kind, ...[JSON.stringify(f.a), JSON.stringify(f.b)].sort()]);
        if (current.has(key)) throw Error('Duplicate pair at one sample');
        const existing = previous.get(key);
        const run = existing ?? {
          firstTick: tick,
          lastTick: tick,
          count: 0,
          peakTick: tick,
          peak: f,
        };
        if (!existing) runs.push(run);
        run.lastTick = tick;
        run.count++;
        if (f.depthMm > run.peak.depthMm) {
          run.peakTick = tick;
          run.peak = f;
        }
        current.set(key, run);
      }
    }
    previous = current;
  }
  if (index !== report.hits.length) throw Error('Missing sweep times');
  return runs;
}
