import { canonicalJson, clone } from '@editor-platform/artifact-core';
import { immutableCommand, withCommandReads } from '@editor-platform/editor-core';
import type { EditorCommand } from '@editor-platform/editor-core';
import type { AddressMove } from './address';
import { currentTranscripts } from './analysis';
import { findingBasis, observationKey } from './findings';
import { certifiedId } from './identity';
import {
  earlierQuestions,
  earlierVersions,
  lineageProblem,
  sameMeaningHash,
  sameWording,
} from './lineage';
import { ResearchError, collectionLabels, researchCollections } from './model';
import type {
  Evidence,
  Finding,
  Question,
  QuestionSet,
  ResearchCollection,
  ResearchContent,
  ResearchItem,
  Response,
  Study,
} from './model';
import { referenceColumns, removeEntity, rewriteReferences } from './references';
import { assertResearchContent, questionIndex, researchProblem, sourceKey } from './schema';
import { assertItemShape, assertStudyShape, isRecord } from './shape';
import { researchTransitionProblems } from './transition';

export type OrderedCollection = 'questionSets' | 'themes' | 'journeys' | 'personas' | 'actions';
const ordered: readonly string[] = ['questionSets', 'themes', 'journeys', 'personas', 'actions'];

/** `null` removes a stored confirmation. No other value may be written by `put`. */
type PutQuestion = Omit<Question, 'sameMeaning'> & { sameMeaning?: string | null };
export type PutItem<C extends ResearchCollection> = C extends 'questionSets'
  ? Omit<QuestionSet, 'questions'> & { questions: PutQuestion[] }
  : C extends 'findings'
    ? Omit<Finding, 'confirmed'> & { confirmed?: Finding['confirmed'] | null }
    : C extends 'responses' | 'interviews' | 'transcripts' | 'evidence'
      ? Omit<ResearchItem<C>, 'id'> & { id?: string }
      : ResearchItem<C>;
export type PutEdit = {
  [C in ResearchCollection]: { type: 'put'; collection: C; item: PutItem<C>; as?: string };
}[ResearchCollection];
export type ResearchEdit =
  | { type: 'study'; study: Study }
  | PutEdit
  | { type: 'remove'; collection: ResearchCollection; id: string; detach?: boolean }
  | { type: 'order'; collection: OrderedCollection; ids: string[] }
  | { type: 'publish'; questionSetId: string; as?: string }
  | {
      type: 'rebind';
      evidenceId: string;
      transcriptId: string;
      segmentId: string;
      start: number;
      end: number;
    }
  | { type: 'mergeThemes'; from: string; into: string }
  | { type: 'confirm'; findingId: string }
  | { type: 'confirmSameMeaning'; questionSetId: string; questionId: string };

/** Required fields first, then optional ones. Proposals arrive as unchecked JSON. */
const editFields: Record<ResearchEdit['type'], readonly [string[], string[]]> = {
  study: [['study'], []],
  put: [['collection', 'item'], ['as']],
  remove: [['collection', 'id'], ['detach']],
  order: [['collection', 'ids'], []],
  publish: [['questionSetId'], ['as']],
  rebind: [['evidenceId', 'transcriptId', 'segmentId', 'start', 'end'], []],
  mergeThemes: [['from', 'into'], []],
  confirm: [['findingId'], []],
  confirmSameMeaning: [['questionSetId', 'questionId'], []],
};
const typeOf: Record<string, string> = {
  study: 'object',
  item: 'object',
  ids: 'object',
  start: 'number',
  end: 'number',
  detach: 'boolean',
};
function checkEdit(edit: unknown): asserts edit is ResearchEdit {
  const refuse = (reason: string) => {
    throw new ResearchError('編集', '', reason);
  };
  if (!isRecord(edit) || typeof edit.type !== 'string' || !Object.hasOwn(editFields, edit.type))
    throw new ResearchError('編集', '', '対応していない編集です');
  const [required, optional] = editFields[edit.type as ResearchEdit['type']];
  for (const key of Object.keys(edit))
    if (key !== 'type' && !required.includes(key) && !optional.includes(key))
      refuse(`${edit.type} に未知の項目 ${key} があります`);
  for (const key of [...required, ...optional]) {
    const value = edit[key];
    if (value === undefined && optional.includes(key)) continue;
    if (value === null || typeof value !== (typeOf[key] ?? 'string'))
      refuse(`${edit.type} の ${key} が正しくありません`);
  }
  if (
    edit.collection !== undefined &&
    !researchCollections.includes(edit.collection as ResearchCollection)
  )
    refuse(`対応していない collection ${String(edit.collection)} です`);
}

