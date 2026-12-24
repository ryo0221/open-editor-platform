import { ResearchError, collectionLabels, researchCollections } from './model';
import type { ResearchCollection, ResearchContent } from './model';

// Rule K1, first half: the exact fields, types and size limits of schema 1.

export const researchLimits = {
  segmentText: 20_000,
  text: 4_000,
  number: 1e12,
  nativeBytes: 16 * 1024 * 1024,
  questions: 200,
  answers: 200_000,
  segments: 5_000,
  allSegments: 100_000,
  collections: {
    questionSets: 100,
    participants: 5_000,
    responses: 20_000,
    exclusions: 200_000,
    interviews: 2_000,
    transcripts: 4_000,
    evidence: 20_000,
    codes: 500,
    themes: 500,
    placements: 50_000,
    findings: 2_000,
    journeys: 200,
    personas: 200,
    actions: 2_000,
    namedViews: 2_000,
  } satisfies Record<ResearchCollection, number>,
} as const;

/** A shape refusal without the element, which the caller adds. */
class ShapeError extends Error {}
const fail = (reason: string): never => {
  throw new ShapeError(reason);
};
type Check = (value: unknown, field: string) => void;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const freeId = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const anyId = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const attributeKey = /^[a-z][a-z0-9_]{0,31}$/;
const reservedAttributes = new Set(['participant_id', 'pseudonym']);

const string =
  (max: number = researchLimits.text): Check =>
  (value, field) => {
    if (typeof value !== 'string') fail(`${field} は文字列にしてください`);
    else if (value.length > max)
      fail(`${field} は${max.toLocaleString('en')}文字以下にしてください`);
  };
const filled =
  (max: number = researchLimits.text): Check =>
  (value, field) => {
    string(max)(value, field);
    if (!(value as string).trim()) fail(`${field} が空です`);
  };
const matching =
  (pattern: RegExp, reason: string): Check =>
  (value, field) => {
    if (typeof value !== 'string' || !pattern.test(value)) fail(`${field} ${reason}`);
  };
const id = matching(anyId, 'はIDの形式ではありません');
const ownFreeId: Check = (value, field) => {
  if (typeof value === 'string' && value.includes('.')) fail('IDが内容と一致しません');
  matching(freeId, 'はIDの形式ではありません')(value, field);
};
const attribute: Check = (value, field) => {
  matching(attributeKey, 'は属性キーの形式ではありません')(value, field);
  if (reservedAttributes.has(value as string)) fail(`${field} に ${String(value)} は使えません`);
};
const hash = matching(/^[A-Za-z0-9_-]{43}$/, 'は確認の記録の形式ではありません');
const number: Check = (value, field) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(`${field} は数値にしてください`);
  else if (Math.abs(value) > researchLimits.number) fail(`${field} の絶対値は10^12以下です`);
};
const integer =
  (min: number, max: number): Check =>
  (value, field) => {
    if (!Number.isSafeInteger(value) || (value as number) < min || (value as number) > max)
      fail(`${field} は${min}以上${max}以下の整数にしてください`);
  };
const boolean: Check = (value, field) => {
  if (typeof value !== 'boolean') fail(`${field} は true か false にしてください`);
};
const oneOf =
  (...values: readonly (string | number)[]): Check =>
  (value, field) => {
    if (!values.includes(value as string)) fail(`${field} の値が正しくありません`);
  };
const list =
  (check: Check, max = Infinity, min = 0): Check =>
  (value, field) => {
    if (!Array.isArray(value)) return fail(`${field} は配列にしてください`);
    if (value.length > max) fail(`${field} は${max.toLocaleString('en')}件以下にしてください`);
    if (value.length < min) fail(`${field} は${min}件以上必要です`);
    for (let i = 0; i < value.length; i++) check(value[i], field);
  };
const uniqueList =
  (check: Check, min = 0): Check =>
  (value, field) => {
    list(check, Infinity, min)(value, field);
    const values = value as unknown[];
    if (new Set(values).size !== values.length) fail(`${field} が重複しています`);
  };
/** Objects that each have an `id`, unique within the list. */
const idList =
  (check: Check, max = Infinity, min = 0): Check =>
  (value, field) => {
    list(check, max, min)(value, field);
    const ids = (value as { id: string }[]).map((item) => item.id);
    if (new Set(ids).size !== ids.length) fail(`${field} のIDが重複しています`);
  };
const object = (required: Record<string, Check>, optional: Record<string, Check> = {}): Check => {
  const requiredEntries = Object.entries(required);
  const known = new Map([...requiredEntries, ...Object.entries(optional)]);
  return (value, field) => {
    if (!isRecord(value)) return fail(`${field} の形が正しくありません`);
    for (const [key] of requiredEntries) if (value[key] === undefined) fail(`${key} がありません`);
    for (const key of Object.keys(value)) {
      const check = known.get(key);
      if (!check) fail(`未知の項目 ${key} があります`);
      else if (value[key] !== undefined) check(value[key], key);
    }
  };
};

