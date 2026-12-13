import {
  editBatchRequest,
  replaceOnly,
  typedEditOperations,
  type KindOperations,
} from '@editor-platform/artifact-kinds/operations';
import {
  applyFactoryOperation,
  f170SmallLine,
  type FactoryDocument,
  type FactoryOperation,
} from '@editor-platform/factory-core';

/**
 * Factory operations (docs/agent-operations-design.md K3, O4): the model's typed operations
 * (`applyFactoryOperation`, validated after each) as one batch, limited to what exists:
 * replacing products, objects, links, calendars, worker pools and fleets by an existing ID,
 * removing them, and the run and experiment settings. New items, the transport paths, the PLC
 * control and the Building reference stay with people.
 */
const FACTORY_EDITS = 'factory.edits';
export const FACTORY_AGENT_TYPES: readonly FactoryOperation['type'][] = [
  'renameDocument',
  'putProduct',
  'removeProduct',
  'putObject',
  'removeObject',
  'putLink',
  'removeLink',
  'putCalendar',
  'removeCalendar',
  'putWorkerPool',
  'removeWorkerPool',
  'putFleet',
  'removeFleet',
  'setRun',
  'setExperiment',
];

/** Add one place to the selected (or first) buffer. */
function example(content: FactoryDocument, selected: readonly string[]) {
  const buffers = content.objects.filter((o) => o.kind === 'buffer');
  const buffer = buffers.find((o) => selected.includes(o.id)) ?? buffers[0];
  if (!buffer || buffer.kind !== 'buffer') return undefined;
  const op: FactoryOperation = {
    type: 'putObject',
    object: { ...buffer, capacity: buffer.capacity + 1 },
  };
  return {
    summary: `${buffer.name}の容量を 1 増やす`,
    operations: [editBatchRequest(FACTORY_EDITS, [op])],
  };
}

export const factoryOperations: KindOperations<FactoryDocument> = {
  ...typedEditOperations<FactoryDocument, FactoryOperation>({
    id: FACTORY_EDITS,
    title:
      "Change or remove existing factory items and the run (the model's typed operations as JSON)",
    label: 'Agent factory edit',
    types: FACTORY_AGENT_TYPES,
    apply: applyFactoryOperation,
    check: replaceOnly<FactoryDocument>({
      putProduct: ['product', (c) => c.products],
      putObject: ['object', (c) => c.objects],
      putLink: ['link', (c) => c.links],
      putCalendar: ['calendar', (c) => c.calendars],
      putWorkerPool: ['pool', (c) => c.workerPools],
      putFleet: ['fleet', (c) => c.fleets],
    }),
  }),
  conformance: {
    content: f170SmallLine,
    operationsFor: (content) => example(content, [])?.operations ?? [],
    // The transport paths are drawn by people.
    outside: [editBatchRequest(FACTORY_EDITS, [{ type: 'setPaths', paths: null }])],
    example,
  },
};
