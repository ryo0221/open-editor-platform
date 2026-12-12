import {
  diffEntry,
  editBatchOperations,
  editBatchRequest,
  entriesDiff,
  type DiffEntry,
  type KindOperations,
} from '@editor-platform/artifact-kinds/operations';
import {
  expenseProcessExample,
  prepareProcessEdit,
  type ProcessContent,
} from '@editor-platform/business-process-core';
import type { EditorCommand } from '@editor-platform/editor-core';

/**
 * 業務プロセス operations (docs/agent-operations-design.md K3, O3c): the model's own edit batch
 * (`prepareProcessEdit`: putVariant, putComparison, remove…) as one operation. Every edit is checked
 * by the model; the Host still passes retained versions for comparison history at save.
 */
const PROCESS_EDITS = 'process.edits';

function processEntries(content: ProcessContent): DiffEntry[] {
  return [
    {
      id: '',
      label: '業務プロセス',
      properties: {
        money: content.money,
        retiredIds: content.retiredIds,
        order: [content.variants, content.comparisons].map((items) => items.map(({ id }) => id)),
      },
    },
    ...content.variants.flatMap((variant) => [
      diffEntry(variant.title, {
        id: variant.id,
        title: variant.title,
        ...(variant.derivedFrom ? { derivedFrom: variant.derivedFrom } : {}),
        order: [variant.lanes, variant.nodes, variant.edges, variant.routes].map((items) =>
          items.map(({ id }) => id),
        ),
      }),
      ...variant.lanes.map((lane) => diffEntry(lane.title, lane)),
      ...variant.nodes.map((node) => diffEntry(node.title, node)),
      ...variant.edges.map((edge) => diffEntry('接続', edge)),
      ...variant.routes.map((route) => diffEntry('経路', route)),
    ]),
    ...content.comparisons.map((comparison) => diffEntry('比較', comparison)),
  ];
}
export const processProposalDiff = entriesDiff('business-process', processEntries);

/** Set the selected (or first) activity's elapsed minutes to 8 (or 9 when it is 8). */
function example(content: ProcessContent, selected: readonly string[]) {
  const variant =
    content.variants.find((item) =>
      item.nodes.some((node) => selected.includes(node.id) && node.activity),
    ) ?? content.variants.find((item) => item.nodes.some((node) => node.activity));
  const node =
    variant?.nodes.find((item) => selected.includes(item.id) && item.activity) ??
    variant?.nodes.find((item) => item.activity);
  if (!variant || !node?.activity) return undefined;
  const elapsedMinutes = {
    state: 'estimated' as const,
    decimal:
      'decimal' in node.activity.elapsedMinutes && node.activity.elapsedMinutes.decimal === '8'
        ? '9'
        : '8',
  };
  const activity = { ...node.activity, elapsedMinutes };
  return {
    summary: `${node.title}の経過時間を${elapsedMinutes.decimal}分として試算する`,
    operations: [
      editBatchRequest(PROCESS_EDITS, [
        {
          type: 'putVariant',
          variant: {
            ...variant,
            nodes: variant.nodes.map((item) =>
              item.id === node.id ? { ...node, activity } : item,
            ),
          },
        },
      ]),
    ],
  };
}

export const processOperations: KindOperations<ProcessContent> = {
  ...editBatchOperations<ProcessContent>(
    PROCESS_EDITS,
    "Edit the business process (the model's edit batch as JSON)",
    (content, edits) => prepareProcessEdit(content, edits) as EditorCommand<ProcessContent>,
  ),
  review: processProposalDiff,
  conformance: {
    content: expenseProcessExample,
    operationsFor: (content) => example(content, [])?.operations ?? [],
    outside: {
      exempt: '業務プロセス offers no content.patch; every change goes through its edit batch',
    },
    example,
  },
};
