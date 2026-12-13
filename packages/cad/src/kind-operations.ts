import {
  editBatchRequest,
  typedEditOperations,
  type KindOperations,
} from '@editor-platform/artifact-kinds/operations';
import {
  applyCadOperation,
  f02Plate,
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
  },
});
