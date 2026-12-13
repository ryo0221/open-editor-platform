import { cadOperations } from './kind-operations';
import { defineKind } from '@editor-platform/artifact-kinds';
import {
  emptyCad,
  isCadDocument,
  type CadDocument,
  type CadKernelProfile,
} from '@editor-platform/cad-core';

/** The 3D CAD kind. A new part names the Host's kernel build. */
export const cadKind = (kernel: Pick<CadKernelProfile, 'id' | 'buildHash'>) =>
  defineKind<CadDocument>({
    kind: 'cad',
    area: 'engineering',
    label: '3D CAD',
    icon: '⬢',
    description: 'Model parametric solids in millimetres',
    creatable: true,
    create: (count) => ({ name: `3D CAD ${count}`, content: emptyCad(kernel) }),
    validate: isCadDocument,
    operations: cadOperations(kernel),
    hostInputs: [
      {
        name: 'kernel',
        type: "Pick<CadKernelProfile, 'id' | 'buildHash'>",
        required: true,
        description:
          "The Host's CAD kernel build (id and build hash): new parts name it, and so does the conformance sample",
        affects: ['create', 'samples'],
      },
    ],
  });
