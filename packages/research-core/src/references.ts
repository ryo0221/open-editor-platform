import { ResearchError, collectionLabels, researchCollections } from './model';
import type {
  AttributeFilter,
  Journey,
  ResearchCollection,
  ResearchContent,
  ResearchItem,
} from './model';

// The reference columns of the entity table (design §5.3) and rule K4: every listing, rewrite and
// removal of references is driven by this table and nothing else.

/** What a reference points to: a top-level element, or a definition held inside another element. */
export type ReferenceTarget = ResearchCollection | 'hypotheses' | 'attributes' | 'lineages';
/** What happens to the referring element when the element it points to is removed. */
export type OnDelete = 'refuse' | 'cascade' | 'detach';
export interface ReferenceColumn<C extends ResearchCollection = ResearchCollection> {
  from: C;
  /** Dotted field path, used in tests and messages. */
  field: string;
  to: ReferenceTarget;
  onDelete: OnDelete;
  /** Replaces a refusal when the person asks to remove the element and its references. */
  onDetach?: 'cascade' | 'detach';
  /** Map each ID; `undefined` drops it. Returns the same item when nothing changed. */
  map(item: ResearchItem<C>, change: (id: string) => string | undefined): ResearchItem<C>;
}

type Change = (id: string) => string | undefined;
function mapIds(ids: string[], change: Change): string[] {
  let changed = false;
  const next: string[] = [];
  for (const id of ids) {
    const value = change(id);
    if (value !== id) changed = true;
    if (value !== undefined && (!changed || !next.includes(value))) next.push(value);
  }
  return changed ? next : ids;
}
function mapItems<T>(items: T[], change: (item: T) => T): T[] {
  let changed = false;
  const next = items.map((item) => {
    const value = change(item);
    if (value !== item) changed = true;
    return value;
  });
  return changed ? next : items;
}
const withField = <T extends object, K extends keyof T>(item: T, key: K, value: T[K]): T =>
  value === item[key] ? item : { ...item, [key]: value };
const without = <T extends object>(item: T, key: keyof T): T => {
  const next = { ...item };
  delete next[key];
  return next;
};
const single =
  <T extends object>(key: keyof T) =>
  (item: T, change: Change): T => {
    const id = item[key] as string | undefined;
    if (id === undefined) return item;
    const next = change(id);
    return next === undefined ? without(item, key) : withField(item, key, next as T[keyof T]);
  };
const many =
  <T extends object>(key: keyof T) =>
  (item: T, change: Change): T =>
    withField(item, key, mapIds(item[key] as string[], change) as T[keyof T]);
const within =
  <T extends object, K extends keyof T>(key: K, map: (child: never, change: Change) => unknown) =>
  (item: T, change: Change): T =>
    withField(
      item,
      key,
      mapItems(item[key] as unknown[], (child) => map(child as never, change)) as T[K],
    );
const filterAttributes = <T extends object>(key: keyof T) =>
  within<T, keyof T>(key, single<AttributeFilter>('attribute') as never);

const column = <C extends ResearchCollection>(
  from: C,
  field: string,
  to: ReferenceTarget,
  onDelete: OnDelete,
  map: ReferenceColumn<C>['map'],
  onDetach?: 'cascade' | 'detach',
): ReferenceColumn => ({ from, field, to, onDelete, map, onDetach }) as unknown as ReferenceColumn;

type Item<C extends ResearchCollection> = ResearchItem<C>;
const evidenceSource =
  (key: 'transcriptId' | 'responseId') =>
  (item: Item<'evidence'>, change: Change): Item<'evidence'> => {
    const source = item.source as unknown as Record<string, string>;
    return source[key] === undefined
      ? item
      : withField(item, 'source', single<Record<string, string>>(key)(source, change) as never);
  };

