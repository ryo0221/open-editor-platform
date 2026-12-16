import { defineKind } from '@editor-platform/artifact-kinds';
import { createMindmap, isMindmap, type MindmapContent } from '@editor-platform/mindmap-core';
import { mindmapOperations } from './kind-operations';

/** The Mind Map kind (docs/kind-registry-design.md). */
export const mindmapKind = defineKind<MindmapContent>({
  kind: 'mindmap',
  area: 'office',
  label: 'Mind Map',
  icon: '✳',
  description: 'Grow ideas from one central topic',
  creatable: true,
  create: (count) => ({ name: `Mind Map ${count}`, content: createMindmap() }),
  validate: isMindmap,
  operations: mindmapOperations,
  display: {
    family: 'diagram',
    iconName: 'mindmap',
    units: [{ id: 'node', label: { ja: 'ノード', en: 'node' }, at: '/nodes' }],
  },
});
