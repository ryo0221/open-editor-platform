import { compatibility } from './lineage';
import type {
  AggregateConditions,
  AttributeFilter,
  Evidence,
  Interview,
  MissingReason,
  Participant,
  Question,
  QuestionSet,
  ResearchContent,
  Response,
  Segment,
  Theme,
  Transcript,
} from './model';
import { isCrossRow, isCrossTarget } from './schema';

// Rule K5: every view, CSV and fixed reference uses these results. They are computed from one
// valid content, never stored, and hold null or a reason where there is no number.

const index = <T extends { id: string }>(items: readonly T[]) =>
  new Map(items.map((item) => [item.id, item]));
const group = <T>(items: readonly T[], key: (item: T) => string) => {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const list = groups.get(key(item));
    if (list) list.push(item);
    else groups.set(key(item), [item]);
  }
  return groups;
};

/** Participants matching every filter. An unset attribute matches no filter. */
export function population(
  content: ResearchContent,
  filters: readonly AttributeFilter[],
): Participant[] {
  return content.participants.filter((p) =>
    filters.every(
      (f) =>
        Object.hasOwn(p.attributes, f.attribute) && f.values.includes(p.attributes[f.attribute]!),
    ),
  );
}

export type AnswerState =
  | { state: 'valid'; value: string | number | string[] }
  | { state: 'excluded'; reason: string; exclusionId: string }
  | { state: 'missing'; reason: MissingReason }
  | { state: 'no-record' };
/** Classify many answers of one content. The lookup lives only as long as the caller keeps it. */
export function answerReader(content: ResearchContent) {
  const excluded = new Map(content.exclusions.map((e) => [`${e.responseId} ${e.questionId}`, e]));
  return (response: Response, questionId: string): AnswerState => {
    const exclusion = excluded.get(`${response.id} ${questionId}`);
    if (exclusion)
      return { state: 'excluded', reason: exclusion.reason, exclusionId: exclusion.id };
    const answer = response.answers.find((a) => a.questionId === questionId);
    if (!answer) return { state: 'no-record' };
    return answer.value === undefined
      ? { state: 'missing', reason: answer.missing }
      : { state: 'valid', value: answer.value };
  };
}
export const classifyAnswer = (
  content: ResearchContent,
  response: Response,
  questionId: string,
): AnswerState => answerReader(content)(response, questionId);

export interface Statistics {
  n: number;
  mean: number | null;
  median: number | null;
  min: number | null;
  max: number | null;
}
export function statistics(values: readonly number[]): Statistics {
  // Sorted first, so the order of responses never changes a rounded result.
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  if (!n) return { n, mean: null, median: null, min: null, max: null };
  let mean = 0;
  sorted.forEach((x, i) => (mean += (x - mean) / (i + 1)));
  const half = Math.floor(n / 2);
  const median = n % 2 ? sorted[half]! : sorted[half - 1]! / 2 + sorted[half]! / 2;
  return { n, mean, median, min: sorted[0]!, max: sorted[n - 1]! };
}

export interface AggregateCounts {
  /** Responses of the matching participants to the chosen versions. */
  target: number;
  valid: number;
  missing: Record<MissingReason, number>;
  noRecord: number;
  excluded: number;
  /** Matching participants without a response to the chosen versions; not part of `target`. */
  noResponse: number;
}
/** All answers that are missing for any reason, without exclusions. */
export const missingCount = (counts: Pick<AggregateCounts, 'missing' | 'noRecord'>) =>
  counts.missing.skipped +
  counts.missing['not-applicable'] +
  counts.missing.unknown +
  counts.noRecord;

export interface AggregateRow {
  /** The choice ID or the scale point. */
  key: string;
  label: string;
  count: number;
  /** Percent of the denominator, or null when the denominator is 0. */
  percent: number | null;
}
export interface CrossRow {
  /** `value` is an attribute value, choice ID or scale point; `none` is unset or missing. */
  kind: 'value' | 'none';
  key: string;
  label: string;
  target: number;
  denominator: number;
  cells: AggregateRow[];
  excluded: number;
  missing: number;
}
export interface TextAnswer {
  responseId: string;
  participantId: string;
  questionId: string;
  text: string;
}
export interface AggregateResult {
  status: 'ok';
  question: Question;
  conditions: AggregateConditions;
  counts: AggregateCounts;
  denominator: number;
  rows: AggregateRow[];
  statistics: Statistics | null;
  texts: TextAnswer[];
  cross: { question: Question | null; attribute: string | null; rows: CrossRow[] } | null;
}
export type Aggregate =
  | AggregateResult
  | { status: 'missing-question'; questionSetIds: string[] }
  | { status: 'cross-unsupported' }
  | { status: 'overlap'; participantIds: string[] };

