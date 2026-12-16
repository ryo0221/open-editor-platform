import { defineKind } from '@editor-platform/artifact-kinds';
import { drawingOperations } from './kind-operations';
import {
  drawingStarter,
  isDrawingDocument,
  type DrawingDocument,
} from '@editor-platform/drawing-core';

/** The Drawing kind (docs/kind-registry-design.md). */
export const drawingKind = defineKind<DrawingDocument>({
  kind: 'drawing',
  display: {
    family: 'cad',
    iconName: 'drawing',
    units: [
      { id: 'sheet', label: { ja: '図面', en: 'sheet' }, at: '/sheets' },
      { id: 'view', label: { ja: '図', en: 'view' }, at: '/views' },
      { id: 'annotation', label: { ja: '注記', en: 'annotation' }, at: '/annotations' },
      { id: 'source', label: { ja: '参照モデル', en: 'source model' }, at: '/sources' },
    ],
  },
  area: 'engineering',
  label: 'Drawing',
  icon: '⌗',
  description: 'Make construction and shop drawings from saved CAD and building versions',
  creatable: true,
  create: (count) => ({ name: `Drawing ${count}`, content: drawingStarter() }),
  validate: isDrawingDocument,
  operations: drawingOperations,
});
