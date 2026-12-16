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
    units: [
      {
        id: 'node',
        label: { ja: 'ノード', en: 'node' },
        at: '/nodes',
        // A new node has an ID of the Mind Map's form and hangs under the central topic, whose
        // children list changes with it.
        sampleMember: (node, _id, content) => {
          const map = content as MindmapContent;
          let n = 1;
          const free = () => `n-${n.toString(16).padStart(32, '0')}`;
          while (map.nodes[free()]) n++;
          const id = free();
          map.nodes[map.rootId].children.push(id);
          return { ...(node as object), id, text: 'Display check', children: [] };
        },
        companions: [{ unit: 'node', changed: 1 }],
      },
    ],
  },
});
