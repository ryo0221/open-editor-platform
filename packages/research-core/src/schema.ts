import { certifiedId } from './identity';
import { compatibility, lineageProblem } from './lineage';
import { ResearchError, collectionLabels, problemText, researchCollections } from './model';
import type {
  Question,
  QuestionSet,
  ResearchCollection,
  ResearchContent,
  ResearchProblem,
  Response,
  Transcript,
} from './model';
import { columnIds, referenceColumns } from './references';
import type { ReferenceTarget } from './references';
import { assertContentShape, researchLimits } from './shape';

// Rule K1: one content on its own. `researchProblem` is the only definition; the adapters below
// only fit it to a type guard, an exception and a message.

const refuse = (collection: ResearchCollection, id: string, reason: string): never => {
  throw new ResearchError(collectionLabels[collection], id, reason);
};
const idMismatch = 'IDが内容と一致しません';

function checkIds(c: ResearchContent) {
  const seen = new Set<string>();
  const add = (element: string, id: string) => {
    if (seen.has(id)) throw new ResearchError(element, id, 'IDが重複しています');
    seen.add(id);
  };
  for (const h of c.study.hypotheses) add('仮説', h.id);
  for (const key of researchCollections)
    for (const item of c[key]) add(collectionLabels[key], item.id);
  for (const journey of c.journeys) {
    for (const stage of journey.stages) add('ステージ', stage.id);
    for (const entry of journey.entries) add('ジャーニーの項目', entry.id);
  }
  for (const persona of c.personas) for (const claim of persona.claims) add('主張', claim.id);
  for (const action of c.actions) for (const measure of action.measures) add('指標', measure.id);

  for (const set of c.questionSets)
    if (set.state === 'published' ? set.id !== certifiedId.questionSet(set) : set.id.includes('.'))
      refuse('questionSets', set.id, idMismatch);
  for (const item of c.responses)
    if (item.id !== certifiedId.response(item)) refuse('responses', item.id, idMismatch);
  for (const item of c.interviews)
    if (item.id !== certifiedId.interview(item)) refuse('interviews', item.id, idMismatch);
  for (const item of c.transcripts)
    if (item.id !== certifiedId.transcript(item)) refuse('transcripts', item.id, idMismatch);
  for (const item of c.evidence)
    if (item.id !== certifiedId.evidence(item)) refuse('evidence', item.id, idMismatch);
}

const targetLabels: Record<Exclude<ReferenceTarget, ResearchCollection>, string> = {
  hypotheses: '仮説',
  attributes: '属性',
  lineages: '質問の系統',
};
function checkReferences(c: ResearchContent) {
  const targets = new Map<ReferenceTarget, Set<string>>([
    ...researchCollections.map(
      (key) => [key, new Set(c[key].map((item) => item.id))] as [ReferenceTarget, Set<string>],
    ),
    ['hypotheses', new Set(c.study.hypotheses.map((h) => h.id))],
    ['attributes', new Set(c.study.attributes.map((a) => a.key))],
    ['lineages', new Set(c.questionSets.flatMap((s) => s.questions.map((q) => q.lineageId)))],
  ]);
  for (const column of referenceColumns) {
    const known = targets.get(column.to)!;
    for (const item of c[column.from])
      for (const id of columnIds(column, item))
        if (!known.has(id)) {
          const label =
            column.to in targetLabels
              ? targetLabels[column.to as keyof typeof targetLabels]
              : collectionLabels[column.to as ResearchCollection];
          refuse(column.from, item.id, `参照先の${label} ${id} がありません`);
        }
  }
}

