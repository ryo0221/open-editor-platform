import {
  editBatchOperations,
  editBatchRequest,
  entriesDiff,
  type DiffEntry,
  type KindOperations,
} from '@editor-platform/artifact-kinds/operations';
import type { EditorCommand } from '@editor-platform/editor-core';
import { prepareKpiEdit, type KpiContent } from '@editor-platform/kpi-tree-core';
import { createKpiSample, createKpiUnitSample } from './sample';

/**
 * KPIツリー operations (docs/agent-operations-design.md K3, O3c): the model's own edit batch
 * (`prepareKpiEdit`: put / remove one item of a collection) as one operation. The model checks
 * every edit (immutable definitions, identities); the Host passes retained versions at save.
 */
const KPI_EDITS = 'kpi.edits';
const collections = [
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
] as const;

function kpiEntries(content: KpiContent): DiffEntry[] {
  return [
    {
      id: '',
      label: 'KPIツリー',
      properties: {
        calendar: content.calendar,
        // Order matters (the first scenario is the one shown first), so it is reviewed too.
        order: Object.fromEntries(
          collections.map((collection) => [
            collection,
            (content[collection] as Array<Record<string, unknown>>).map((item) =>
              String(collection === 'coverages' ? item.key : item.id),
            ),
          ]),
        ),
      },
    },
    ...collections.flatMap((collection) =>
      (content[collection] as Array<Record<string, unknown>>).map((item) => {
        const id = String(collection === 'coverages' ? item.key : item.id);
        const { id: _id, ...properties } = item;
        return {
          id: `${collection}:${id}`,
          label: typeof item.name === 'string' ? item.name : `${collection} ${id}`,
          properties,
        };
      }),
    ),
  ];
}
export const kpiProposalDiff = entriesDiff('kpi-tree', kpiEntries);

/** Add (or remove) "(agent)" at the end of the selected (or first) metric's description. */
function example(content: KpiContent, selected: readonly string[]) {
  const metric =
    content.metrics.find((m) => selected.includes(m.id) || selected.includes(`metrics:${m.id}`)) ??
    content.metrics[0];
  if (!metric) return undefined;
  const mark = ' (agent)';
  const description = metric.description.endsWith(mark)
    ? metric.description.slice(0, -mark.length)
    : metric.description + mark;
  return {
    summary: `${metric.name}の説明を書き換える`,
    operations: [
      editBatchRequest(KPI_EDITS, [
        { type: 'put', collection: 'metrics', item: { ...metric, description } },
      ]),
    ],
  };
}

export const kpiOperations: KindOperations<KpiContent> = {
  ...editBatchOperations<KpiContent>(
    KPI_EDITS,
    "Edit the KPI tree (the model's put/remove batch as JSON)",
    (content, edits) => prepareKpiEdit(content, edits) as EditorCommand<KpiContent>,
  ),
  review: kpiProposalDiff,
  conformance: {
    content: createKpiSample,
    unitContent: createKpiUnitSample,
    operationsFor: (content) => example(content, [])?.operations ?? [],
    outside: {
      exempt: 'KPIツリー offers no content.patch; every change goes through its edit batch',
    },
    example,
  },
};