const option = object({ id: ownFreeId, label: string() });
const questionShape = object(
  {
    id: ownFreeId,
    lineageId: ownFreeId,
    text: string(),
    required: boolean,
    hypothesisIds: uniqueList(id),
    type: oneOf('text', 'single', 'multi', 'scale', 'number'),
  },
  {
    sameMeaning: hash,
    options: idList(option, 50, 2),
    scale: object(
      {
        min: integer(-researchLimits.number, researchLimits.number),
        max: integer(-researchLimits.number, researchLimits.number),
      },
      { minLabel: string(), maxLabel: string() },
    ),
    range: object({}, { min: number, max: number, unit: string() }),
  },
);
const question: Check = (value, field) => {
  questionShape(value, field);
  const q = value as ResearchContent['questionSets'][number]['questions'][number];
  const choice = q.type === 'single' || q.type === 'multi';
  if (choice !== (q.options !== undefined)) fail(`質問 ${q.id} の型と選択肢が合いません`);
  if ((q.type === 'scale') !== (q.scale !== undefined)) fail(`質問 ${q.id} の型と尺度が合いません`);
  if (q.type !== 'number' && q.range !== undefined) fail(`質問 ${q.id} に数値の範囲は使えません`);
  if (q.scale) {
    const steps = q.scale.max - q.scale.min;
    if (steps < 1 || steps > 10) fail(`質問 ${q.id} の尺度は2段階以上11段階以下にしてください`);
  }
  if (q.range?.min !== undefined && q.range.max !== undefined && q.range.min > q.range.max)
    fail(`質問 ${q.id} の数値の範囲が逆です`);
};
const answerValue: Check = (value, field) => {
  if (typeof value === 'number') number(value, field);
  else if (typeof value === 'string') string()(value, field);
  else uniqueList(id, 1)(value, field);
};
const answerShape = object(
  { questionId: id },
  { value: answerValue, missing: oneOf('skipped', 'not-applicable', 'unknown') },
);
const answer: Check = (value, field) => {
  answerShape(value, field);
  const a = value as { questionId: string; value?: unknown; missing?: unknown };
  if ((a.value === undefined) === (a.missing === undefined))
    fail(`質問 ${a.questionId} の回答は value か missing のどちらか1つにしてください`);
};
const time = integer(0, Number.MAX_SAFE_INTEGER);
const segmentShape = object(
  {
    id: ownFreeId,
    speaker: oneOf('participant', 'interviewer'),
    label: string(),
    text: string(researchLimits.segmentText),
  },
  { startMs: time, endMs: time },
);
const segment: Check = (value, field) => {
  segmentShape(value, field);
  const s = value as { id: string; startMs?: number; endMs?: number };
  if (s.startMs !== undefined && s.endMs !== undefined && s.startMs > s.endMs)
    fail(`発言 ${s.id} の時刻が逆です`);
};
const offsets = { start: time, end: time, quote: string() };
const segmentSource = object({
  kind: oneOf('segment'),
  transcriptId: id,
  segmentId: id,
  ...offsets,
});
const answerSource = object({
  kind: oneOf('answer'),
  responseId: id,
  questionId: id,
  ...offsets,
});
const source: Check = (value, field) =>
  (isRecord(value) && value.kind === 'answer' ? answerSource : segmentSource)(value, field);
const filters: Check = (value, field) => {
  list(object({ attribute, values: uniqueList(filled(), 1) }))(value, field);
  const keys = (value as { attribute: string }[]).map((f) => f.attribute);
  if (new Set(keys).size !== keys.length) fail(`${field} に同じ属性の条件が2つあります`);
};
const journeyEntry: Check = object(
  {
    id: ownFreeId,
    stageId: id,
    lane: oneOf('action', 'touchpoint', 'emotion', 'pain', 'opportunity'),
    text: string(),
    note: string(),
    basis: oneOf('observed', 'self-reported', 'inferred'),
    evidenceIds: uniqueList(id),
  },
  { emotion: oneOf(-2, -1, 0, 1, 2) },
);
const crossAxis: Check = (value, field) => {
  object({}, { attribute, lineageId: id })(value, field);
  const axis = value as { attribute?: string; lineageId?: string };
  if ((axis.attribute === undefined) === (axis.lineageId === undefined))
    fail(`${field} は属性か系統のどちらか1つにしてください`);
};
const rating = oneOf(1, 2, 3, 4, 5);

export const externalKey = filled(64);

