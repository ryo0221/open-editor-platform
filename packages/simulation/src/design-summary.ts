/**
 * #432: what the system judged of one generation, a line per requirement, read from the record
 * alone. Three sources are kept apart: the measured value of the current evaluation (the
 * analysis), its verdict (the system's judgement), and what the proposer predicted before the
 * analysis (never shown as a result). A value of an evaluation that is no longer current is
 * given as an earlier one, not as the generation's result.
 */
import {
  compareGenerations,
  displayMeasure,
  evaluationHistory,
  generationState,
  type DesignEvaluation,
  type DesignRecord,
  type GenerationStateKind,
  type MeasureName,
  type ResolvedDesignInputs,
} from '@editor-platform/simulation-core';

/** How a verdict is coloured: held is told apart from not judged. */
export type SummaryTone = 'pass' | 'fail' | 'hold' | 'none';
/**
 * What a difference to the compared generation means, read from the two verdicts the record
 * holds and the side of the limit that passes; never from the sign of the difference alone.
 * A requirement: reached, lost, nearer to or farther from its limit, more or less margin.
 * The objective (mass, to be made small): `cost` is what meeting the requirements took, `gain`
 * a saving that came with meeting them, `lighter` and `heavier` are between two passing
 * generations, and the `unmet-` kinds are of a generation that does not pass.
 */
export type ChangeKind =
  | 'reached'
  | 'lost'
  | 'nearer'
  | 'farther'
  | 'more-margin'
  | 'less-margin'
  | 'same'
  | 'cost'
  | 'gain'
  | 'lighter'
  | 'heavier'
  | 'unmet-lighter'
  | 'unmet-heavier';
/** Whether a change is one to be glad of, one that was paid for something, or one to mind. */
export const changeTone: Record<ChangeKind, 'good' | 'trade' | 'bad' | 'even'> = {
  reached: 'good',
  lost: 'bad',
  nearer: 'good',
  farther: 'bad',
  'more-margin': 'good',
  'less-margin': 'trade',
  same: 'even',
  cost: 'trade',
  gain: 'good',
  lighter: 'good',
  heavier: 'trade',
  'unmet-lighter': 'trade',
  'unmet-heavier': 'bad',
};
export interface SummaryRow {
  key: string;
  metric: MeasureName;
  kind: 'constraint' | 'objective';
  /** The limit of a constraint, as the evaluation was judged against it. */
  bound?: 'max' | 'min';
  limit?: number;
  /** The measured value of the evaluation shown; null when it has none. */
  value: number | null;
  tone: SummaryTone;
  /** The compared generation's value and the difference to it, when both are known. */
  from?: number;
  delta?: number;
  /** What that difference means; absent where one of the two has no verdict to read. */
  change?: ChangeKind;
  /** The proposer's prediction: not a result. */
  predicted?: number;
}
export interface VerdictSummary {
  generationId: string;
  /** The generation the differences are taken to; absent when it is the same one. */
  baseId?: string;
  /** The verdict of that generation's current evaluation, as a tone. */
  baseTone?: SummaryTone;
  /** The dimensions that differ between the two, with their values. */
  changes: { parameterId: string; name: string; unit: string; from: number; to: number }[];
  state: GenerationStateKind;
  tone: SummaryTone;
  verdict: DesignEvaluation['verdict'];
  /**
   * The evaluation the values are from: the current one, or (state `stale`) the last finished
   * one, which was judged under other conditions and stands for nothing now.
   */
  evaluation?: DesignEvaluation;
  earlier: boolean;
  /** Why it is held or could not be evaluated, as the record's codes. */
  reasons: string[];
  proposer?: 'ai' | 'recorded' | 'rule';
  rows: SummaryRow[];
}

const tones: Record<string, SummaryTone> = { pass: 'pass', fail: 'fail', hold: 'hold' };
const toneOf = (verdict: string | null | undefined): SummaryTone => tones[verdict ?? ''] ?? 'none';