/** The answers a question can have, in display order. Empty for text and number. */
export function answerCategories(question: Question): { key: string; label: string }[] {
  if (question.options) return question.options.map((o) => ({ key: o.id, label: o.label }));
  if (!question.scale) return [];
  const { min, max, minLabel, maxLabel } = question.scale;
  return Array.from({ length: max - min + 1 }, (_, i) => {
    const point = min + i;
    const end = point === min ? minLabel : point === max ? maxLabel : undefined;
    return { key: String(point), label: end ? `${point} ${end}` : String(point) };
  });
}
const percent = (count: number, denominator: number) =>
  denominator ? (count / denominator) * 100 : null;
const keysOf = (value: string | number | string[]) =>
  Array.isArray(value) ? value : [String(value)];

interface Tally {
  target: number;
  valid: number;
  missing: Record<MissingReason, number>;
  noRecord: number;
  excluded: number;
  counts: Map<string, number>;
}
const newTally = (): Tally => ({
  target: 0,
  valid: 0,
  missing: { skipped: 0, 'not-applicable': 0, unknown: 0 },
  noRecord: 0,
  excluded: 0,
  counts: new Map(),
});
function addAnswer(tally: Tally, answer: AnswerState, countKeys: boolean) {
  tally.target++;
  if (answer.state === 'excluded') tally.excluded++;
  else if (answer.state === 'missing') tally.missing[answer.reason]++;
  else if (answer.state === 'no-record') tally.noRecord++;
  else {
    tally.valid++;
    if (countKeys)
      for (const key of keysOf(answer.value))
        tally.counts.set(key, (tally.counts.get(key) ?? 0) + 1);
  }
}

