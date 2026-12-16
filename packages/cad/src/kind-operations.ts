import {
  editBatchRequest,
  typedEditOperations,
  type KindOperations,
} from '@editor-platform/artifact-kinds/operations';
import {
  applyCadOperation,
  f02Plate,
  f11Sketch,
  identityQuaternion,
  position,
  r2bJoints,
  type CadDocument,
  type CadKernelProfile,
  type CadOperation,
} from '@editor-platform/cad-core';

/**
 * 3D CAD operations (docs/agent-operations-design.md K3, O4): the model's own typed operations
 * (`applyCadOperation`, validated after each) as one batch, limited to changing what exists:
 * parameters, feature arguments, body placement, names, appearance and mass, and deleting or
 * duplicating closures. New features, sketches, Booleans and imports stay with people.
 */
const CAD_EDITS = 'cad.edits';
export const CAD_AGENT_TYPES: readonly CadOperation['type'][] = [
  'setParameter',
  'updateFeature',
  'transformBody',
  'rename',
  'setAppearance',
  'setBodyMass',
  'deleteClosure',
  'duplicateClosure',
];

/** Types that can move joint children or change what joints read. */
const SHAPE_TYPES: readonly string[] = [
  'setParameter',
  'updateFeature',
  'transformBody',
  'deleteClosure',
  'duplicateClosure',
];

/** Add 1 mm (or 1) to the selected (or first) parameter with a literal value. */
function example(content: CadDocument, selected: readonly string[]) {
  const literal = content.parameters.filter((p) => typeof p.value === 'number');
  const parameter = literal.find((p) => selected.includes(p.id)) ?? literal[0];
  if (!parameter) return undefined;
  const op: CadOperation = {
    type: 'setParameter',
    parameterId: parameter.id,
    value: (parameter.value as number) + 1,
  };
  return {
    summary: `${parameter.name}を 1 増やす`,
    operations: [editBatchRequest(CAD_EDITS, [op])],
  };
}

/** The Host names its kernel build, which the conformance sample carries. */
export const cadOperations = (
  kernel: Pick<CadKernelProfile, 'id' | 'buildHash'>,
): KindOperations<CadDocument> => ({
  ...typedEditOperations<CadDocument, CadOperation>({
    id: CAD_EDITS,
    title:
      "Change existing CAD parameters, features and bodies (the model's typed operations as JSON)",
    label: 'Agent CAD edit',
    types: CAD_AGENT_TYPES,
    apply: applyCadOperation,
    check: (edit, content) =>
      edit.type === 'setAppearance' && edit.assets !== undefined
        ? 'an agent cannot add texture assets'
        : content.joints.length && SHAPE_TYPES.includes(edit.type)
          ? // Joint poses are solved by the Host's coordinator with the kernel, which this path
            // does not run: an assembly with joints keeps its shape edits with people for now.
            `${edit.type} in an assembly with joints needs the joint poses solved; not open to agents yet`
          : undefined,
  }),
  conformance: {
    content: () => {
      const doc = f02Plate();
      return {
        ...doc,
        kernelProfile: { ...doc.kernelProfile, id: kernel.id, buildHash: kernel.buildHash },
      };
    },
    operationsFor: (content) => example(content, [])?.operations ?? [],
    // A type the kind does not open to agents.
    outside: [editBatchRequest(CAD_EDITS, [{ type: 'insertFeatures', features: [] }])],
    example,
    unitContent: () => cadUnitSample(kernel),
  },
});

/**
 * The per-unit display check's content (#225): the R2b assembly (parts, placed parts, joints
 * of each type) with two sketches and two named views, members the plate sample leaves empty.
 */
export function cadUnitSample(kernel: Pick<CadKernelProfile, 'id' | 'buildHash'>): CadDocument {
  const sketch = (id: string): CadDocument['sketches'][number] => {
    // The bracket sketch, its dimensions read from this content's own parameters.
    const named = JSON.stringify({ ...f11Sketch(), id, name: id }).replace(
      /"parameterId":"([WHT])"/g,
      '"parameterId":"sketch-$1"',
    );
    return JSON.parse(named) as CadDocument['sketches'][number];
  };
  const doc = applyCadOperation(r2bJoints(kernel).assembly, {
    type: 'insertFeatures',
    parameters: [
      { id: 'sketch-W', name: 'Sketch width', type: 'length', value: 100 },
      { id: 'sketch-H', name: 'Sketch height', type: 'length', value: 80 },
      { id: 'sketch-T', name: 'Sketch thickness', type: 'length', value: 20 },
    ],
    sketches: [sketch('bracket-sketch'), sketch('bracket-sketch-2')],
    features: [],
  });
  // A placement no body yields yet (a new body's result) and a component placed by hand (a new
  // joint's child).
  const feature = (id: string) => structuredClone(doc.features.find((f) => f.id === id)!);
  const placement = feature('hole-placement');
  placement.id = 'spare-placement';
  placement.name = 'Spare tool placement';
  placement.inputFeatureIds = ['spare-cylinder'] as typeof placement.inputFeatureIds;
  doc.features.push(
    { ...feature('hole-cylinder'), id: 'spare-cylinder', name: 'Spare tool' },
    placement,
  );
  doc.components.push({
    id: 'c-spare',
    name: 'c-spare',
    partId: 'part-plate',
    placement: { translation: position(0, -100, 0), rotation: identityQuaternion() },
    bom: 'include',
  });
  doc.solvedPoses = {
    ...doc.solvedPoses,
    'c-spare': { translationMm: [0, -100, 0], rotation: [0, 0, 0, 1] },
  };
  const view = (id: string, x: number): CadDocument['namedViews'][number] => ({
    id,
    name: id,
    bodyIds: doc.bodies.filter((b) => b.state !== 'consumed').map((b) => b.id),
    camera: { position: [x, -300, 200], target: [40, 25, 0], up: [0, 0, 1] },
    projection: { type: 'perspective', fovRad: Math.PI / 4 },
  });
  doc.namedViews.push(view('front', 40), view('side', 300));
  return doc;
}