const certified = ['responses', 'interviews', 'transcripts', 'evidence'] as const;
type CertifiedCollection = (typeof certified)[number];
const isCertified = (collection: ResearchCollection): collection is CertifiedCollection =>
  (certified as readonly string[]).includes(collection);
const computedId = (collection: CertifiedCollection, item: never): string =>
  ({
    responses: certifiedId.response,
    interviews: certifiedId.interview,
    transcripts: certifiedId.transcript,
    evidence: certifiedId.evidence,
  })[collection](item);

const list = (content: ResearchContent, collection: ResearchCollection) =>
  content[collection] as ResearchItem[];
export const find = <C extends ResearchCollection>(
  content: ResearchContent,
  collection: C,
  id: string,
): ResearchItem<C> => {
  const item = list(content, collection).find((value) => value.id === id);
  if (!item) throw new ResearchError(collectionLabels[collection], id, '見つかりません');
  return item as ResearchItem<C>;
};
const replace = <C extends ResearchCollection>(
  content: ResearchContent,
  collection: C,
  id: string,
  item: ResearchItem<C>,
): ResearchContent => ({
  ...content,
  [collection]: list(content, collection).map((value) => (value.id === id ? item : value)),
});

/**
 * Arrays created by one `applyResearchEdits` call, with the position of each ID. Importing many
 * rows appends to one such array instead of copying and searching the collection for every row.
 */
type Owned = WeakMap<object, Map<string, number>>;
function own(content: ResearchContent, collection: ResearchCollection, owned: Owned) {
  let items = list(content, collection);
  let positions = owned.get(items);
  if (positions) return { content, items, positions };
  items = [...items];
  positions = new Map(items.map((item, i) => [item.id, i]));
  owned.set(items, positions);
  return { content: { ...content, [collection]: items } as ResearchContent, items, positions };
}

/** Answers in question order and choices in option order, so equal answers have equal IDs. */
function normalizeAnswers(content: ResearchContent, response: Response): Response {
  const set = content.questionSets.find((s) => s.id === response.questionSetId);
  if (!set || !Array.isArray(response.answers)) return response;
  const questions = questionIndex(set);
  const order = (id: string) => questions.get(id)?.index ?? Infinity;
  const compare = (a: number, b: number) => (a === b ? 0 : a - b);
  return {
    ...response,
    answers: response.answers
      .map((answer) => {
        const options = questions.get(answer.questionId)?.options;
        return options?.size && answer.missing === undefined && Array.isArray(answer.value)
          ? {
              ...answer,
              value: [...answer.value].sort((a, b) =>
                compare(options.get(a) ?? Infinity, options.get(b) ?? Infinity),
              ),
            }
          : answer;
      })
      .sort((a, b) => compare(order(a.questionId), order(b.questionId))),
  };
}

/**
 * Rule T2: `put` keeps the working value of a field that only a confirming edit may write, and
 * may clear it with null, but never gives it another value.
 */
function keepConfirmation<T extends object>(
  item: T,
  key: keyof T,
  working: unknown,
  refuse: () => never,
): T {
  const value: unknown = item[key];
  if (value !== undefined && value !== null && canonicalJson(value) !== canonicalJson(working))
    refuse();
  const next = { ...item };
  delete next[key];
  if (value !== null && working !== undefined) next[key] = working as T[keyof T];
  return next;
}
function keepSameMeaning(
  content: ResearchContent,
  set: QuestionSet,
  working: QuestionSet | undefined,
): QuestionSet {
  if (!Array.isArray(set.questions)) return set;
  const earlier = earlierVersions(content, set);
  return {
    ...set,
    questions: set.questions.map((question) => {
      const kept = keepConfirmation(
        question,
        'sameMeaning',
        working?.questions.find((q) => q.id === question.id)?.sameMeaning,
        () => {
          throw new ResearchError(
            '質問票',
            set.id,
            `質問 ${question.id} の「同じ意味」の確認は confirmSameMeaning でだけ書けます`,
          );
        },
      );
      if (set.state !== 'draft' || kept.sameMeaning === undefined) return kept;
      const previous = earlierQuestions(earlier, question.lineageId)[0];
      if (previous && !sameWording(previous, kept)) return kept;
      const plain = { ...kept };
      delete plain.sameMeaning;
      return plain;
    }),
  };
}