export function aggregate(content: ResearchContent, conditions: AggregateConditions): Aggregate {
  const { lineageId, questionSetIds, filters, crossBy, base } = conditions;
  const target = compatibility(content, lineageId, questionSetIds);
  if (target.status !== 'ok') return target;
  const { question } = target;
  let axis: Question | null = null;
  if (crossBy) {
    if (!isCrossTarget(question) || crossBy.lineageId === lineageId)
      return { status: 'cross-unsupported' };
    if (crossBy.lineageId !== undefined) {
      const found = compatibility(content, crossBy.lineageId, questionSetIds);
      if (found.status !== 'ok') return found;
      if (!isCrossRow(found.question)) return { status: 'cross-unsupported' };
      axis = found.question;
    }
  }

  const participants = index(population(content, filters));
  const chosen = new Set(questionSetIds);
  const responses = content.responses.filter(
    (r) => chosen.has(r.questionSetId) && participants.has(r.participantId),
  );
  const answered = new Set<string>(),
    repeated = new Set<string>();
  for (const { participantId } of responses)
    (answered.has(participantId) ? repeated : answered).add(participantId);
  if (repeated.size) return { status: 'overlap', participantIds: [...repeated].sort() };

  // Question IDs may differ between versions, so each version finds its own.
  const questionIds = (lineage: string) =>
    new Map(
      content.questionSets
        .filter((set) => chosen.has(set.id))
        .map((set) => [set.id, set.questions.find((q) => q.lineageId === lineage)!.id]),
    );
  const ids = questionIds(lineageId);
  const axisIds = axis && questionIds(axis.lineageId);
  const read = answerReader(content);
  const categories = answerCategories(question);
  const total = newTally();
  const numbers: number[] = [];
  const texts: TextAnswer[] = [];
  const cross = new Map<string, Tally>();
  const none = newTally();
  for (const response of responses) {
    const questionId = ids.get(response.questionSetId)!;
    const answer = read(response, questionId);
    addAnswer(total, answer, categories.length > 0);
    if (answer.state === 'valid') {
      if (typeof answer.value === 'number') numbers.push(answer.value);
      else if (question.type === 'text')
        texts.push({
          responseId: response.id,
          participantId: response.participantId,
          questionId,
          text: answer.value as string,
        });
    }
    if (!crossBy) continue;
    let row: string | undefined;
    if (axisIds) {
      const other = read(response, axisIds.get(response.questionSetId)!);
      if (other.state === 'valid') row = String(other.value);
    } else {
      const { attributes } = participants.get(response.participantId)!;
      if (Object.hasOwn(attributes, crossBy.attribute!)) row = attributes[crossBy.attribute!];
    }
    let tally = none;
    if (row !== undefined) {
      tally = cross.get(row) ?? newTally();
      cross.set(row, tally);
    }
    addAnswer(tally, answer, true);
  }
  const rowsOf = (tally: Tally, denominator: number): AggregateRow[] =>
    categories.map(({ key, label }) => {
      const count = tally.counts.get(key) ?? 0;
      return { key, label, count, percent: percent(count, denominator) };
    });
  const denominatorOf = (tally: Tally) => (base === 'valid' ? tally.valid : tally.target);
  const crossRow = (
    kind: CrossRow['kind'],
    key: string,
    label: string,
    tally: Tally,
  ): CrossRow => ({
    kind,
    key,
    label,
    target: tally.target,
    denominator: denominatorOf(tally),
    cells: rowsOf(tally, denominatorOf(tally)),
    excluded: tally.excluded,
    missing: missingCount(tally),
  });
  const crossRows = (): CrossRow[] => {
    const order = axis
      ? answerCategories(axis)
      : [...cross.keys()]
          .sort((a, b) => a.localeCompare(b, 'ja') || (a < b ? -1 : 1))
          .map((key) => ({ key, label: key }));
    return [
      ...order.flatMap(({ key, label }) => {
        const tally = cross.get(key);
        return tally ? [crossRow('value', key, label, tally)] : [];
      }),
      ...(none.target ? [crossRow('none', '', axis ? '（欠損）' : '（属性なし）', none)] : []),
    ];
  };
  return {
    status: 'ok',
    question,
    conditions,
    counts: {
      target: total.target,
      valid: total.valid,
      missing: total.missing,
      noRecord: total.noRecord,
      excluded: total.excluded,
      noResponse: participants.size - answered.size,
    },
    denominator: denominatorOf(total),
    rows: rowsOf(total, denominatorOf(total)),
    statistics:
      question.type === 'scale' || question.type === 'number' ? statistics(numbers) : null,
    texts,
    cross: crossBy
      ? { question: axis, attribute: crossBy.attribute ?? null, rows: crossRows() }
      : null,
  };
}
/** Why there is no result, for screens, CSV, references and findings alike. */
export function aggregateReason(result: Exclude<Aggregate, { status: 'ok' }>): string {
  if (result.status === 'overlap')
    return `集計できません（参加者 ${result.participantIds.join('、')} が複数の版に回答）`;
  return result.status === 'missing-question'
    ? '選んだ版に質問がありません'
    : 'この組み合わせはクロス集計できません';
}
/** Percentages, means and medians have one decimal on every output. */
export const roundTenth = (value: number) => Math.round(value * 10) / 10;
/** For people: a dash where there is no number, so it never reads as zero. */
export const decimalText = (value: number | null) =>
  value === null ? '—' : roundTenth(value).toFixed(1);
export const percentText = (value: number | null) =>
  value === null ? '—' : `${decimalText(value)}%`;