export const referenceColumns: readonly ReferenceColumn[] = [
  column(
    'questionSets',
    'supersedesId',
    'questionSets',
    'refuse',
    single<Item<'questionSets'>>('supersedesId'),
  ),
  column(
    'questionSets',
    'questions.hypothesisIds',
    'hypotheses',
    'refuse',
    within('questions', many<{ hypothesisIds: string[] }>('hypothesisIds')),
  ),
  column('participants', 'attributes', 'attributes', 'refuse', (item, change) => {
    let changed = false;
    const entries = Object.entries(item.attributes).flatMap(([key, value]) => {
      const next = change(key);
      if (next !== key) changed = true;
      return next === undefined ? [] : [[next, value]];
    });
    return changed ? { ...item, attributes: Object.fromEntries(entries) } : item;
  }),
  column(
    'responses',
    'participantId',
    'participants',
    'refuse',
    single<Item<'responses'>>('participantId'),
  ),
  column(
    'responses',
    'questionSetId',
    'questionSets',
    'refuse',
    single<Item<'responses'>>('questionSetId'),
  ),
  column(
    'exclusions',
    'responseId',
    'responses',
    'cascade',
    single<Item<'exclusions'>>('responseId'),
  ),
  column(
    'interviews',
    'participantId',
    'participants',
    'refuse',
    single<Item<'interviews'>>('participantId'),
  ),
  column(
    'interviews',
    'questionSetId',
    'questionSets',
    'refuse',
    single<Item<'interviews'>>('questionSetId'),
  ),
  column(
    'transcripts',
    'interviewId',
    'interviews',
    'cascade',
    single<Item<'transcripts'>>('interviewId'),
  ),
  column(
    'transcripts',
    'supersedesId',
    'transcripts',
    'cascade',
    single<Item<'transcripts'>>('supersedesId'),
  ),
  column(
    'evidence',
    'source.transcriptId',
    'transcripts',
    'refuse',
    evidenceSource('transcriptId'),
  ),
  column('evidence', 'source.responseId', 'responses', 'refuse', evidenceSource('responseId')),
  column('evidence', 'codeIds', 'codes', 'detach', many<Item<'evidence'>>('codeIds')),
  column(
    'themes',
    'questionLineageIds',
    'lineages',
    'refuse',
    many<Item<'themes'>>('questionLineageIds'),
  ),
  column(
    'placements',
    'evidenceId',
    'evidence',
    'refuse',
    single<Item<'placements'>>('evidenceId'),
    'cascade',
  ),
  column('placements', 'themeId', 'themes', 'cascade', single<Item<'placements'>>('themeId')),
  column(
    'findings',
    'supportIds',
    'evidence',
    'refuse',
    many<Item<'findings'>>('supportIds'),
    'detach',
  ),
  column(
    'findings',
    'counterIds',
    'evidence',
    'refuse',
    many<Item<'findings'>>('counterIds'),
    'detach',
  ),
  column('findings', 'themeIds', 'themes', 'refuse', many<Item<'findings'>>('themeIds')),
  column('findings', 'viewIds', 'namedViews', 'refuse', many<Item<'findings'>>('viewIds')),
  column('journeys', 'personaId', 'personas', 'refuse', single<Item<'journeys'>>('personaId')),
  column(
    'journeys',
    'entries.evidenceIds',
    'evidence',
    'refuse',
    within('entries', many<{ evidenceIds: string[] }>('evidenceIds')),
    'detach',
  ),
  column(
    'personas',
    'criteria.attribute',
    'attributes',
    'refuse',
    filterAttributes<Item<'personas'>>('criteria'),
  ),
  column(
    'personas',
    'claims.evidenceIds',
    'evidence',
    'refuse',
    within('claims', many<{ evidenceIds: string[] }>('evidenceIds')),
    'detach',
  ),
  column('actions', 'findingIds', 'findings', 'refuse', many<Item<'actions'>>('findingIds')),
  column('namedViews', 'lineageId', 'lineages', 'refuse', single<Item<'namedViews'>>('lineageId')),
  column(
    'namedViews',
    'questionSetIds',
    'questionSets',
    'refuse',
    many<Item<'namedViews'>>('questionSetIds'),
  ),
  column(
    'namedViews',
    'filters.attribute',
    'attributes',
    'refuse',
    filterAttributes<Item<'namedViews'>>('filters'),
  ),
  column('namedViews', 'crossBy.attribute', 'attributes', 'refuse', (item, change) =>
    item.crossBy?.attribute === undefined
      ? item
      : withField(
          item,
          'crossBy',
          single<{ attribute: string }>('attribute')(item.crossBy, change),
        ),
  ),
  column('namedViews', 'crossBy.lineageId', 'lineages', 'refuse', (item, change) =>
    item.crossBy?.lineageId === undefined
      ? item
      : withField(
          item,
          'crossBy',
          single<{ lineageId: string }>('lineageId')(item.crossBy, change),
        ),
  ),
];