const placeholder = /^\$[A-Za-z][A-Za-z0-9_-]{0,31}$/;
type Names = Map<string, string>;
const lookup = (names: Names, id: string) => {
  if (!id.startsWith('$')) return id;
  const found = names.get(id);
  if (found === undefined)
    throw new ResearchError('編集', '', `${id} はこの編集より前に定義されていません`);
  return found;
};
function name(names: Names, as: string | undefined, id: string) {
  if (as === undefined) return;
  if (!placeholder.test(as) || names.has(as))
    throw new ResearchError('編集', '', `as の名前 ${as} は使えないか、重複しています`);
  names.set(as, id);
}

function put(start: ResearchContent, edit: PutEdit, names: Names, owned: Owned): ResearchContent {
  const { collection } = edit;
  const { content, items, positions } = own(start, collection, owned);
  let item = clone(edit.item) as ResearchItem;
  for (const column of referenceColumns)
    if (column.from === collection) item = column.map(item, (id) => lookup(names, id));
  const creating = item.id === undefined;
  const working = creating ? undefined : items[positions.get(item.id) ?? -1];
  const only = (field: string, edits: string) => (): never => {
    throw new ResearchError(
      collectionLabels[collection],
      item.id ?? '',
      `${field} は ${edits} でだけ書けます`,
    );
  };
  if (collection === 'questionSets')
    item = keepSameMeaning(content, item as QuestionSet, working as QuestionSet | undefined);
  else if (collection === 'findings')
    item = keepConfirmation(
      item as Finding,
      'confirmed',
      (working as Finding | undefined)?.confirmed,
      only('確認の記録', 'confirm'),
    );
  else if (collection === 'evidence')
    item = keepConfirmation(
      item as Evidence,
      'anchor',
      (working as Evidence | undefined)?.anchor,
      only('付け替えの元', 'rebind'),
    );
  else if (collection === 'responses') item = normalizeAnswers(content, item as Response);
  if (isCertified(collection)) {
    const id = computedId(collection, item as never);
    if (!creating && item.id !== id)
      throw new ResearchError(collectionLabels[collection], item.id, 'IDが内容と一致しません');
    if (creating && positions.has(id))
      throw new ResearchError(collectionLabels[collection], id, '既にあります');
    item = { ...item, id };
  }
  assertItemShape(collection, item);
  if (collection === 'evidence' && !working) {
    const key = sourceKey((item as Evidence).source);
    const same = content.evidence.find((e) => sourceKey(e.source) === key);
    if (same) throw new ResearchError('根拠', same.id, '同じ出典の根拠が既にあります');
  }
  name(names, edit.as, item.id);
  const position = positions.get(item.id) ?? items.length;
  items[position] = item;
  positions.set(item.id, position);
  return content;
}

function publish(content: ResearchContent, id: string, moves: AddressMove[]) {
  const draft = find(content, 'questionSets', id);
  if (draft.state !== 'draft') throw new ResearchError('質問票', id, '既に確定しています');
  if (!draft.questions.length)
    throw new ResearchError('質問票', id, '質問が0件の質問票は確定できません');
  const set: QuestionSet = {
    ...draft,
    state: 'published',
    id: certifiedId.questionSet(draft),
  };
  moves.push(
    { from: { elementId: id }, to: { elementId: set.id } },
    ...draft.questions.map((q) => ({
      from: { pageId: id, elementId: q.id },
      to: { pageId: set.id, elementId: q.id },
    })),
  );
  return { content: replace(content, 'questionSets', id, set), id: set.id };
}

const union = (a: readonly string[], b: readonly string[]) => [...new Set([...a, ...b])];
/** Placements of one evidence or theme that became equal collapse to the kept one. */
function collapsePlacements(
  content: ResearchContent,
  key: 'evidenceId' | 'themeId',
  id: string,
  kept: ReadonlySet<string>,
): ResearchContent {
  const other = key === 'evidenceId' ? 'themeId' : 'evidenceId';
  const stay = new Map(
    content.placements.filter((p) => p[key] === id && kept.has(p.id)).map((p) => [p[other], p]),
  );
  return {
    ...content,
    placements: content.placements.filter((p) => {
      const same = p[key] === id && !kept.has(p.id) ? stay.get(p[other]) : undefined;
      if (same && same.stance !== p.stance)
        throw new ResearchError(
          '配置',
          p.id,
          `統合先の配置 ${same.id} と支持・反証が食い違うため統合できません`,
        );
      return !same;
    }),
  };
}

