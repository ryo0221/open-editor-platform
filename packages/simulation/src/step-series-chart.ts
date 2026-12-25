/** Where the convergence graph of the three series puts its lines (docs/cad-step-series.md). */
import { niceStep } from './design-chart';
import type { ErrorMeasure } from './step-errors';
import type { SeriesSummary } from './step-series';

export const seriesChartSize = {
  width: 320,
  height: 170,
  pad: { left: 40, right: 14, top: 12, bottom: 30 },
};
export const seriesKeys = ['reference', 'sensitivity', 'independent'] as const;
export type SeriesKey = (typeof seriesKeys)[number];

/** Every value as its difference from the reference shape on the finest mesh, in percent. */
export function seriesChart(
  measure: ErrorMeasure,
  series: Record<SeriesKey, SeriesSummary | undefined>,
  tolerance: number,
) {
  const { width, height, pad } = seriesChartSize;
  const base = series.reference?.levels.at(-1)?.[measure];
  const count = series.reference?.levels.length ?? 0;
  const values = seriesKeys.map((key) => ({
    key,
    values: (series[key]?.levels ?? []).map((l) => {
      const v = l[measure];
      return v === null || !base ? null : (v / base - 1) * 100;
    }),
  }));
  const band = tolerance * 100;
  const all = [-band, band, ...values.flatMap((s) => s.values.filter((v) => v !== null))];
  const step = niceStep(Math.max(...all) - Math.min(...all));
  const lo = Math.floor(Math.min(...all) / step) * step;
  const hi = Math.ceil(Math.max(...all) / step) * step;
  const x = (i: number) => pad.left + ((width - pad.left - pad.right) * i) / Math.max(1, count - 1);
  const y = (v: number) =>
    height - pad.bottom - ((v - lo) / (hi - lo)) * (height - pad.top - pad.bottom);
  const ticks = Array.from({ length: Math.round((hi - lo) / step) + 1 }, (_, i) => {
    const value = Number((lo + i * step).toPrecision(8));
    return { value, y: y(value) };
  });
  return {
    ticks,
    band: { top: y(band), bottom: y(-band) },
    columns: Array.from({ length: count }, (_, i) => x(i)),
    lines: values.map((s) => {
      const points = s.values.map((v, i) => (v === null ? null : { x: x(i), y: y(v), value: v }));
      // A missing step breaks the line; it is never bridged.
      const runs: string[] = [];
      let run: string[] = [];
      for (const p of [...points, null]) {
        if (p) run.push(p.x.toFixed(2) + ',' + p.y.toFixed(2));
        else {
          if (run.length > 1) runs.push(run.join(' '));
          run = [];
        }
      }
      return { key: s.key, points, runs };
    }),
  };
}