function checkQuestionSets(c: ResearchContent) {
  const byId = new Map(c.questionSets.map((set) => [set.id, set]));
  const successor = new Map<string, QuestionSet>();
  for (const set of c.questionSets) {
    if (set.state === 'published' && !set.questions.length)
      refuse('questionSets', set.id, '確定版には質問が1件以上必要です');
    // Checked on the result, not on each step: two fields may change both ends one after the other.
    for (const { id, scale, range } of set.questions) {
      const steps = scale ? scale.max - scale.min : 1;
      if (steps < 1 || steps > 10)
        refuse('questionSets', set.id, `質問 ${id} の尺度は2段階以上11段階以下にしてください`);
      if (range?.min !== undefined && range.max !== undefined && range.min > range.max)
        refuse('questionSets', set.id, `質問 ${id} の数値の範囲が逆です`);
    }
    const lineages = set.questions.map((q) => q.lineageId);
    if (new Set(lineages).size !== lineages.length)
      refuse('questionSets', set.id, '同じ系統の質問が2件あります');
    if (set.supersedesId === undefined) continue;
    if (byId.get(set.supersedesId)!.state !== 'published')
      refuse('questionSets', set.id, '置き換える質問票は確定版にしてください');
    if (successor.has(set.supersedesId))
      refuse('questionSets', set.id, `質問票 ${set.supersedesId} を置き換える版が既にあります`);
    successor.set(set.supersedesId, set);
  }
  // Walk each chain from its first version. A set no chain reaches is in a cycle.
  const owner = new Map<string, string>();
  let visited = 0;
  for (const root of c.questionSets) {
    if (root.supersedesId !== undefined) continue;
    const earlier = new Map<string, Question[]>();
    for (let set: QuestionSet | undefined = root; set; set = successor.get(set.id)) {
      visited++;
      for (const question of set.questions) {
        const other = owner.get(question.lineageId);
        if (other !== undefined && other !== root.id)
          refuse(
            'questionSets',
            set.id,
            `質問 ${question.id} の系統 ${question.lineageId} は別の質問票で使われています`,
          );
        owner.set(question.lineageId, root.id);
        const before = earlier.get(question.lineageId) ?? [];
        const problem = lineageProblem(question, before);
        if (problem) refuse('questionSets', set.id, problem);
        earlier.set(question.lineageId, [question, ...before]);
      }
    }
  }
  if (visited !== c.questionSets.length)
    refuse(
      'questionSets',
      c.questionSets.find((set) => set.supersedesId !== undefined)!.id,
      '版の置き換えが循環しています',
    );
}

/** The published questionnaire a response or interview used. */
function published(
  c: Map<string, QuestionSet>,
  collection: ResearchCollection,
  id: string,
  questionSetId: string,
): QuestionSet {
  const set = c.get(questionSetId)!;
  if (set.state !== 'published') refuse(collection, id, '質問票は確定版を指してください');
  return set;
}

interface QuestionEntry {
  question: Question;
  index: number;
  options: Map<string, number>;
}
export type QuestionIndex = Map<string, QuestionEntry>;
export const questionIndex = (set: QuestionSet): QuestionIndex =>
  new Map(
    set.questions.map((question, index) => [
      question.id,
      { question, index, options: new Map(question.options?.map((o, i) => [o.id, i])) },
    ]),
  );
function checkAnswer(
  response: Response,
  answer: Response['answers'][number],
  { question, options }: QuestionEntry,
) {
  if (answer.value === undefined) return;
  const { value } = answer;
  const bad = (reason: string) =>
    refuse('responses', response.id, `質問 ${question.id} の回答${reason}`);
  if (question.type === 'text') {
    if (typeof value !== 'string' || !value.trim()) bad('は空でない文字列にしてください');
  } else if (question.type === 'single') {
    if (typeof value !== 'string' || !options.has(value)) bad('が選択肢にありません');
  } else if (question.type === 'multi') {
    if (!Array.isArray(value)) return bad('は選択肢の配列にしてください');
    let last = -1;
    for (const option of value) {
      const index = options.get(option);
      if (index === undefined) return bad('が選択肢にありません');
      if (index <= last) bad('が選択肢の順に並んでいません');
      last = index;
    }
  } else {
    if (typeof value !== 'number') return bad('は数値にしてください');
    if (
      question.scale &&
      (!Number.isInteger(value) || value < question.scale.min || value > question.scale.max)
    )
      bad('が尺度の範囲にありません');
    const range = question.range;
    if (
      (range?.min !== undefined && value < range.min) ||
      (range?.max !== undefined && value > range.max)
    )
      bad('が数値の範囲にありません');
  }
}
function checkResponses(c: ResearchContent) {
  const sets = new Map(c.questionSets.map((set) => [set.id, set]));
  const indexes = new Map(c.questionSets.map((set) => [set.id, questionIndex(set)]));
  const keys = new Set<string>(),
    pairs = new Set<string>();
  let total = 0;
  for (const response of c.responses) {
    const no = (reason: string) => refuse('responses', response.id, reason);
    published(sets, 'responses', response.id, response.questionSetId);
    if (keys.has(response.key)) no(`キー ${response.key} が重複しています`);
    keys.add(response.key);
    const pair = `${response.participantId} ${response.questionSetId}`;
    if (pairs.has(pair))
      no(`参加者 ${response.participantId} の同じ質問票への回答票が既にあります`);
    pairs.add(pair);
    total += response.answers.length;
    if (total > researchLimits.answers) no('回答の合計は200,000件以下にしてください');
    const index = indexes.get(response.questionSetId)!;
    let last = -1;
    for (const answer of response.answers) {
      const entry = index.get(answer.questionId);
      if (!entry) return no(`質問 ${answer.questionId} は質問票にありません`);
      if (entry.index <= last) no('回答が質問の順に並んでいないか、重複しています');
      last = entry.index;
      checkAnswer(response, answer, entry);
    }
  }
  const byId = new Map(c.responses.map((r) => [r.id, r]));
  const excluded = new Set<string>();
  for (const e of c.exclusions) {
    const key = `${e.responseId} ${e.questionId}`;
    if (excluded.has(key)) refuse('exclusions', e.id, 'この回答は既に除外されています');
    excluded.add(key);
    if (!byId.get(e.responseId)!.answers.some((a) => a.questionId === e.questionId))
      refuse('exclusions', e.id, `除外する回答（質問 ${e.questionId}）がありません`);
  }
  return { byId, excluded, indexes };
}

