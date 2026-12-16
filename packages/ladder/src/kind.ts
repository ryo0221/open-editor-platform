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
      { id: 'variable', label: { ja: '変数', en: 'variable' }, at: '/variables' },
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
