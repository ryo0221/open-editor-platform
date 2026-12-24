import { csvField, parseCsvText } from '@editor-platform/structured-data/model';
import type { CsvImportOptions } from '@editor-platform/structured-data/model';
import {
  aggregate,
  aggregateReason,
  missingCount,
  prioritizedActions,
  roundTenth,
} from './analysis';
import type { ResearchEdit } from './edits';
import { newId } from './identity';
import { ResearchError } from './model';
import type { AggregateConditions, Answer, Question, ResearchContent } from './model';

// The meaning of the research CSV files (design §8). Every import becomes one `research.edits`.

const refuse = (row: number, reason: string): never => {
  throw new ResearchError(`CSV ${row}行目`, '', reason);
};
interface Table {
  header: string[];
  rows: { line: number; get(column: string): string }[];
}
function readTable(source: string, options: CsvImportOptions, required: readonly string[]): Table {
  let parsed: string[][];
  try {
    parsed = parseCsvText(source, options);
  } catch {
    throw new ResearchError('CSV', '', '引用符が閉じていません');
  }
  const header = (parsed[0] ?? []).map((name) => name.trim());
  const missing = required.filter((name) => !header.includes(name));
  if (missing.length) refuse(1, `列 ${missing.join('、')} がありません`);
  if (new Set(header).size !== header.length) refuse(1, '列名が重複しています');
  const rows = parsed.slice(1).flatMap((cells, i) => {
    const line = i + 2;
    if (cells.length === 1 && cells[0] === '') return [];
    if (cells.length !== header.length)
      refuse(line, `列の数が見出しと違います（${cells.length} / ${header.length}）`);
    return [{ line, get: (column: string) => cells[header.indexOf(column)]! }];
  });
  if (!rows.length) refuse(2, 'データがありません');
  return { header, rows };
}

const participantColumns = ['participant_id', 'pseudonym'];
export function parseParticipantsCsv(
  content: ResearchContent,
  source: string,
  options: CsvImportOptions = {},
): ResearchEdit[] {
  const { header, rows } = readTable(source, options, participantColumns);
  const attributes = header.filter((name) => !participantColumns.includes(name));
  const known = new Set(content.study.attributes.map((a) => a.key));
  const unknown = attributes.filter((name) => !known.has(name));
  if (unknown.length) refuse(1, `未知の属性の列 ${unknown.join('、')} があります`);
  const ids = new Set(content.participants.map((p) => p.id));
  return rows.map(({ line, get }) => {
    const id = get('participant_id');
    if (ids.has(id)) refuse(line, `参加者 ${id} は既にあります`);
    ids.add(id);
    return {
      type: 'put',
      collection: 'participants',
      item: {
        id,
        pseudonym: get('pseudonym'),
        attributes: Object.fromEntries(
          attributes.filter((key) => get(key) !== '').map((key) => [key, get(key)]),
        ),
      },
    };
  });
}

