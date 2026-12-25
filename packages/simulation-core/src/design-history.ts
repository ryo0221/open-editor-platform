/**
 * Read-only views over a design record for comparing generations and replaying their history
 * (docs/autonomous-design/comparison-history-design.md). Nothing here changes the record or a CAD
 * document, and nothing judges: states and verdicts come from the shared record functions.
 */
import { applyCadOperation, cadContentHash, type CadDocument } from '@editor-platform/cad-core';
import {
  adoptableGeneration,
  adoptionBasis,
  evaluationHistory,
  type DesignEvaluationHistory,
  type ResolvedDesignInputs,
} from './design-adoption';
import {
  designLimits,
  measureUnits,
  type DesignEvaluation,
  type DesignGeneration,
  type DesignRecord,
  type DesignVerdict,
  type MeasureName,
  type MeasureUnit,
} from './design-record';

/**
 * The most generations one chart draws (the dimension study's point limit). A record and a
 * branch may hold more: the list and the selectors keep every one, and only the charts are
 * limited to a window (`historyWindow`).
 */
export const designHistoryLimit = 64;

export type GenerationStateKind =
  /** A current evaluation; `attempt` when a later re-evaluation did not end. */
  | 'evaluated'
  /** Never finished an evaluation: the first attempt was cancelled, over budget or lost. */
  | 'no-verdict'
  /** Finished only under other conditions. */
  | 'stale'
  | 'not-evaluated';
export interface GenerationState {
  kind: GenerationStateKind;
  current: DesignEvaluation | undefined;
  /** Stale finished evaluations, shown with what they were judged against at the time. */
  completed: DesignEvaluation[];
  /** The status of the last row when it is an attempt that did not end. */
  attempt: DesignEvaluation['status'] | undefined;
  outOfRange: boolean;
}
/**
 * The one reading of a generation's evaluations for the table, the charts and the details. It
 * only restates `evaluationHistory`: a first cancelled attempt has no finished evaluation at all
 * (no verdict), a cancelled attempt after a condition change has stale ones (stale).
 */
export function generationState(history: DesignEvaluationHistory): GenerationState {
  const { current, completed, lastAttempt, outOfRange } = history;
  const kind: GenerationStateKind = current
    ? 'evaluated'
    : completed.length
      ? 'stale'
      : lastAttempt
        ? 'no-verdict'
        : 'not-evaluated';
  return { kind, current, completed: [...completed], attempt: lastAttempt?.status, outOfRange };
}

/**
 * The generations from the root to `leafId`, root first, however many they are. Only a broken
 * chain throws (`design-history-parent`: a missing parent or a loop); a long branch is not an
 * error, and what is drawn of it is `historyWindow`'s to say.
 */
export function historyPath(record: DesignRecord, leafId: string): DesignGeneration[] {
  const byId = new Map(record.generations.map((g) => [g.id, g]));
  const path: DesignGeneration[] = [];
  const seen = new Set<string>();
  for (let id: string | null = leafId; id !== null; ) {
    const g = byId.get(id);
    if (!g || seen.has(id)) throw Error('design-history-parent');
    seen.add(id);
    path.unshift(g);
    id = g.parent;
  }
  return path;
}
export interface HistoryWindow {
  /** The generations drawn, in path order: the whole path when it fits. */
  shown: DesignGeneration[];
  /** Position on the path of the first one drawn. */
  from: number;
  /** The length of the whole path. */
  total: number;
  /** The path is longer than the limit, so part of it is not drawn. */
  limited: boolean;
}
/**
 * The part of a path the charts draw: at most `limit` neighbouring generations, moved so that
 * `focusId` (the generation looked at) is inside and as late in the window as the path allows.
 * Without a focus on the path, the window ends at the leaf.
 */
export function historyWindow(
  path: readonly DesignGeneration[],
  focusId?: string,
  limit = designHistoryLimit,
): HistoryWindow {
  const total = path.length;
  if (!Number.isInteger(limit) || limit < 1) throw Error('design-history-limit');
  if (total <= limit) return { shown: [...path], from: 0, total, limited: false };
  const at = focusId === undefined ? -1 : path.findIndex((g) => g.id === focusId);
  const end = at < 0 ? total : Math.max(at + 1, limit);
  const from = end - limit;
  return { shown: path.slice(from, end), from, total, limited: true };
}
/** The ends of the record's branches, in record order: each is replayed from the root. */
export function historyLeaves(record: DesignRecord): string[] {
  const parents = new Set(record.generations.map((g) => g.parent));
  return record.generations.filter((g) => !parents.has(g.id)).map((g) => g.id);
}

