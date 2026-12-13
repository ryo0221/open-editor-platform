import {
  editBatchRequest,
  typedEditOperations,
  type KindOperations,
} from '@editor-platform/artifact-kinds/operations';
import {
  applySchematicOperation,
  schematicLedExample,
  type SchematicDocument,
  type SchematicOperation,
} from '@editor-platform/schematic-core';

/**
 * Schematic operations (docs/agent-operations-design.md K3, O4): the model's typed operations
 * (`applySchematicOperation`, validated after each) as one batch, limited to replacing,
 * deleting and moving what exists (a move never changes which pins connect). Inserting parts or
 * wires and the sheet stay with people.
 */
const SCHEMATIC_EDITS = 'schematic.edits';
export const SCHEMATIC_AGENT_TYPES: readonly SchematicOperation['type'][] = [
  'update',
  'delete',
  'move',
];

/** Add (or remove) "(agent)" at the end of the selected (or first) part's value. */
function example(content: SchematicDocument, selected: readonly string[]) {
  const part = content.parts.find((p) => selected.includes(p.id)) ?? content.parts[0];
  if (!part) return undefined;
  const mark = ' (agent)';
  const value = part.value.endsWith(mark) ? part.value.slice(0, -mark.length) : part.value + mark;
  const op: SchematicOperation = {
    type: 'update',
    collection: 'parts',
    entity: { ...part, value },
  };
  return {
    summary: `${part.ref}の値を書き換える`,
    operations: [editBatchRequest(SCHEMATIC_EDITS, [op])],
  };
}

export const schematicOperations: KindOperations<SchematicDocument> = {
  ...typedEditOperations<SchematicDocument, SchematicOperation>({
    id: SCHEMATIC_EDITS,
    title: "Change, move or delete existing schematic items (the model's typed operations as JSON)",
    label: 'Agent schematic edit',
    types: SCHEMATIC_AGENT_TYPES,
    apply: applySchematicOperation,
  }),
  conformance: {
    content: schematicLedExample,
    operationsFor: (content) => example(content, [])?.operations ?? [],
    // A type the kind does not open to agents.
    outside: [editBatchRequest(SCHEMATIC_EDITS, [{ type: 'insert', entities: {} }])],
    example,
  },
};
