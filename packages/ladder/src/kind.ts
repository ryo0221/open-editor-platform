import { defineKind } from '@editor-platform/artifact-kinds';
import { ladderOperations } from './kind-operations';
import { isLadderDocument, ladderStarter, type LadderDocument } from '@editor-platform/ladder-core';

/** The Ladder kind (docs/kind-registry-design.md). */
export const ladderKind = defineKind<LadderDocument>({
  kind: 'ladder',
  display: {
    family: 'diagram',
    iconName: 'circuit',
    units: [
      { id: 'rung', label: { ja: 'ラング', en: 'rung' }, at: '/rungs' },
      {
        id: 'variable',
        label: { ja: '変数', en: 'variable' },
        at: '/variables',
        // Named by an IEC identifier, unique without case: the new one takes a free name.
        sampleMember: (copy, _id, content) => {
          const variable = copy as LadderDocument['variables'][number];
          const names = new Set(
            (content as LadderDocument).variables.map((v) => v.name.toUpperCase()),
          );
          let n = 2;
          while (names.has(`${variable.name}_${n}`.toUpperCase())) n++;
          return { ...variable, name: `${variable.name}_${n}` };
        },
        // The name is what rungs read: the comment changes instead.
        sampleChange: (copy) => {
          const variable = copy as LadderDocument['variables'][number];
          return { ...variable, comment: `${variable.comment ?? ''}(display check)` };
        },
      },
    ],
  },
  area: 'engineering',
  label: 'Ladder',
  icon: '⊣⊢',
  description: 'Write a PLC ladder program (IEC 61131-3) and run it scan by scan',
  creatable: true,
  create: (count) => ({ name: `Ladder ${count}`, content: ladderStarter() }),
  validate: isLadderDocument,
  operations: ladderOperations,
});