function rebind(
  content: ResearchContent,
  edit: Extract<ResearchEdit, { type: 'rebind' }>,
  names: Names,
  moves: AddressMove[],
): ResearchContent {
  const old = find(content, 'evidence', lookup(names, edit.evidenceId));
  const refuse = (reason: string): never => {
    throw new ResearchError('根拠', old.id, reason);
  };
  const { source } = old;
  if (source.kind !== 'segment') return refuse('回答の根拠は付け替えできません');
  const from = find(content, 'transcripts', source.transcriptId);
  const current = currentTranscripts(content).get(from.interviewId)!;
  if (current.id === from.id) refuse('現在の記録を指しているため、付け替える必要がありません');
  const transcriptId = lookup(names, edit.transcriptId);
  if (transcriptId !== current.id) refuse('付け替え先は同じインタビューの現在の記録にしてください');
  const segment = current.segments.find((s) => s.id === edit.segmentId);
  if (!segment) return refuse(`付け替え先の発言 ${edit.segmentId} がありません`);
  if (segment.text.slice(edit.start, edit.end) !== source.quote)
    refuse('付け替え先の引用文が一致しません');
  const next: Evidence = {
    ...old,
    source: {
      ...source,
      transcriptId,
      segmentId: segment.id,
      start: edit.start,
      end: edit.end,
    },
    anchor: observationKey(old),
  };
  next.id = certifiedId.evidence(next);
  const key = sourceKey(next.source);
  const existing = content.evidence.find((e) => sourceKey(e.source) === key);
  const target: Evidence = existing
    ? {
        ...existing,
        codeIds: union(existing.codeIds, old.codeIds),
        note:
          existing.note === old.note
            ? existing.note
            : [existing.note, old.note].filter(Boolean).join('\n'),
      }
    : next;
  moves.push({ from: { elementId: old.id }, to: { elementId: target.id } });
  const kept = new Set(
    content.placements.filter((p) => p.evidenceId === target.id).map((p) => p.id),
  );
  let result = existing
    ? replace(
        { ...content, evidence: content.evidence.filter((e) => e.id !== old.id) },
        'evidence',
        target.id,
        target,
      )
    : replace(content, 'evidence', old.id, target);
  result = rewriteReferences(result, 'evidence', old.id, target.id);
  result = collapsePlacements(result, 'evidenceId', target.id, kept);
  const both = result.findings.find(
    (f) => f.supportIds.includes(target.id) && f.counterIds.includes(target.id),
  );
  if (both) refuse(`統合すると発見 ${both.id} の支持と反証の両方に入るため付け替えできません`);
  return result;
}

function mergeThemes(content: ResearchContent, from: string, into: string): ResearchContent {
  if (from === into) throw new ResearchError('テーマ', from, '同じテーマには統合できません');
  const source = find(content, 'themes', from),
    target = find(content, 'themes', into);
  const kept = new Set(content.placements.filter((p) => p.themeId === into).map((p) => p.id));
  let next = rewriteReferences(content, 'themes', from, into);
  next = collapsePlacements(next, 'themeId', into, kept);
  next = replace(next, 'themes', into, {
    ...target,
    questionLineageIds: union(target.questionLineageIds, source.questionLineageIds),
  });
  return { ...next, themes: next.themes.filter((t) => t.id !== from) };
}

function confirmSameMeaning(
  content: ResearchContent,
  setId: string,
  questionId: string,
): ResearchContent {
  const set = find(content, 'questionSets', setId);
  const refuse = (reason: string): never => {
    throw new ResearchError('質問票', setId, reason);
  };
  if (set.state !== 'draft') refuse('確定版の質問は変更できません');
  const question = set.questions.find((q) => q.id === questionId);
  if (!question) return refuse(`質問 ${questionId} がありません`);
  const earlier = earlierQuestions(earlierVersions(content, set), question.lineageId);
  if (!earlier.length) return refuse(`質問 ${questionId} には比べる前の版がありません`);
  if (sameWording(earlier[0]!, question))
    return refuse(`質問 ${questionId} の文言は前の版と同じです`);
  const confirmed = { ...question, sameMeaning: sameMeaningHash(earlier[0]!, question) };
  const problem = lineageProblem(confirmed, earlier);
  if (problem) refuse(problem);
  return replace(content, 'questionSets', setId, {
    ...set,
    questions: set.questions.map((q) => (q.id === questionId ? confirmed : q)),
  });
}