const responseColumns = [
  'response_key',
  'participant_id',
  'question_set_id',
  'question_id',
  'value',
  'missing',
  'excluded_reason',
];
function parseValue(
  line: number,
  question: Question,
  text: string,
): Exclude<Answer['value'], undefined> {
  if (question.type === 'multi') {
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      value = undefined;
    }
    if (!Array.isArray(value) || !value.every((v): v is string => typeof v === 'string'))
      return refuse(line, 'value は選択肢IDのJSON配列にしてください');
    if (!value.length) refuse(line, 'value の選択肢がありません');
    if (new Set(value).size !== value.length) refuse(line, 'value の選択肢が重複しています');
    const unknown = value.find((id) => !question.options!.some((o) => o.id === id));
    if (unknown !== undefined) refuse(line, `選択肢 ${unknown} がありません`);
    return value;
  }
  if (question.type === 'single' && !question.options!.some((o) => o.id === text))
    refuse(line, `選択肢 ${text} がありません`);
  if (question.type === 'text' && !text.trim()) refuse(line, 'value が空白だけです');
  if (question.type !== 'scale' && question.type !== 'number') return text;
  const value = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(text.trim()) ? Number(text) : NaN;
  if (!Number.isFinite(value) || Math.abs(value) > 1e12)
    refuse(line, 'value は絶対値が10^12以下の数値にしてください');
  return value + 0;
}
export function parseResponsesCsv(
  content: ResearchContent,
  source: string,
  options: CsvImportOptions = {},
): ResearchEdit[] {
  const { header, rows } = readTable(source, options, responseColumns);
  const unknown = header.filter((name) => !responseColumns.includes(name));
  if (unknown.length) refuse(1, `未知の列 ${unknown.join('、')} があります`);
  const sets = new Map(content.questionSets.map((s) => [s.id, s]));
  const participants = new Set(content.participants.map((p) => p.id));
  const existing = new Set(content.responses.map((r) => `${r.participantId} ${r.questionSetId}`));
  interface Draft {
    line: number;
    key: string;
    participantId: string;
    questionSetId: string;
    answers: Answer[];
    exclusions: { questionId: string; reason: string }[];
    empty: boolean;
  }
  const drafts = new Map<string, Draft>();
  for (const { line, get } of rows) {
    const key = get('response_key'),
      participantId = get('participant_id'),
      questionSetId = get('question_set_id'),
      questionId = get('question_id'),
      value = get('value'),
      missing = get('missing'),
      reason = get('excluded_reason');
    if (!key.trim()) refuse(line, 'response_key が空です');
    if (!participants.has(participantId)) refuse(line, `参加者 ${participantId} がありません`);
    const set = sets.get(questionSetId);
    if (set?.state !== 'published')
      return refuse(line, `確定版の質問票 ${questionSetId} がありません`);
    let draft = drafts.get(key);
    if (!draft) {
      if (existing.has(`${participantId} ${questionSetId}`))
        refuse(line, `参加者 ${participantId} のこの質問票への回答票は既にあります`);
      existing.add(`${participantId} ${questionSetId}`);
      draft = {
        line,
        key,
        participantId,
        questionSetId,
        answers: [],
        exclusions: [],
        empty: false,
      };
      drafts.set(key, draft);
    } else if (draft.participantId !== participantId || draft.questionSetId !== questionSetId)
      refuse(line, `response_key ${key} の参加者または質問票が前の行と違います`);
    else if (draft.empty || !questionId)
      refuse(line, `response_key ${key} の回答のない行と回答の行が混ざっています`);
    if (!questionId) {
      if (value || missing || reason) refuse(line, 'question_id がありません');
      draft.empty = true;
      continue;
    }
    const question = set.questions.find((q) => q.id === questionId);
    if (!question) return refuse(line, `質問 ${questionId} が質問票にありません`);
    if (draft.answers.some((a) => a.questionId === questionId))
      refuse(line, `質問 ${questionId} の回答が2行あります`);
    if (value && missing) refuse(line, 'value と missing は同時に書けません');
    if (missing) {
      if (missing !== 'skipped' && missing !== 'not-applicable' && missing !== 'unknown')
        return refuse(line, 'missing は skipped、not-applicable、unknown のどれかにしてください');
      draft.answers.push({ questionId, missing });
    } else if (!value) refuse(line, 'value か missing が必要です');
    else draft.answers.push({ questionId, value: parseValue(line, question, value) });
    if (reason) draft.exclusions.push({ questionId, reason });
  }
  return [...drafts.values()].flatMap((draft, i): ResearchEdit[] => [
    {
      type: 'put',
      collection: 'responses',
      as: `$r${i}`,
      item: {
        key: draft.key,
        participantId: draft.participantId,
        questionSetId: draft.questionSetId,
        answers: draft.answers,
      },
    },
    ...draft.exclusions.map(
      ({ questionId, reason }): ResearchEdit => ({
        type: 'put',
        collection: 'exclusions',
        item: { id: newId(), responseId: `$r${i}`, questionId, reason },
      }),
    ),
  ]);
}

