import { defineKind } from '@editor-platform/artifact-kinds';
import { cosimOperations } from './kind-operations';
import { cosimStarter, isCosimDocument, type CosimDocument } from '@editor-platform/cosim-core';

/** The Co-simulation kind (docs/kind-registry-design.md). */
export const cosimKind = defineKind<CosimDocument>({
  kind: 'cosim',
  display: {
    family: 'other',
    iconName: 'circuit',
    units: [
      {
        id: 'binding',
        label: { ja: '結び付け', en: 'binding' },
        at: '/bindings',
        // Each net and variable is bound once: the new binding names a variable and a net of
        // its own (the sources are read when the simulation runs, not here).
        sampleMember: (copy, _id, content) => {
          const doc = content as CosimDocument;
          const binding = copy as CosimDocument['bindings'][number];
          let n = 2;
          while (
            doc.bindings.some(
              (b) => b.variable === `${binding.variable}_${n}` || b.net === `${binding.net}_${n}`,
            )
          )
            n++;
          return { ...binding, variable: `${binding.variable}_${n}`, net: `${binding.net}_${n}` };
        },
      },
    ],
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