function checkInterviews(c: ResearchContent) {
  const sets = new Map(c.questionSets.map((set) => [set.id, set]));
  const keys = new Set<string>();
  for (const item of c.interviews) {
    if (item.questionSetId !== undefined)
      published(sets, 'interviews', item.id, item.questionSetId);
    if (keys.has(item.key)) refuse('interviews', item.id, `キー ${item.key} が重複しています`);
    keys.add(item.key);
  }
  const byId = new Map(c.transcripts.map((t) => [t.id, t]));
  const successor = new Map<string, Transcript>();
  const roots = new Map<string, Transcript>();
  const count = new Map<string, number>();
  let segments = 0;
  for (const t of c.transcripts) {
    segments += t.segments.length;
    if (segments > researchLimits.allSegments)
      refuse('transcripts', t.id, '発言の合計は100,000件以下にしてください');
    count.set(t.interviewId, (count.get(t.interviewId) ?? 0) + 1);
    if (t.supersedesId === undefined) {
      if (roots.has(t.interviewId))
        refuse('transcripts', t.id, 'このインタビューには最初の記録が既にあります');
      roots.set(t.interviewId, t);
      continue;
    }
    if (byId.get(t.supersedesId)!.interviewId !== t.interviewId)
      refuse('transcripts', t.id, '別のインタビューの記録は置き換えられません');
    if (successor.has(t.supersedesId))
      refuse('transcripts', t.id, `記録 ${t.supersedesId} を置き換える記録が既にあります`);
    successor.set(t.supersedesId, t);
  }
  for (const [interviewId, total] of count) {
    let length = 0;
    for (let t = roots.get(interviewId); t; t = successor.get(t.id)) length++;
    if (length !== total) refuse('interviews', interviewId, '記録の版が1本につながっていません');
  }
}

const isHigh = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number) => code >= 0xdc00 && code <= 0xdfff;
/** True when the offset falls between the two halves of one character. */
export const splitsCharacter = (text: string, offset: number) =>
  offset > 0 &&
  offset < text.length &&
  isHigh(text.charCodeAt(offset - 1)) &&
  isLow(text.charCodeAt(offset));

function checkEvidence(c: ResearchContent, responses: ReturnType<typeof checkResponses>) {
  const segments = new Map(
    c.transcripts.map((t) => [t.id, new Map(t.segments.map((s) => [s.id, s]))]),
  );
  const sources = new Set<string>();
  for (const e of c.evidence) {
    const no = (reason: string) => refuse('evidence', e.id, reason);
    const s = e.source;
    let text: string;
    if (s.kind === 'segment') {
      const segment = segments.get(s.transcriptId)!.get(s.segmentId);
      if (!segment) return no(`発言 ${s.segmentId} が記録にありません`);
      if (segment.speaker !== 'participant') no('面接者の発言は根拠にできません');
      text = segment.text;
    } else {
      const response = responses.byId.get(s.responseId)!;
      const answer = response.answers.find((a) => a.questionId === s.questionId);
      const question = responses.indexes.get(response.questionSetId)!.get(s.questionId)?.question;
      if (question?.type !== 'text' || typeof answer?.value !== 'string')
        return no('根拠にできるのは自由記述の回答だけです');
      if (responses.excluded.has(`${s.responseId} ${s.questionId}`))
        no('除外された回答は根拠にできません');
      text = answer.value;
    }
    if (s.start >= s.end || s.end > text.length) no('引用の範囲が正しくありません');
    if (splitsCharacter(text, s.start) || splitsCharacter(text, s.end))
      no('引用の範囲が文字の途中で切れています');
    if (text.slice(s.start, s.end) !== s.quote) no('引用文が原文と一致しません');
    if (e.anchor !== undefined && !/^ev\.[A-Za-z0-9_-]{22}$/.test(e.anchor))
      no('付け替えの元の形式が正しくありません');
    const key = sourceKey(s);
    if (sources.has(key)) no('同じ出典の根拠が既にあります');
    sources.add(key);
  }
}
/** The place a piece of evidence quotes. Unique within one content. */
export const sourceKey = (s: ResearchContent['evidence'][number]['source']): string =>
  s.kind === 'segment'
    ? `segment ${s.transcriptId} ${s.segmentId} ${s.start} ${s.end}`
    : `answer ${s.responseId} ${s.questionId} ${s.start} ${s.end}`;

