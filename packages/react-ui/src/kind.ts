import { reactUiOperations } from './kind-operations';
import {
  changedDependency,
  newComponent,
  newDependency,
  nextComponentVersion,
  widerBreakpoint,
} from './display-samples';
import { defineKind } from '@editor-platform/artifact-kinds';
import { isReactUiDocument, type ReactUiDocument } from '@editor-platform/react-ui-core';

/** The React UI kind. The Host supplies the registered components a new document starts with. */
export const reactUiKind = (starter: () => ReactUiDocument) =>
  defineKind<ReactUiDocument>({
    kind: 'react-ui',
    display: {
      family: 'design',
      iconName: 'design',
      units: [
        { id: 'node', label: { ja: '画面の部品', en: 'UI node' }, at: '/nodes' },
        {
          id: 'component',
          label: { ja: 'コンポーネント', en: 'component' },
          at: '/components',
          sampleMember: newComponent,
          sampleChange: nextComponentVersion,
        },
        {
          id: 'breakpoint',
          label: { ja: '画面幅', en: 'breakpoint' },
          at: '/breakpoints',
          sampleMember: widerBreakpoint,
        },
        {
          id: 'dependency',
          label: { ja: '依存', en: 'dependency' },
          at: '/environment/dependencies',
          sampleMember: newDependency,
          sampleChange: changedDependency,
        },
      ],
    },
    area: 'office',
    label: 'React UI',
    icon: '⚛',
    description: 'Compose original registered components',
    creatable: true,
    create: (count) => ({ name: `React UI ${count}`, content: starter() }),
    validate: isReactUiDocument,
    operations: reactUiOperations(starter),
    hostInputs: [
      {
        name: 'starter',
        type: '() => ReactUiDocument',
        required: true,
        description:
          "The Host's starter document with its registered components: new documents and the conformance sample",
        affects: ['create', 'samples'],
      },
    ],
  });