const itemShapes: Record<ResearchCollection, Check> = {
  questionSets: object(
    {
      id,
      label: string(),
      state: oneOf('draft', 'published'),
      questions: idList(question, researchLimits.questions),
    },
    { supersedesId: id },
  ),
  participants: object({
    id: ownFreeId,
    pseudonym: string(),
    attributes: (value, field) => {
      if (!isRecord(value)) return fail(`${field} の形が正しくありません`);
      for (const [key, text] of Object.entries(value)) {
        attribute(key, field);
        filled()(text, `属性 ${key}`);
      }
    },
  }),
  responses: object({
    id,
    key: externalKey,
    participantId: id,
    questionSetId: id,
    answers: list(answer, researchLimits.questions),
  }),
  exclusions: object({ id: ownFreeId, responseId: id, questionId: id, reason: filled() }),
  interviews: object(
    { id, key: externalKey, participantId: id, title: string() },
    { questionSetId: id },
  ),
  transcripts: object(
    { id, interviewId: id, segments: idList(segment, researchLimits.segments, 1) },
    { supersedesId: id },
  ),
  evidence: object({ id, codeIds: uniqueList(id), note: string(), source }, { anchor: id }),
  codes: object({ id: ownFreeId, label: string() }),
  themes: object({ id: ownFreeId, label: string(), questionLineageIds: uniqueList(id) }),
  placements: object({
    id: ownFreeId,
    evidenceId: id,
    themeId: id,
    stance: oneOf('supports', 'counters'),
  }),
  findings: object(
    {
      id: ownFreeId,
      statement: string(),
      qualification: string(),
      themeIds: uniqueList(id),
      supportIds: uniqueList(id),
      counterIds: uniqueList(id),
      viewIds: uniqueList(id),
      claim: oneOf('hypothesis', 'supported'),
    },
    {
      confirmed: object({
        statement: hash,
        qualification: hash,
        claim: hash,
        support: hash,
        counter: hash,
        quantitative: hash,
      }),
    },
  ),
  journeys: object(
    {
      id: ownFreeId,
      label: string(),
      stages: idList(option),
      entries: idList(journeyEntry),
    },
    { personaId: id },
  ),
  personas: object({
    id: ownFreeId,
    name: string(),
    criteria: filters,
    claims: idList(
      object({
        id: ownFreeId,
        kind: oneOf('goal', 'behavior', 'need', 'pain', 'counterexample'),
        text: string(),
        evidenceIds: uniqueList(id),
      }),
    ),
    limitations: string(),
  }),
  actions: object(
    {
      id: ownFreeId,
      title: string(),
      findingIds: uniqueList(id),
      confidence: oneOf('low', 'medium', 'high', 'unknown'),
      rationale: string(),
      state: oneOf('idea', 'planned', 'testing', 'done', 'dropped'),
      measures: idList(
        object(
          { id: ownFreeId, name: string(), unit: string() },
          {
            baseline: object({ value: number, basis: oneOf('measured', 'estimated') }),
            target: number,
          },
        ),
      ),
    },
    { impact: rating, effort: rating },
  ),
  namedViews: object(
    {
      id: ownFreeId,
      label: string(),
      lineageId: id,
      questionSetIds: uniqueList(id, 1),
      filters,
      base: oneOf('valid', 'target'),
    },
    { crossBy: crossAxis },
  ),
};
const studyShape = object({
  title: string(),
  purpose: string(),
  hypotheses: idList(object({ id: ownFreeId, text: string() })),
  attributes: (value, field) => {
    list(object({ key: attribute, label: string() }))(value, field);
    const keys = (value as { key: string }[]).map((a) => a.key);
    if (new Set(keys).size !== keys.length) fail('属性キーが重複しています');
  },
});

function named<T>(element: string, elementId: unknown, run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (!(error instanceof ShapeError)) throw error;
    throw new ResearchError(
      element,
      typeof elementId === 'string' ? elementId.slice(0, 64) : '',
      error.message,
    );
  }
}
/** Throw a named reason unless `item` has the exact shape of one element of `collection`. */
export function assertItemShape(collection: ResearchCollection, item: unknown): void {
  named(collectionLabels[collection], isRecord(item) ? item.id : '', () =>
    itemShapes[collection](item, collectionLabels[collection]),
  );
}
export function assertStudyShape(study: unknown): void {
  named('調査の設定', '', () => studyShape(study, '調査の設定'));
}
export function assertContentShape(content: unknown): asserts content is ResearchContent {
  named('調査', '', () => {
    if (!isRecord(content)) return fail('内容の形が正しくありません');
    if (content.schemaVersion !== 1) fail('対応していない schemaVersion です');
    const known = new Set<string>(['schemaVersion', 'study', ...researchCollections]);
    for (const key of Object.keys(content))
      if (!known.has(key)) fail(`未知の項目 ${key} があります`);
    for (const key of researchCollections) {
      const items = content[key];
      if (!Array.isArray(items)) return fail(`${key} は配列にしてください`);
      const max = researchLimits.collections[key];
      if (items.length > max)
        fail(`${collectionLabels[key]}は${max.toLocaleString('en')}件以下にしてください`);
    }
  });
  const c = content as unknown as ResearchContent;
  assertStudyShape(c.study);
  for (const key of researchCollections) {
    const items: readonly unknown[] = c[key];
    for (let i = 0; i < items.length; i++) assertItemShape(key, items[i]);
  }
}