/** One generation as the whole record holds it, whatever branch it is on. */
export interface HistoryEntry {
  generation: DesignGeneration;
  state: GenerationState;
  /** A branch end whose path holds this generation: where the comparison can show it. */
  leaf: string;
  /** The decisions made on this generation, oldest first. They stay when it is evaluated again. */
  decisions: DesignRecord['decisions'];
  /** Why there is no usable result: of the current evaluation, or of the shape that was not made. */
  reasons: string[];
}
/**
 * Every generation of the record, in the order it was made (#376): the ones that could not be
 * evaluated, are held or were rejected stay beside the ones that passed. A generation on several
 * branches is shown on the preferred one when it is there, else on the first that holds it.
 */
export function historyEntries(
  record: DesignRecord,
  resolved: ResolvedDesignInputs,
  preferredLeaf?: string,
): HistoryEntry[] {
  const leaves = historyLeaves(record);
  const order = preferredLeaf && leaves.includes(preferredLeaf) ? [preferredLeaf] : [];
  const paths = [...order, ...leaves.filter((l) => !order.includes(l))].map((leaf) => ({
    leaf,
    ids: new Set(historyPath(record, leaf).map((g) => g.id)),
  }));
  return record.generations.map((generation) => {
    const state = generationState(evaluationHistory(record, resolved, generation.id));
    return {
      generation,
      state,
      leaf: paths.find((p) => p.ids.has(generation.id))!.leaf,
      decisions: record.decisions.filter((d) => d.generationId === generation.id),
      reasons: [...(state.current?.reasons ?? []), ...generation.geometry.reasons].filter(
        (r, i, all) => all.indexOf(r) === i,
      ),
    };
  });
}

export type MissingReason =
  /** The evaluation has no value for this measure (held, failed, shape not made). */
  | 'no-value'
  | 'no-verdict'
  | 'stale'
  | 'not-evaluated'
  /** Current, but solved under other loads, fixtures or material than this line. */
  | 'other-conditions';
export interface SeriesPoint {
  generationId: string;
  /** Position on the path, from 0 at the root. */
  index: number;
  /** Absent when missing: a missing value is never a number, and never 0. */
  value?: number;
  missing?: MissingReason;
  verdict: DesignVerdict;
  evaluationId?: string;
  outOfRange: boolean;
}
export interface MetricSeries {
  metric: MeasureName;
  unit: MeasureUnit;
  /** Loads, fixtures and material of the plotted evaluations; `null` when none is current. */
  conditionsHash: string | null;
  points: SeriesPoint[];
  /** Generations current under other conditions: listed, never drawn on this line. */
  otherConditions: string[];
}
/**
 * One measure along a path, from current evaluations only. Evaluations under other load
 * conditions than `like` (by default the last current one on the path) are left off the line.
 */
export function metricSeries(
  record: DesignRecord,
  resolved: ResolvedDesignInputs,
  metric: MeasureName,
  path: readonly DesignGeneration[],
  like?: string,
): MetricSeries {
  const unit = measureUnits[metric];
  const states = path.map((g) => generationState(evaluationHistory(record, resolved, g.id)));
  const reference =
    states.find((s, i) => path[i].id === like)?.current ??
    [...states].reverse().find((s) => s.current)?.current;
  const conditionsHash = reference?.conditionsHash ?? null;
  const otherConditions: string[] = [];
  const points = path.map((g, index): SeriesPoint => {
    const state = states[index];
    const point = { generationId: g.id, index, outOfRange: state.outOfRange };
    const e = state.current;
    if (!e) {
      const missing = state.kind === 'evaluated' ? 'no-value' : state.kind;
      return { ...point, missing, verdict: null };
    }
    if (e.conditionsHash !== conditionsHash) {
      otherConditions.push(g.id);
      return { ...point, missing: 'other-conditions', verdict: null };
    }
    const measure = e.measures[metric];
    if (measure.unit !== unit) throw Error('design-history-unit');
    const known = measure.value !== null && Number.isFinite(measure.value);
    return {
      ...point,
      ...(known ? { value: measure.value! } : { missing: 'no-value' as const }),
      verdict: e.verdict,
      evaluationId: e.id,
    };
  });
  return { metric, unit, conditionsHash, points, otherConditions };
}
/** Runs of neighbouring points with values: a line joins a run and stops at a missing value. */
export function seriesSegments(points: readonly SeriesPoint[]): SeriesPoint[][] {
  const runs: SeriesPoint[][] = [];
  let run: SeriesPoint[] = [];
  for (const p of points) {
    if (p.value === undefined) {
      if (run.length) runs.push(run);
      run = [];
    } else run.push(p);
  }
  if (run.length) runs.push(run);
  return runs;
}
/**
 * The requirement on a measure, as the line of its chart; mass is the objective and has none.
 * With several constraints on one measure every one of them is judged (`designLimits`), so the
 * line is the tightest: a value on the passing side of it passes them all.
 */
