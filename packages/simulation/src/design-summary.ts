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
  /** The proposer's prediction: not a result. */
  predicted?: number;
}
export interface VerdictSummary {
  generationId: string;
  /** The generation the differences are taken to; absent when it is the same one. */
  baseId?: string;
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
  const difference = (metric: MeasureName) => {
    // A difference is between two current evaluations under the same load conditions.
    const m = state.current ? compared?.measures.find((x) => x.metric === metric) : undefined;
    return m && m.a !== null && m.delta !== undefined ? { from: m.a, delta: m.delta } : {};
  };
  const predicted = (metric: MeasureName) => {
    const value = generation.proposal?.predicted[metric];
    return value === undefined ? {} : { predicted: value };
  };
  const checks = evaluation?.checks ?? [];
  const notEvaluable = state.current?.verdict === 'error';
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
      // An earlier evaluation's verdict is not this generation's verdict now; and where the
      // evaluation could not be made (no shape, no solution) no requirement was judged: that is
      // not a hold, which says the analysis ran and its result is not yet to be trusted.
      tone: earlier || notEvaluable ? 'none' : toneOf(check?.verdict),
      ...difference(c.metric),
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
    ...difference(metric),
    ...predicted(metric),
  });
  const proposer = generation.proposal?.proposer;
  return {
    generationId: bId,
    baseId: compared ? aId : undefined,
    state: state.kind,
    tone: state.current ? toneOf(state.current.verdict) : 'none',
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
