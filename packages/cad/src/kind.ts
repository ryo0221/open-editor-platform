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
    display: {
      family: 'cad',
      iconName: 'cad',
      units: [
        { id: 'feature', label: { ja: '形状操作', en: 'feature' }, at: '/features' },
        { id: 'sketch', label: { ja: 'スケッチ', en: 'sketch' }, at: '/sketches' },
        { id: 'profile', label: { ja: '断面', en: 'profile' }, at: '/profiles' },
        { id: 'parameter', label: { ja: '寸法', en: 'parameter' }, at: '/parameters' },
        { id: 'body', label: { ja: 'ボディ', en: 'body' }, at: '/bodies' },
        { id: 'part', label: { ja: '部品', en: 'part' }, at: '/parts' },
        { id: 'component', label: { ja: '配置', en: 'placed part' }, at: '/components' },
        { id: 'joint', label: { ja: 'ジョイント', en: 'joint' }, at: '/joints' },
        { id: 'view', label: { ja: '視点', en: 'view' }, at: '/namedViews' },
      ],
    },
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