export function requirementLine(record: DesignRecord, metric: MeasureName) {
  const limits = designLimits(record).filter((l) => l.metric === metric);
  if (!limits.length) return undefined;
  const { bound } = limits[0];
  // The record reads one direction per measure; a mixed pair would need two lines, not one.
  if (limits.some((l) => l.bound !== bound)) throw Error('design-history-bounds');
  const tightest = limits.reduce((a, b) =>
    (bound === 'max' ? b.limit < a.limit : b.limit > a.limit) ? b : a,
  );
  const unit = measureUnits[metric];
  return {
    bound,
    value: tightest.limit,
    unit,
    constraintId: tightest.constraintId,
    /** How many constraints the line stands for. */
    constraints: limits.length,
  };
}

export interface GenerationComparison {
  /** False when the two current evaluations were solved under different load conditions. */
  comparable: boolean;
  dimensions: {
    parameterId: string;
    name: string;
    unit: 'mm';
    a: number | undefined;
    b: number | undefined;
    /** b − a, when both are known. */
    delta: number | undefined;
  }[];
  /** Empty when not comparable: a difference across load cases would mean nothing. */
  measures: {
    metric: MeasureName;
    unit: MeasureUnit;
    a: number | null;
    b: number | null;
    delta: number | undefined;
  }[];
}
export function compareGenerations(
  record: DesignRecord,
  resolved: ResolvedDesignInputs,
  aId: string,
  bId: string,
): GenerationComparison {
  const a = record.generations.find((g) => g.id === aId);
  const b = record.generations.find((g) => g.id === bId);
  if (!a || !b) throw Error('design-history-generation');
  const ea = evaluationHistory(record, resolved, aId).current;
  const eb = evaluationHistory(record, resolved, bId).current;
  const dimensions = record.variables.map(({ parameterId, name, unit }, i) => {
    const [x, y] = [a.values[i], b.values[i]];
    const delta = x !== undefined && y !== undefined ? y - x : undefined;
    return { parameterId, name, unit, a: x, b: y, delta };
  });
  const comparable = !ea || !eb || ea.conditionsHash === eb.conditionsHash;
  const measures = comparable
    ? (Object.keys(measureUnits) as MeasureName[]).map((metric) => {
        const unit = measureUnits[metric];
        const value = (e: DesignEvaluation | undefined) => {
          if (!e) return null;
          if (e.measures[metric].unit !== unit) throw Error('design-history-unit');
          return e.measures[metric].value;
        };
        const [x, y] = [value(ea), value(eb)];
        return { metric, unit, a: x, b: y, delta: x !== null && y !== null ? y - x : undefined };
      })
    : [];
  return { comparable, dimensions, measures };
}

export type GenerationCad =
  | { ok: true; cad: CadDocument; contentHash: string }
  | { ok: false; reason: 'unknown-generation' | 'shape-not-made' | 'base' | 'not-reproduced' };
/**
 * The CAD content of a generation, made again for looking at it: the base version with the
 * generation's dimensions, accepted only when its content hash is the one the generation was
 * recorded with. History is shown as it was, so today's ranges and load conditions are not asked:
 * a generation outside a since-narrowed range is still drawn. Whether it may be evaluated or
 * adopted is `designCandidate` and `adoptableGeneration`, never this.
 */