function order(content: ResearchContent, collection: ResearchCollection, ids: string[]) {
  const refuse = (reason: string) => {
    throw new ResearchError(collectionLabels[collection], '', reason);
  };
  if (!ordered.includes(collection)) refuse('並べ替えに対応していません');
  const items = new Map(list(content, collection).map((item) => [item.id, item]));
  if (
    !Array.isArray(ids) ||
    ids.length !== items.size ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => !items.has(id))
  )
    refuse('並べ替えにはすべてのIDを1回ずつ指定してください');
  return { ...content, [collection]: ids.map((id) => items.get(id)) } as ResearchContent;
}

export interface AppliedResearchEdits {
  after: ResearchContent;
  moves: AddressMove[];
}
/**
 * Apply edits in order without the final check, for a later edit that builds on them. The result
 * may be invalid, so it is never stored: `applyResearchEdits` runs the same steps and checks them.
 */
export function stageResearchEdits(
  content: ResearchContent,
  edits: readonly ResearchEdit[],
): AppliedResearchEdits {
  let after = content;
  const moves: AddressMove[] = [];
  const names: Names = new Map();
  const owned: Owned = new WeakMap();
  for (const edit of edits as readonly unknown[]) {
    checkEdit(edit);
    try {
      switch (edit.type) {
        case 'study':
          assertStudyShape(edit.study);
          after = { ...after, study: clone(edit.study) };
          break;
        case 'put':
          after = put(after, edit, names, owned);
          break;
        case 'remove':
          after = removeEntity(after, edit.collection, edit.id, { detach: edit.detach });
          break;
        case 'order':
          after = order(after, edit.collection, edit.ids);
          break;
        case 'publish': {
          const published = publish(after, edit.questionSetId, moves);
          after = published.content;
          name(names, edit.as, published.id);
          break;
        }
        case 'rebind':
          after = rebind(after, edit, names, moves);
          break;
        case 'mergeThemes':
          after = mergeThemes(after, edit.from, edit.into);
          break;
        case 'confirm': {
          const finding = find(after, 'findings', edit.findingId);
          after = replace(after, 'findings', finding.id, {
            ...finding,
            confirmed: findingBasis(after, finding),
          });
          break;
        }
        case 'confirmSameMeaning':
          after = confirmSameMeaning(after, edit.questionSetId, edit.questionId);
          break;
      }
    } catch (error) {
      if (error instanceof ResearchError) throw error;
      // A step met content an earlier step left broken, or an item of the wrong shape.
      const problem = researchProblem(after);
      throw problem
        ? new ResearchError(problem.element, problem.id, problem.reason)
        : new ResearchError('編集', '', `${edit.type} の形が正しくありません`);
    }
  }
  return { after, moves };
}
/**
 * Apply edits in order and check the result with rule K1. The one path for screens, imports,
 * proposals and headless use: it throws a named reason and changes nothing on any refusal.
 */
export function applyResearchEdits(
  content: ResearchContent,
  edits: readonly ResearchEdit[],
): AppliedResearchEdits {
  const applied = stageResearchEdits(content, edits);
  assertResearchContent(applied.after);
  return applied;
}

/** The message of a command prepared before the content changed. Hosts show their own words. */
export const staleEdit = 'stale-edit';
const commandFor = (
  content: ResearchContent,
  after: ResearchContent,
): EditorCommand<ResearchContent> => {
  const base = canonicalJson(content),
    result = clone(after);
  return withCommandReads(
    immutableCommand<ResearchContent>('research.edits', 'Edit research', (live) => {
      if (canonicalJson(live) !== base) throw new Error(staleEdit);
      return clone(result);
    }),
    { content: ['*'] },
  );
};
/** One command for `research.edits` operations, whose Host also runs K3 on the whole proposal. */
export const buildResearchEdit = (
  content: ResearchContent,
  edits: readonly ResearchEdit[],
): EditorCommand<ResearchContent> => commandFor(content, applyResearchEdits(content, edits).after);

export interface PreparedResearchEdit extends AppliedResearchEdits {
  command: EditorCommand<ResearchContent>;
}
/** One edit of a screen or import, checked with K1 to K3, or a ResearchError with the reason. */
export function prepareResearchEdit(
  content: ResearchContent,
  edits: readonly ResearchEdit[],
): PreparedResearchEdit {
  const { after, moves } = applyResearchEdits(content, edits);
  const [problem] = researchTransitionProblems(content, after);
  if (problem) throw new ResearchError('編集', '', problem);
  return { command: commandFor(content, after), moves, after };
}
