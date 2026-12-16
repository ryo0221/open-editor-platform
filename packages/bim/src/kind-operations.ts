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
    unitContent: bimUnitSample,
  },
};

/**
 * The per-unit display check's content (#225): the box building with a partition, two grid lines, a plan and
 * a section view and two property sets, members the box building leaves empty.
 */
export function bimUnitSample(): BimDocument {
  const doc = f31BoxBuilding();
  // A partition from the south wall to the north one, not joined yet (a new join's walls).
  const south = doc.elements.find((e) => e.id === 'w-south');
  if (south?.kind === 'wall')
    doc.elements.push({
      ...structuredClone(south),
      id: 'w-mid',
      start: { xy: [5000, 0] },
      end: { xy: [5000, 8000] },
    });
  doc.grids.push(
    { id: 'g-x1', label: 'X1', start: [0, -3000], end: [0, 9000] },
    { id: 'g-x2', label: 'X2', start: [7200, -3000], end: [7200, 9000] },
  );
  doc.views.push(
    {
      id: 'v-plan-1f',
      kind: 'plan',
      name: '1F plan',
      level: doc.levels[0].id,
      cutHeightMm: 1200,
      depthMm: 1200,
      scale: 100,
    },
    {
      id: 'v-section-a',
      kind: 'section',
      name: 'Section A',
      line: [
        [-1000, 3000],
        [9000, 3000],
      ],
      direction: 'left',
      depthMm: 10000,
      scale: 100,
    },
  );
  doc.propertySets.push(
    { id: 'ps-fire', name: 'Fire', properties: [{ name: 'Rating', type: 'string' }] },
    { id: 'ps-cost', name: 'Cost', properties: [{ name: 'Unit price', type: 'number' }] },
  );
  return doc;
}