export type ResolvedEvidence = {
  evidence: Evidence;
  participantId: string;
  /** The transcript has been replaced by a newer version. */
  superseded: boolean;
} & (
  | { kind: 'segment'; interview: Interview; transcript: Transcript; segment: Segment }
  | { kind: 'answer'; response: Response; questionSet: QuestionSet; question: Question }
);
/** The current transcript of each interview: the end of its chain of versions. */
export function currentTranscripts(content: ResearchContent): Map<string, Transcript> {
  const replaced = new Set(content.transcripts.map((t) => t.supersedesId));
  return new Map(
    content.transcripts.filter((t) => !replaced.has(t.id)).map((t) => [t.interviewId, t]),
  );
}
/** The versions of one interview's transcript, oldest first. */
export function transcriptVersions(content: ResearchContent, interviewId: string): Transcript[] {
  const own = content.transcripts.filter((t) => t.interviewId === interviewId);
  const chain: Transcript[] = [];
  for (
    let next = own.find((t) => t.supersedesId === undefined);
    next;
    next = own.find((t) => t.supersedesId === chain.at(-1)!.id)
  )
    chain.push(next);
  return chain;
}
/** Trace evidence to its participant and source. Unknown IDs give undefined. */
export function evidenceReader(content: ResearchContent) {
  const evidence = index(content.evidence),
    transcripts = index(content.transcripts),
    interviews = index(content.interviews),
    responses = index(content.responses),
    sets = index(content.questionSets);
  const replaced = new Set(content.transcripts.map((t) => t.supersedesId));
  return (id: string): ResolvedEvidence | undefined => {
    const item = evidence.get(id);
    if (!item) return undefined;
    const { source } = item;
    if (source.kind === 'segment') {
      const transcript = transcripts.get(source.transcriptId);
      const segment = transcript?.segments.find((s) => s.id === source.segmentId);
      const interview = transcript && interviews.get(transcript.interviewId);
      return segment && interview
        ? {
            kind: 'segment',
            evidence: item,
            participantId: interview.participantId,
            superseded: replaced.has(transcript.id),
            interview,
            transcript,
            segment,
          }
        : undefined;
    }
    const response = responses.get(source.responseId);
    const questionSet = response && sets.get(response.questionSetId);
    const question = questionSet?.questions.find((q) => q.id === source.questionId);
    return question && questionSet
      ? {
          kind: 'answer',
          evidence: item,
          participantId: response.participantId,
          superseded: false,
          response,
          questionSet,
          question,
        }
      : undefined;
  };
}
export const resolveEvidence = (content: ResearchContent, evidenceId: string) =>
  evidenceReader(content)(evidenceId);

export type ObservationState =
  | 'supports'
  | 'counters'
  | 'both'
  | 'not-mentioned'
  | 'not-observed'
  | 'not-asked'
  | 'undetermined-choice-only'
  | 'undetermined-no-question';
export interface Observation {
  state: ObservationState;
  evidenceIds: string[];
}
type Opportunity = 'observed' | 'asked' | 'choice-only';

/** Read the decision table of design §6 for any participant and theme of one content. */
export function observationReader(content: ResearchContent) {
  const read = answerReader(content),
    trace = evidenceReader(content),
    sets = index(content.questionSets),
    current = currentTranscripts(content),
    interviews = group(content.interviews, (i) => i.participantId),
    responses = group(content.responses, (r) => r.participantId);
  const placed = new Map<string, { evidenceId: string; stance: string }[]>();
  for (const placement of content.placements) {
    const participantId = trace(placement.evidenceId)?.participantId;
    if (participantId === undefined) continue;
    const key = `${participantId} ${placement.themeId}`;
    const list = placed.get(key);
    if (list) list.push(placement);
    else placed.set(key, [placement]);
  }
  const opportunities = new Map<string, Map<string, Set<Opportunity>>>();
  /** What each lineage could have shown about one participant. */
  const opportunitiesOf = (participantId: string) => {
    const known = opportunities.get(participantId);
    if (known) return known;
    const found = new Map<string, Set<Opportunity>>();
    const add = (lineageId: string, value: Opportunity) => {
      const values = found.get(lineageId) ?? new Set();
      found.set(lineageId, values.add(value));
    };
    for (const interview of interviews.get(participantId) ?? [])
      if (interview.questionSetId !== undefined)
        for (const q of sets.get(interview.questionSetId)!.questions)
          add(q.lineageId, current.has(interview.id) ? 'observed' : 'asked');
    for (const response of responses.get(participantId) ?? [])
      for (const q of sets.get(response.questionSetId)!.questions) {
        const answer = read(response, q.id);
        if (answer.state === 'missing' && answer.reason === 'not-applicable') continue;
        if (answer.state !== 'valid') add(q.lineageId, 'asked');
        else add(q.lineageId, q.type === 'text' ? 'observed' : 'choice-only');
      }
    opportunities.set(participantId, found);
    return found;
  };
  return (participantId: string, theme: Theme): Observation => {
    const evidence = placed.get(`${participantId} ${theme.id}`);
    if (evidence) {
      const supports = evidence.some((p) => p.stance === 'supports');
      const counters = evidence.some((p) => p.stance === 'counters');
      return {
        state: supports && counters ? 'both' : supports ? 'supports' : 'counters',
        evidenceIds: evidence.map((p) => p.evidenceId),
      };
    }
    const none = (state: ObservationState): Observation => ({ state, evidenceIds: [] });
    if (!theme.questionLineageIds.length) return none('undetermined-no-question');
    const found = opportunitiesOf(participantId);
    const has = (value: Opportunity) =>
      theme.questionLineageIds.some((lineage) => found.get(lineage)?.has(value));
    if (has('observed')) return none('not-mentioned');
    if (has('asked')) return none('not-observed');
    return none(has('choice-only') ? 'undetermined-choice-only' : 'not-asked');
  };
}
export const observation = (
  content: ResearchContent,
  participantId: string,
  theme: Theme,
): Observation => observationReader(content)(participantId, theme);