function checkInterpretation(c: ResearchContent) {
  const pairs = new Set<string>();
  for (const p of c.placements) {
    const key = `${p.evidenceId} ${p.themeId}`;
    if (pairs.has(key))
      refuse('placements', p.id, `根拠 ${p.evidenceId} は既にテーマ ${p.themeId} にあります`);
    pairs.add(key);
  }
  for (const f of c.findings) {
    const both = f.counterIds.find((id) => f.supportIds.includes(id));
    if (both) refuse('findings', f.id, `根拠 ${both} が支持と反証の両方にあります`);
    if (f.claim === 'supported' && f.counterIds.length && !f.qualification.trim())
      refuse('findings', f.id, '反証がある発見を「支持」にするには限定条件が必要です');
  }
  for (const journey of c.journeys) {
    const stages = new Set(journey.stages.map((stage) => stage.id));
    for (const entry of journey.entries) {
      const no = (reason: string) => refuse('journeys', journey.id, `項目 ${entry.id} ${reason}`);
      if (!stages.has(entry.stageId)) no(`のステージ ${entry.stageId} がありません`);
      if ((entry.lane === 'emotion') !== (entry.emotion !== undefined))
        no('の感情の値は感情の行にだけ置き、感情の行には必ず置いてください');
      if (entry.basis === 'inferred' ? !entry.note.trim() : !entry.evidenceIds.length)
        no(entry.basis === 'inferred' ? 'には推定の理由が必要です' : 'には根拠が1件以上必要です');
    }
  }
}

/** The questions a table can be crossed by, or crossed on. */
export const isCrossTarget = (q: Question) => q.type !== 'text' && q.type !== 'number';
export const isCrossRow = (q: Question) => q.type === 'single' || q.type === 'scale';
function checkNamedViews(c: ResearchContent) {
  const sets = new Map(c.questionSets.map((set) => [set.id, set]));
  for (const view of c.namedViews) {
    const no = (reason: string) => refuse('namedViews', view.id, reason);
    for (const id of view.questionSetIds) published(sets, 'namedViews', view.id, id);
    const target = compatibility(c, view.lineageId, view.questionSetIds);
    if (target.status !== 'ok') return no('選んだ版に質問がありません');
    if (!view.crossBy) continue;
    if (!isCrossTarget(target.question)) no('この質問の型はクロス集計できません');
    if (view.crossBy.lineageId === undefined) continue;
    if (view.crossBy.lineageId === view.lineageId) no('クロス軸は別の質問にしてください');
    const axis = compatibility(c, view.crossBy.lineageId, view.questionSetIds);
    if (axis.status !== 'ok') return no('選んだ版にクロス軸の質問がありません');
    if (!isCrossRow(axis.question)) no('クロス軸は単一選択か尺度の質問にしてください');
  }
}

function checkSize(c: ResearchContent) {
  const json = JSON.stringify(c);
  // One UTF-16 unit is at most three UTF-8 bytes, so most content needs no encoding.
  if (
    json.length * 3 > researchLimits.nativeBytes &&
    new TextEncoder().encode(json).length > researchLimits.nativeBytes
  )
    throw new ResearchError('調査', '', '内容は16 MiB以下にしてください');
}

/** The first problem of one content, or undefined when it is valid. */
export function researchProblem(content: unknown): ResearchProblem | undefined {
  try {
    assertContentShape(content);
    checkSize(content);
    checkIds(content);
    checkReferences(content);
    checkQuestionSets(content);
    const responses = checkResponses(content);
    checkInterviews(content);
    checkEvidence(content, responses);
    checkInterpretation(content);
    checkNamedViews(content);
    return undefined;
  } catch (error) {
    if (error instanceof ResearchError) return error.problem;
    throw error;
  }
}
export const isResearchContent = (content: unknown): content is ResearchContent =>
  researchProblem(content) === undefined;
export function assertResearchContent(content: unknown): asserts content is ResearchContent {
  const problem = researchProblem(content);
  if (problem) throw new ResearchError(problem.element, problem.id, problem.reason);
}
export function researchInvalidReason(content: unknown): string | undefined {
  const problem = researchProblem(content);
  return problem && problemText(problem);
}
