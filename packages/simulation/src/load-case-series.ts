/**
 * The three STEP series judged for every load case, and which case is the hardest on a shape
 * (docs/cad-step-series.md). Each case is judged on its own by `compareStepSeries`; a shape passes
 * only when every case does. Nothing here loosens or repeats a judgement.
 */
import type { SimulationDocument } from '@editor-platform/simulation-core';
import type { Allowables } from './independent';
import { stepLoadCases } from './load-cases';
import {
  compareStepSeries,
  forLoadCase,
  stepSeriesVariants,
  type SeriesShape,
  type SeriesSummary,
  type StepSeriesAnswers,
} from './step-series';

export type LoadCaseId = (typeof stepLoadCases)[number]['id'];
export const strengthModes = { yield: '降伏', brittle: '脆性引張' } as const;
export type StrengthMode = keyof typeof strengthModes;
/** `outside`: the solution stands, but this strength says nothing about such a stress state. */
export type LoadVerdict = 'pass' | 'fail' | 'held' | 'outside';

/** One load on one shape: the verdict of each strength, and how much of it the stress uses. */
export interface LoadStanding<I extends string = LoadCaseId> {
  load: I;
  label: string;
  /** Why no factor is given for the solution as a whole. */
  holds: string[];
  modes: Record<StrengthMode, { verdict: LoadVerdict; text: string; factor?: number }>;
  /**
   * Stress over strength on the finest mesh, the larger of the two strengths, with the lowest and
   * the highest that the last three meshes gave. It ranks the loads, also the held ones, and is
   * no safety factor.
   */
  use: { value: number; mode: StrengthMode; range: [number, number] } | null;
}

export function standing<I extends string>(
  { id, label }: { id: I; label: string },
  summary: SeriesSummary,
  values: Allowables,
): LoadStanding<I> {
  const verdict = (r: SeriesSummary['yield']) => ({
    verdict: ('factor' in r && r.factor !== undefined
      ? r.result === '指定基準内'
        ? 'pass'
        : 'fail'
      : summary.holds.length || r.result === '判定保留'
        ? 'held'
        : 'outside') as LoadVerdict,
    text: r.result,
    ...('factor' in r && r.factor !== undefined && { factor: r.factor }),
  });
  const strengths = [
    ['yield', 'vonMises', values.yieldMPa],
    ['brittle', 'principal', values.tensileMPa],
  ] as const;
  const uses = summary.levels.slice(-3).map((l) =>
    strengths.map(([mode, measure, strength]) => ({
      mode,
      value: strength > 0 ? (l[measure] ?? NaN) / strength : NaN,
    })),
  );
  // On each mesh the larger use counts, so the range covers a change of the strength that governs.
  const governing = uses.map(([a, b]) => (b!.value > a!.value ? b! : a!));
  const known = uses.length === 3 && uses.flat().every((u) => Number.isFinite(u.value));
  const perMesh = governing.map((u) => u.value);
  return {
    load: id,
    label,
    holds: summary.holds,
    modes: { yield: verdict(summary.yield), brittle: verdict(summary.brittle) },
    use: known
      ? {
          ...governing.at(-1)!,
          range: [Math.min(...perMesh), Math.max(...perMesh)],
        }
      : null,
  };
}

/** Every load on one shape, the hardest one, and what follows for the shape. */
export function shapeStanding<I extends string>(loads: readonly LoadStanding<I>[]) {
  const known = loads.flatMap(({ load, use }) => (use ? [{ load, ...use }] : []));
  known.sort((a, b) => b.value - a.value);
  // Without every load the hardest one cannot be named: the missing one might be it.
  const worst = known.length === loads.length ? known[0] : undefined;
  /** One load below the requirement settles it; otherwise every load has to be judged and pass. */
  const verdict = (mode: StrengthMode): LoadVerdict =>
    (['fail', 'held', 'outside'] as const).find((v) =>
      loads.some((l) => l.modes[mode].verdict === v),
    ) ?? 'pass';
  return {
    loads: [...loads],
    verdicts: { yield: verdict('yield'), brittle: verdict('brittle') },
    worst: worst?.load,
    /** Loads that may be as hard as that one within what the meshes left open. */
    close: worst
      ? known.slice(1).flatMap((l) => (l.range[1] >= worst.range[0] ? [l.load] : []))
      : [],
  };
}
export type ShapeStanding = ReturnType<typeof shapeStanding<LoadCaseId>>;

/** The one form the screen and the saved file read. */
export function compareLoadCases(
  doc: SimulationDocument,
  id: string,
  solved: StepSeriesAnswers,
  values: Allowables,
) {
  const loads = stepLoadCases.map((load) => ({
    ...load,
    comparison: compareStepSeries(doc, id, forLoadCase(solved, load), values),
  }));
  const shapes = (['reference', ...solved.variants.map((v) => v.variant)] as SeriesShape[]).map(
    (shape) => ({
      shape,
      label: shape === 'reference' ? '基準形状' : stepSeriesVariants[shape].label,
      ...shapeStanding(
        loads.map((l) =>
          standing(
            l,
            shape === 'reference'
              ? (l.comparison.reference as SeriesSummary)
              : l.comparison.variants.find((v) => v.variant === shape)!.independent,
            values,
          ),
        ),
      ),
    }),
  );
  return { schema: 'load-case-step-series@1' as const, shapes, loads };
}
export type LoadCaseComparison = ReturnType<typeof compareLoadCases>;
