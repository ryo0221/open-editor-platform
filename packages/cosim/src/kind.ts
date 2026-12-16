import { defineKind } from '@editor-platform/artifact-kinds';
import { cosimOperations } from './kind-operations';
import { cosimStarter, isCosimDocument, type CosimDocument } from '@editor-platform/cosim-core';

/** The Co-simulation kind (docs/kind-registry-design.md). */
export const cosimKind = defineKind<CosimDocument>({
  kind: 'cosim',
  display: {
    family: 'other',
    iconName: 'circuit',
    units: [{ id: 'binding', label: { ja: '結び付け', en: 'binding' }, at: '/bindings' }],
  },
  area: 'engineering',
  label: 'Co-simulation',
  icon: '⇄',
  description: 'Run a saved ladder program against a saved schematic: buttons, LEDs, GPIO',
  creatable: true,
  create: (count) => ({ name: `Co-simulation ${count}`, content: cosimStarter() }),
  validate: isCosimDocument,
  operations: cosimOperations,
});