/** A UTF-8 file with a BOM, so spreadsheets read Japanese text. Formulas are guarded as text. */
const csvFile = (rows: readonly (readonly (string | number | null | undefined)[])[]) =>
  '\uFEFF' +
  rows
    .map((row) => row.map((v) => csvField(v == null ? '' : String(v))).join(',') + '\r\n')
    .join('');

export function participantsCsv(content: ResearchContent): string {
  const keys = content.study.attributes.map((a) => a.key);
  return csvFile([
    [...participantColumns, ...keys],
    ...content.participants.map((p) => [
      p.id,
      p.pseudonym,
      ...keys.map((key) => (Object.hasOwn(p.attributes, key) ? p.attributes[key] : '')),
    ]),
  ]);
}
export function responsesCsv(content: ResearchContent): string {
  const reasons = new Map(
    content.exclusions.map((e) => [`${e.responseId} ${e.questionId}`, e.reason]),
  );
  return csvFile([
    responseColumns,
    ...content.responses.flatMap((r) => {
      const head = [r.key, r.participantId, r.questionSetId];
      return r.answers.length
        ? r.answers.map((a) => [
            ...head,
            a.questionId,
            Array.isArray(a.value) ? JSON.stringify(a.value) : a.value,
            a.missing,
            reasons.get(`${r.id} ${a.questionId}`),
          ])
        : [[...head, '', '', '', '']];
    }),
  ]);
}
/** One decimal, or an empty field where there is no number. */
const decimal = (value: number | null) => (value === null ? null : roundTenth(value).toFixed(1));
export function aggregateCsv(content: ResearchContent, conditions: AggregateConditions): string {
  const result = aggregate(content, conditions);
  if (result.status !== 'ok') throw new ResearchError('集計', '', aggregateReason(result));
  const { counts } = result;
  const { crossBy } = conditions;
  const rows: (string | number | null)[][] = [
    [
      '条件',
      conditions.lineageId,
      conditions.questionSetIds.join(';'),
      JSON.stringify(conditions.filters),
      conditions.base,
      crossBy ? (crossBy.attribute ?? crossBy.lineageId) : '',
    ],
    [
      '件数',
      `対象 ${counts.target}`,
      `有効 ${counts.valid}`,
      `欠損 ${missingCount(counts)}`,
      `除外 ${counts.excluded}`,
      `回答票なし ${counts.noResponse}`,
    ],
  ];
  if (result.cross) {
    const target = conditions.base === 'target';
    rows.push(['行', ...result.rows.map((r) => r.label), ...(target ? ['除外', '欠損'] : [])]);
    for (const row of result.cross.rows)
      rows.push([
        row.label,
        ...row.cells.map((cell) => cell.count),
        ...(target ? [row.excluded, row.missing] : []),
      ]);
  } else if (result.rows.length) {
    rows.push(['区分', '件数', '割合(%)']);
    for (const row of result.rows) rows.push([row.label, row.count, decimal(row.percent)]);
  }
  if (result.statistics) {
    const { mean, median, min, max } = result.statistics;
    rows.push(['平均', '中央値', '最小', '最大'], [decimal(mean), decimal(median), min, max]);
  }
  return csvFile(rows);
}
export function actionsCsv(content: ResearchContent): string {
  const { rated, unrated } = prioritizedActions(content);
  return csvFile([
    [
      'action_id',
      'title',
      'state',
      'impact',
      'effort',
      'confidence',
      'finding_ids',
      'measure_id',
      'measure_name',
      'unit',
      'baseline',
      'baseline_basis',
      'target',
    ],
    ...[...rated, ...unrated].flatMap((a) => {
      const head = [
        a.id,
        a.title,
        a.state,
        a.impact,
        a.effort,
        a.confidence,
        a.findingIds.join(';'),
      ];
      return a.measures.length
        ? a.measures.map((m) => [
            ...head,
            m.id,
            m.name,
            m.unit,
            m.baseline?.value,
            m.baseline?.basis,
            m.target,
          ])
        : [[...head, '', '', '', '', '', '']];
    }),
  ]);
}