export function generationCad(
  record: DesignRecord,
  base: CadDocument,
  generationId: string,
): GenerationCad {
  const g = record.generations.find((x) => x.id === generationId);
  if (!g) return { ok: false, reason: 'unknown-generation' };
  if (!g.cadContentHash) return { ok: false, reason: 'shape-not-made' };
  if (cadContentHash(base) !== record.base.cad.contentHash) return { ok: false, reason: 'base' };
  if (g.values.length !== record.variables.length) return { ok: false, reason: 'not-reproduced' };
  try {
    const cad = applyCadOperation(base, {
      type: 'setDimensions',
      dimensions: record.variables.map((v, i) => ({
        parameterId: v.parameterId,
        value: g.values[i],
      })),
    });
    const contentHash = cadContentHash(cad);
    return contentHash === g.cadContentHash
      ? { ok: true, cad, contentHash }
      : { ok: false, reason: 'not-reproduced' };
  } catch {
    return { ok: false, reason: 'not-reproduced' };
  }
}

export type AdoptionCheck =
  | {
      ok: true;
      evaluationId: string;
      basis: NonNullable<ReturnType<typeof adoptionBasis>>;
    }
  | { ok: false; reason: string };
/**
 * Whether a generation can be adopted into this CAD draft, for the list and the confirmation.
 * The shared predicate and the shared basis decide; a draft with an unrelated edit has no basis,
 * so the entry is disabled before a confirmation is ever opened.
 */
export function adoptionCheck(
  record: DesignRecord,
  resolved: ResolvedDesignInputs,
  cad: CadDocument,
  generationId: string,
): AdoptionCheck {
  const adoptable = adoptableGeneration(record, resolved, generationId);
  if (!adoptable.ok) return { ok: false, reason: adoptable.reason };
  const basis = adoptionBasis(record, resolved, cad);
  if (!basis) return { ok: false, reason: 'stale' };
  return { ok: true, evaluationId: adoptable.evaluation.id, basis };
}

export interface PlaybackState {
  /** Generation ids, root first. */
  path: readonly string[];
  index: number;
  playing: boolean;
}
export type PlaybackEvent =
  | { type: 'play' }
  | { type: 'stop' }
  | { type: 'next' }
  | { type: 'previous' }
  | { type: 'tick' }
  | { type: 'go'; generationId: string };
export const playbackStart = (path: readonly string[], generationId?: string): PlaybackState => ({
  path: [...path],
  index: Math.max(0, generationId === undefined ? 0 : path.indexOf(generationId)),
  playing: false,
});
/** Replay is view state only: a new state, the same path, and nothing else touched. */
export function playback(state: PlaybackState, event: PlaybackEvent): PlaybackState {
  const last = state.path.length - 1;
  const at = (index: number, playing: boolean): PlaybackState => ({
    path: state.path,
    index: Math.min(Math.max(index, 0), Math.max(last, 0)),
    playing,
  });
  switch (event.type) {
    case 'play':
      // From the end, playing starts over at the root.
      return last <= 0 ? at(0, false) : at(state.index >= last ? 0 : state.index, true);
    case 'stop':
      return at(state.index, false);
    case 'next':
      return at(state.index + 1, false);
    case 'previous':
      return at(state.index - 1, false);
    case 'tick':
      return state.playing ? at(state.index + 1, state.index + 1 < last) : state;
    case 'go': {
      const index = state.path.indexOf(event.generationId);
      return index < 0 ? state : at(index, false);
    }
  }
}

/**
 * A measure as shown: mass in g, the rest in the record's unit. The one place a value becomes
 * text, so the table, the charts and the confirmation agree with the record.
 */
export function displayMeasure(metric: MeasureName, value: number | null | undefined) {
  const unit =
    metric === 'mass' ? 'g' : metric === 'yield-safety-factor' ? '' : measureUnits[metric];
  if (value === null || value === undefined || !Number.isFinite(value))
    return { text: '—', unit, shown: undefined };
  const shown = metric === 'mass' ? value * 1000 : value;
  const digits = metric === 'max-displacement' ? 3 : metric === 'mass' ? 1 : 2;
  return { text: shown.toFixed(digits), unit, shown };
}
