import {
  editBatchRequest,
  typedEditOperations,
  type KindOperations,
} from '@editor-platform/artifact-kinds/operations';
import {
  applyPcbOperation,
  assertPcbOperation,
  f76HatBoard,
  type PcbComponent,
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

/**
 * The ordinary editor keeps a locked component where it is (no move, rotate, side change or
 * delete) and changes the lock only through its own toggle; the agent path keeps the same.
 */
function lockProblem(edit: PcbOperation & Record<string, unknown>, content: PcbDocument) {
  try {
    assertPcbOperation(edit);
  } catch {
    return 'not a board operation of its declared shape';
  }
  const locked = new Map(content.components.filter((c) => c.locked).map((c) => [c.id, c]));
  const placed = (c: PcbComponent) => JSON.stringify([c.at, c.rotationDeg, c.side, c.locked]);
  const touched =
    edit.type === 'delete'
      ? edit.ids.filter((id) => locked.has(id))
      : (edit.type === 'update' || edit.type === 'updateMany') && edit.collection === 'components'
        ? (edit.type === 'update' ? [edit.entity] : edit.entities)
            .map((e) => e as PcbComponent)
            .filter((e) => locked.has(e.id) && placed(e) !== placed(locked.get(e.id)!))
            .map((e) => e.id)
        : [];
  return touched.length ? `component ${touched[0]} is locked` : undefined;
}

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
    check: lockProblem,
  }),
  conformance: {
    content: f76HatBoard,
    operationsFor: (content) => example(content, [])?.operations ?? [],
    // A type the kind does not open to agents.
    outside: [editBatchRequest(PCB_EDITS, [{ type: 'setNets', nets: [] }])],
    example,
  },
};