export function verdictSummary(
  record: DesignRecord,
  resolved: ResolvedDesignInputs,
  aId: string,
  bId: string,
): VerdictSummary {
  const generation = record.generations.find((g) => g.id === bId);
  if (!generation) throw Error('design-history-generation');
  const state = generationState(evaluationHistory(record, resolved, bId));
  const earlier = !state.current && state.completed.length > 0;
  const evaluation = state.current ?? state.completed.at(-1);
  const compared = aId === bId ? undefined : compareGenerations(record, resolved, aId, bId);
  const base = compared ? evaluationHistory(record, resolved, aId).current : undefined;
  const tone = state.current ? toneOf(state.current.verdict) : 'none';
  const baseTone = base ? toneOf(base.verdict) : 'none';
  const difference = (metric: MeasureName, change: (delta: number) => ChangeKind | undefined) => {
    // A difference is between two current evaluations under the same load conditions.
    const m = state.current ? compared?.measures.find((x) => x.metric === metric) : undefined;
    if (!m || m.a === null || m.delta === undefined) return {};
    const kind = change(m.delta);
    return { from: m.a, delta: m.delta, ...(kind ? { change: kind } : {}) };
  };
  /** A requirement's change, from its verdict in each of the two evaluations. */
  const requirementChange =
    (constraintId: string, bound: 'max' | 'min', now: SummaryTone) => (delta: number) => {
      const was = toneOf(base?.checks.find((k) => k.constraintId === constraintId)?.verdict);
      if (delta === 0) return 'same' as const;
      const toward = bound === 'max' ? delta < 0 : delta > 0;
      if (was === 'fail' && now === 'pass') return 'reached' as const;
      if (was === 'pass' && now === 'fail') return 'lost' as const;
      if (was === 'fail' && now === 'fail')
        return toward ? ('nearer' as const) : ('farther' as const);
      if (was === 'pass' && now === 'pass')
        return toward ? ('more-margin' as const) : ('less-margin' as const);
      // One of the two is held or not judged: the numbers are given, their worth is not.
      return undefined;
    };
  /** The objective's change: what a lighter or heavier shape means depends on both verdicts. */
  const objectiveChange = (delta: number) => {
    if (delta === 0) return 'same' as const;
    const less = delta < 0;
    if (tone === 'pass' && baseTone === 'pass')
      return less ? ('lighter' as const) : ('heavier' as const);
    if (tone === 'pass' && baseTone === 'fail') return less ? ('gain' as const) : ('cost' as const);
    if (tone === 'fail') return less ? ('unmet-lighter' as const) : ('unmet-heavier' as const);
    return undefined;
  };
  const predicted = (metric: MeasureName) => {
    const value = generation.proposal?.predicted[metric];
    return value === undefined ? {} : { predicted: value };
  };
  const checks = evaluation?.checks ?? [];
  const notEvaluable = state.current?.verdict === 'error';
  // An earlier evaluation's verdict is not this generation's verdict now; and where the
  // evaluation could not be made (no shape, no solution) no requirement was judged: that is
  // not a hold, which says the analysis ran and its result is not yet to be trusted.
  const rowTone = (verdict: string | null | undefined): SummaryTone =>
    earlier || notEvaluable ? 'none' : toneOf(verdict);
  const rows: SummaryRow[] = record.requirement.constraints.map((c) => {
    const check = checks.find((k) => k.constraintId === c.id);
    return {
      key: c.id,
      metric: c.metric,
      kind: 'constraint',
      // The limit it was judged against is the evaluation's own; without one, the requirement's.
      bound: check?.bound ?? c.bound,
      limit: check?.limit ?? c.value,
      value: check?.measured ?? evaluation?.measures[c.metric].value ?? null,
      tone: rowTone(check?.verdict),
      ...difference(
        c.metric,
        requirementChange(c.id, check?.bound ?? c.bound, rowTone(check?.verdict)),
      ),
      ...predicted(c.metric),
    };
  });
  const { metric } = record.requirement.objective;
  rows.push({
    key: 'objective',
    metric,
    kind: 'objective',
    value: evaluation?.measures[metric].value ?? null,
    tone: 'none',
    ...difference(metric, objectiveChange),
    ...predicted(metric),
  });
  const proposer = generation.proposal?.proposer;
  return {
    generationId: bId,
    baseId: compared ? aId : undefined,
    baseTone: compared ? baseTone : undefined,
    changes: (compared?.dimensions ?? []).flatMap((d) =>
      d.a === undefined || d.b === undefined || d.a === d.b
        ? []
        : [{ parameterId: d.parameterId, name: d.name, unit: d.unit, from: d.a, to: d.b }],
    ),
    state: state.kind,
    tone,
    verdict: state.current?.verdict ?? null,
    evaluation,
    earlier,
    reasons: [...new Set([...(state.current?.reasons ?? []), ...generation.geometry.reasons])],
    proposer:
      generation.origin === 'ai-proposal'
        ? proposer?.startsWith('recorded:')
          ? 'recorded'
          : 'ai'
        : generation.origin === 'rule-proposal'
          ? 'rule'
          : undefined,
    rows,
  };
}

/** A value with its unit, never broken between the two. */
export function measureText(metric: MeasureName, value: number | null | undefined) {
  const { text, unit } = displayMeasure(metric, value);
  return unit && text !== '—' ? `${text}\u00a0${unit}` : text;
}
/** A difference with its sign and unit. */
export function deltaText(metric: MeasureName, delta: number | undefined) {
  if (delta === undefined) return '—';
  const sign = delta > 0 ? '+' : delta < 0 ? '−' : '±';
  return `${sign}${measureText(metric, Math.abs(delta))}`;
}

/** A verdict as it is named on a generation: a verdict, or why there is none. */
export type ShownVerdict =
  | 'pass'
  | 'fail'
  | 'hold'
  | 'error'
  | 'not-evaluated'
  | 'no-verdict'
  | 'earlier';
export const shownVerdict = (s: Pick<VerdictSummary, 'state' | 'verdict'>): ShownVerdict =>
  s.state === 'evaluated'
    ? (s.verdict ?? 'error')
    : s.state === 'stale'
      ? 'earlier'
      : s.state === 'not-evaluated'
        ? 'not-evaluated'
        : 'no-verdict';
