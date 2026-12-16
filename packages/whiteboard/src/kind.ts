import { defineKind } from '@editor-platform/artifact-kinds';
import { whiteboardOperations } from './kind-operations';
import { createWhiteboard, isWhiteboard, type WhiteboardContent } from './model';

/** The Whiteboard kind (docs/kind-registry-design.md). */
export const whiteboardKind = defineKind<WhiteboardContent>({
  kind: 'whiteboard',
  area: 'office',
  label: 'Whiteboard',
  icon: '◇',
  description: 'Connect ideas on a canvas',
  creatable: true,
  create: (count) => ({ name: `Whiteboard ${count}`, content: createWhiteboard() }),
  validate: isWhiteboard,
  operations: whiteboardOperations,
  display: {
    family: 'whiteboard',
    units: [
      { id: 'item', label: { ja: '要素', en: 'item' }, at: '/nodes' },
      { id: 'connector', label: { ja: '線', en: 'connector' }, at: '/connectors' },
    ],
    unitOf: (change) => (change.property === 'connector' ? 'connector' : 'item'),
  },
});
