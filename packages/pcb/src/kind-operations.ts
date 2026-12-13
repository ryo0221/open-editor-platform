import {
  editBatchRequest,
  typedEditOperations,
  type KindOperations,
} from '@editor-platform/artifact-kinds/operations';
import {
  applyPcbOperation,
  f76HatBoard,
  type PcbDocument,
  type PcbOperation,
} from '@editor-platform/pcb-core';

/**
 * Circuit board operations (docs/agent-operations-design.md K3, O4): the model's typed
 * operations (`applyPcbOperation`, validated after each) as one batch, limited to replacing or
 * deleting entities that exist. Inserting entities, the board and the net list stay with people.
 */
const PCB_EDITS = 'pcb.edits';
export const PCB_AGENT_TYPES: readonly PcbOperation['type'][] = ['update', 'updateMany', 'delete'];

/** Move the selected (or first) unlocked component 1 mm to the right. */
function example(content: PcbDocument, selected: readonly string[]) {
  const free = content.components.filter((c) => !c.locked);
  const component = free.find((c) => selected.includes(c.id)) ?? free[0];
  if (!component) return undefined;
  const op: PcbOperation = {
    type: 'update',
    collection: 'components',
    entity: { ...component, at: [component.at[0] + 1, component.at[1]] },
  };
  return {
    summary: `${component.ref}を 1 mm 右へ動かす`,
    operations: [editBatchRequest(PCB_EDITS, [op])],
  };
}

export const pcbOperations: KindOperations<PcbDocument> = {
  ...typedEditOperations<PcbDocument, PcbOperation>({
    id: PCB_EDITS,
    title: "Change or delete existing board entities (the model's typed operations as JSON)",
    label: 'Agent board edit',
    types: PCB_AGENT_TYPES,
    apply: applyPcbOperation,
  }),
  conformance: {
    content: f76HatBoard,
    operationsFor: (content) => example(content, [])?.operations ?? [],
    // A type the kind does not open to agents.
    outside: [editBatchRequest(PCB_EDITS, [{ type: 'setNets', nets: [] }])],
    example,
  },
};
