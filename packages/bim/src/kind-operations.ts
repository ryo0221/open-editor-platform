import {
  editBatchRequest,
  typedEditOperations,
  type KindOperations,
} from '@editor-platform/artifact-kinds/operations';
import {
  applyBimOperation,
  assertBimOperation,
  bimCollections,
  f31BoxBuilding,
  type BimDocument,
  type BimOperation,
} from '@editor-platform/bim-core';

/**
 * Building operations (docs/agent-operations-design.md K3, O4): the model's typed operations
 * (`applyBimOperation`, validated after each) as one batch, limited to what exists: replacing an
 * entity by ID (it keeps its kind), deleting, and the people's height. Inserting new entities,
 * the project record, cameras and texture assets stay with people.
 */
const BIM_EDITS = 'bim.edits';
export const BIM_AGENT_TYPES: readonly BimOperation['type'][] = [
  'update',
  'delete',
  'setInhabitantHeight',
];

/** Raise the selected (or highest) level by 100 mm. */
function example(content: BimDocument, selected: readonly string[]) {
  const levels = [...content.levels].sort((a, b) => b.elevationMm - a.elevationMm);
  const level = levels.find((l) => selected.includes(l.id)) ?? levels[0];
  if (!level) return undefined;
  const op: BimOperation = {
    type: 'update',
    collection: 'levels',
    entity: { ...level, elevationMm: level.elevationMm + 100 },
  };
  return {
    summary: `${level.name}を 100 mm 上げる`,
    operations: [editBatchRequest(BIM_EDITS, [op])],
  };
}

export const bimOperations: KindOperations<BimDocument> = {
  ...typedEditOperations<BimDocument, BimOperation>({
    id: BIM_EDITS,
    title: "Change or delete existing building entities (the model's typed operations as JSON)",
    label: 'Agent building edit',
    types: BIM_AGENT_TYPES,
    apply: applyBimOperation,
    check: (edit) => {
      try {
        assertBimOperation(edit);
      } catch {
        return (
          'not a building operation of its declared shape (collections: ' +
          bimCollections.join(', ') +
          ')'
        );
      }
      return edit.type === 'update' && edit.assets !== undefined
        ? 'an agent cannot add texture assets'
        : undefined;
    },
  }),
  conformance: {
    content: f31BoxBuilding,
    operationsFor: (content) => example(content, [])?.operations ?? [],
    // A type the kind does not open to agents.
    outside: [editBatchRequest(BIM_EDITS, [{ type: 'insert', entities: {} }])],
    example,
  },
};