export interface MatrixCell extends Observation {
  /** This side of the theme has fewer participants than the other. */
  minority: boolean;
}
export interface MatrixColumn {
  theme: Theme;
  supports: number;
  counters: number;
  evidence: number;
  notMentioned: number;
  notObserved: number;
  notAsked: number;
  /** Only one participant has evidence. */
  single: boolean;
}
export interface ResearchMatrix {
  columns: MatrixColumn[];
  rows: { participant: Participant; cells: MatrixCell[] }[];
}
/** The matrix of the filtered participants, with counts of exactly the rows shown. */
export function researchMatrix(
  content: ResearchContent,
  filters: readonly AttributeFilter[],
): ResearchMatrix {
  const read = observationReader(content);
  const rows = population(content, filters).map((participant) => ({
    participant,
    cells: content.themes.map(
      (theme): MatrixCell => ({ ...read(participant.id, theme), minority: false }),
    ),
  }));
  const columns = content.themes.map((theme, i): MatrixColumn => {
    const cells = rows.map((row) => row.cells[i]!);
    const count = (...states: ObservationState[]) =>
      cells.filter((cell) => states.includes(cell.state)).length;
    const supports = count('supports', 'both'),
      counters = count('counters', 'both');
    if (supports && counters && supports !== counters) {
      const fewer = supports < counters ? 'supports' : 'counters';
      for (const cell of cells) if (cell.state === fewer) cell.minority = true;
    }
    return {
      theme,
      supports,
      counters,
      evidence: cells.reduce((sum, cell) => sum + cell.evidenceIds.length, 0),
      notMentioned: count('not-mentioned'),
      notObserved: count('not-observed'),
      notAsked: count('not-asked'),
      single: count('supports', 'counters', 'both') === 1,
    };
  });
  return { columns, rows };
}

/** Skipped or absent answers to required questions, without exclusions. */
export function requiredMissing(
  content: ResearchContent,
  conditions: Pick<AggregateConditions, 'questionSetIds' | 'filters'>,
  lineageId?: string,
): number {
  const chosen = new Set(conditions.questionSetIds);
  const participants = new Set(population(content, conditions.filters).map((p) => p.id));
  const sets = index(content.questionSets);
  const read = answerReader(content);
  let count = 0;
  for (const response of content.responses) {
    if (!chosen.has(response.questionSetId) || !participants.has(response.participantId)) continue;
    for (const q of sets.get(response.questionSetId)!.questions) {
      if (!q.required || (lineageId !== undefined && q.lineageId !== lineageId)) continue;
      const { state } = read(response, q.id);
      if (state === 'missing' || state === 'no-record') count++;
    }
  }
  return count;
}

/** Highest impact first, then least effort, then the stored order. Unrated actions come last. */
export function prioritizedActions(content: ResearchContent) {
  const rated = content.actions.filter((a) => a.impact !== undefined && a.effort !== undefined);
  return {
    rated: rated.sort((a, b) => b.impact! - a.impact! || a.effort! - b.effort!),
    unrated: content.actions.filter((a) => a.impact === undefined || a.effort === undefined),
  };
}
