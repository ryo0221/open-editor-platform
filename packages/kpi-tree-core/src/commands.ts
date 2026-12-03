import { canonicalJson, clone, type ArtifactVersion } from '@editor-platform/artifact-core';
import {
  assertJson,
  CalculationError,
  identifier,
  record,
} from '@editor-platform/calculation-core';
import { immutableCommand, withCommandReads } from '@editor-platform/editor-core';
import { kpiSlotKey, type KpiContent } from './model';
import { assertKpiContent, kpiMeaning } from './validation';

type Collection = Exclude<keyof KpiContent, 'schemaVersion' | 'calendar'>;
type RetainedVersion = Pick<ArtifactVersion<unknown>, 'content'>;

const collections: readonly Collection[] = [
  'metrics',
  'definitions',
  'populations',
  'coverages',
  'equivalentDefinitions',
  'observations',
  'evidence',
  'displayLinks',
  'hypotheses',
  'initiativeLinks',
  'scenarios',
];

const immutableCollections = new Set<Collection>([
  'definitions',
  'populations',
  'coverages',
  'equivalentDefinitions',
  'evidence',
]);

export type KpiEdit =
  | {
      [K in Collection]: {
        type: 'put';
        collection: K;
        item: KpiContent[K][number];
      };
    }[Collection]
  | { type: 'remove'; collection: Collection; id: string };

function signatures(doc: KpiContent): Array<[string, string]> {
  const definitions = new Map(doc.definitions.map((definition) => [definition.id, definition]));
  return [
    [
      JSON.stringify(['calendar', doc.calendar.id]),
      canonicalJson({ grain: 'month', timezone: doc.calendar.timezone }),
    ],
    ...doc.metrics.map(({ id, activeDefinitionId, replacesMetricId }): [string, string] => [
      JSON.stringify(['metric', id]),
      canonicalJson({
        meaning: kpiMeaning(definitions.get(activeDefinitionId)!, definitions),
        replacesMetricId: replacesMetricId ?? null,
      }),
    ]),
    ...doc.scenarios.map(({ id, purpose, overrides }): [string, string] => [
      JSON.stringify(['scenario', id]),
      canonicalJson({
        purpose,
        calendarId: doc.calendar.id,
        timezone: doc.calendar.timezone,
        scope: [
          ...new Set(
            overrides.map(({ definitionId, coverageKey }) =>
              JSON.stringify([definitions.get(definitionId)!.metricId, coverageKey]),
            ),
          ),
        ].sort(),
      }),
    ]),
    ...doc.observations.map((observation): [string, string] => [
      JSON.stringify(['observation', observation.id]),
      canonicalJson({
        calendarId: doc.calendar.id,
        timezone: doc.calendar.timezone,
        slot: kpiSlotKey(observation),
      }),
    ]),
    ...[...immutableCollections].flatMap((key) =>
      doc[key].map((item): [string, string] => [
        JSON.stringify([key, 'key' in item ? item.key : item.id]),
        canonicalJson(item),
      ]),
    ),
  ];
}

function assertStableIdentities(current: KpiContent, history: readonly KpiContent[]) {
  const issued = new Map<string, string>();
  for (const doc of [...history, current]) {
    for (const [key, signature] of signatures(doc)) {
      const prior = issued.get(key);
      if (prior !== undefined && prior !== signature)
        throw new CalculationError('issued-id-meaning-change', key);
      issued.set(key, signature);
    }
  }
}

function validatedHistory(versions: readonly RetainedVersion[]): KpiContent[] {
  return versions.map(({ content }) => {
    assertKpiContent(content);
    return content;
  });
}

/** Use the Host's retained versions at save and restore, even after ordinary Undo. */
export function assertKpiHistory(candidate: unknown, versions: readonly RetainedVersion[]): void {
  assertKpiContent(candidate);
  assertStableIdentities(candidate, validatedHistory(versions));
}

export function prepareKpiEdit(
  snapshot: unknown,
  edits: unknown,
  versions: readonly RetainedVersion[] = [],
) {
  assertKpiContent(snapshot);
  assertJson(edits);
  if (!Array.isArray(edits) || !edits.length || edits.length > 64)
    throw new CalculationError('invalid-edit-batch');
  const next = clone(snapshot);
  for (const edit of edits as KpiEdit[]) {
    const type = edit?.type;
    if (type !== 'put' && type !== 'remove') throw new CalculationError('unknown-edit');
    record(edit, type === 'put' ? ['type', 'collection', 'item'] : ['type', 'collection', 'id']);
    if (!collections.includes(edit.collection)) throw new CalculationError('unknown-collection');
    const entries = next[edit.collection] as Array<{
      id?: string;
      key?: string;
    }>;
    const idField = edit.collection === 'coverages' ? 'key' : 'id';
    const item = type === 'put' ? (edit.item as { id?: string; key?: string }) : undefined;
    const id = type === 'remove' ? edit.id : item?.[idField];
    identifier(id);
    const index = entries.findIndex((entry) => entry[idField] === id);
    if (type === 'remove') {
      if (index === -1) throw new CalculationError('missing-id', id);
      entries.splice(index, 1);
    } else if (index === -1) {
      entries.push(clone(edit.item));
    } else {
      entries[index] = clone(edit.item);
    }
  }
  assertKpiContent(next);
  assertStableIdentities(next, [...validatedHistory(versions), snapshot]);
  const base = canonicalJson(snapshot);
  return withCommandReads(
    immutableCommand<KpiContent>('kpi-tree.edit', 'Edit KPI tree', (live) => {
      if (canonicalJson(live) !== base) throw new CalculationError('stale-edit');
      return clone(next);
    }),
    { content: ['*'] },
  );
}
