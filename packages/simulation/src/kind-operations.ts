import {
  editBatchRequest,
  typedEditOperations,
  type KindOperations,
} from '@editor-platform/artifact-kinds/operations';
import {
  applySimulationOperation,
  simulationFixture,
  type SimulationDocument,
  type SimulationOperation,
} from '@editor-platform/simulation-core';

/**
 * Simulation operations (docs/agent-operations-design.md K3, O4): the model's typed operations
 * (`applySimulationOperation`, validated after each) as one batch, limited to what exists:
 * names, materials, bonds, masses, welds, seals, loads, constraints and studies replaced or
 * removed by ID, body materials, idealisation and sheet thickness, mesh settings and overrides.
 * Adding items, the source CAD version, the preparation and run records stay with people.
 */
const SIMULATION_EDITS = 'simulation.edits';
export const SIMULATION_AGENT_TYPES: readonly SimulationOperation['type'][] = [
  'renameDocument',
  'rename',
  'updateMaterial',
  'removeMaterial',
  'setBodyMaterial',
  'updateBond',
  'removeBond',
  'updateMass',
  'removeMass',
  'updateSpotWeld',
  'removeSpotWeld',
  'updateSeal',
  'removeSeal',
  'setBodyIdealisation',
  'setSheetThickness',
  'updateLoad',
  'removeLoad',
  'updateConstraint',
  'removeConstraint',
  'setMeshSettings',
  'updateStudy',
  'removeStudy',
  'setOverride',
  'clearOverrides',
];

/** Double the selected (or first) force load. */
function example(content: SimulationDocument, selected: readonly string[]) {
  const forces = content.loads.filter((l) => l.kind === 'force');
  const load = forces.find((l) => selected.includes(l.id)) ?? forces[0];
  if (!load || load.kind !== 'force') return undefined;
  const op: SimulationOperation = {
    type: 'updateLoad',
    load: { ...load, force: [load.force[0] * 2, load.force[1] * 2, load.force[2] * 2] },
  };
  return {
    summary: `${load.name}を 2 倍にする`,
    operations: [editBatchRequest(SIMULATION_EDITS, [op])],
  };
}

export const simulationOperations: KindOperations<SimulationDocument> = {
  ...typedEditOperations<SimulationDocument, SimulationOperation>({
    id: SIMULATION_EDITS,
    title: "Change or remove existing simulation setup (the model's typed operations as JSON)",
    label: 'Agent simulation edit',
    types: SIMULATION_AGENT_TYPES,
    apply: applySimulationOperation,
  }),
  conformance: {
    content: () => simulationFixture().doc,
    operationsFor: (content) => example(content, [])?.operations ?? [],
    // A run record is written by the solver, never proposed.
    outside: [editBatchRequest(SIMULATION_EDITS, [{ type: 'recordRun', run: {} }])],
    example,
  },
};