/** Every ID that `item` holds in one reference column. */
export function columnIds(column: ReferenceColumn, item: ResearchItem): string[] {
  const ids: string[] = [];
  column.map(item, (id) => {
    ids.push(id);
    return id;
  });
  return ids;
}
const itemsOf = (content: ResearchContent, collection: ResearchCollection) =>
  content[collection] as ResearchItem[];

export interface ResearchReference {
  collection: ResearchCollection;
  id: string;
  field: string;
}
/** Every element that points to the target, in the order of the entity table. */
export function referencesTo(
  content: ResearchContent,
  target: ReferenceTarget,
  id: string,
): ResearchReference[] {
  return referenceColumns
    .filter((column) => column.to === target)
    .flatMap((column) =>
      itemsOf(content, column.from)
        .filter((item) => columnIds(column, item).includes(id))
        .map((item) => ({ collection: column.from, id: item.id, field: column.field })),
    );
}
const referenceText = (references: readonly ResearchReference[]) => {
  const names = [...new Set(references.map((r) => `${collectionLabels[r.collection]} ${r.id}`))];
  return names.length > 10
    ? `${names.slice(0, 10).join('、')} ほか${names.length - 10}件`
    : names.join('、');
};

/** Point every reference to `from` at `to` instead. Repeated IDs in one list become one. */
export function rewriteReferences(
  content: ResearchContent,
  target: ReferenceTarget,
  from: string,
  to: string,
): ResearchContent {
  let next = content;
  for (const column of referenceColumns)
    if (column.to === target)
      next = withField(
        next,
        column.from,
        mapItems(itemsOf(next, column.from), (item) =>
          column.map(item, (id) => (id === from ? to : id)),
        ) as never,
      );
  return next;
}

const lineagesOf = (content: ResearchContent) =>
  new Set(content.questionSets.flatMap((set) => set.questions.map((q) => q.lineageId)));

/** Remove one element under the entity table's rules, or throw with every element that needs it. */
export function removeEntity(
  content: ResearchContent,
  collection: ResearchCollection,
  id: string,
  options: { detach?: boolean } = {},
): ResearchContent {
  const removed = new Map<ResearchCollection, Set<string>>(
    researchCollections.map((key) => [key, new Set<string>()]),
  );
  if (!itemsOf(content, collection).some((item) => item.id === id))
    throw new ResearchError(collectionLabels[collection], id, '見つかりません');
  const queue: [ResearchCollection, string][] = [[collection, id]];
  removed.get(collection)!.add(id);
  const refused: ResearchReference[] = [];
  const detached = new Set<ReferenceColumn>();
  for (let next = queue.shift(); next; next = queue.shift()) {
    const [target, targetId] = next;
    for (const column of referenceColumns) {
      if (column.to !== target) continue;
      const rule = (options.detach && column.onDetach) || column.onDelete;
      for (const item of itemsOf(content, column.from)) {
        if (!columnIds(column, item).includes(targetId)) continue;
        if (rule === 'refuse')
          refused.push({ collection: column.from, id: item.id, field: column.field });
        else if (rule === 'detach') detached.add(column);
        else if (!removed.get(column.from)!.has(item.id)) {
          removed.get(column.from)!.add(item.id);
          queue.push([column.from, item.id]);
        }
      }
    }
  }
  let next = content;
  for (const [key, ids] of removed)
    if (ids.size) next = { ...next, [key]: itemsOf(next, key).filter((item) => !ids.has(item.id)) };
  for (const column of detached) {
    const gone = removed.get(column.to as ResearchCollection)!;
    next = withField(
      next,
      column.from,
      mapItems(itemsOf(next, column.from), (item) =>
        column.map(item, (value) => (gone.has(value) ? undefined : value)),
      ) as never,
    );
  }
  // A lineage lives in the questions of the removed questionnaires.
  if (removed.get('questionSets')!.size) {
    const kept = lineagesOf(next);
    for (const lineage of lineagesOf(content))
      if (!kept.has(lineage)) refused.push(...referencesTo(next, 'lineages', lineage));
  }
  const blocking = refused.filter((r) => !removed.get(r.collection)!.has(r.id));
  if (blocking.length)
    throw new ResearchError(
      collectionLabels[collection],
      id,
      `参照されているため削除できません（${referenceText(blocking)}）`,
    );
  return next;
}

/** A journey without one stage and the entries in it (the nested row of the entity table). */
export const removeStage = (journey: Journey, stageId: string): Journey => ({
  ...journey,
  stages: journey.stages.filter((stage) => stage.id !== stageId),
  entries: journey.entries.filter((entry) => entry.stageId !== stageId),
});
