import { defineKind } from '@editor-platform/artifact-kinds';
import { documentOperations } from './kind-operations';
import { createDocument, isDocument, type DocumentContent } from './model';

/** The Document kind (docs/kind-registry-design.md). */
export const documentKind = defineKind<DocumentContent>({
  kind: 'document',
  area: 'office',
  label: 'Document',
  icon: '▤',
  description: 'Write, diagram and explain',
  creatable: true,
  create: (count) => ({ name: `Document ${count}`, content: createDocument() }),
  validate: isDocument,
  operations: documentOperations,
  display: {
    family: 'document',
    units: [{ id: 'block', label: { ja: '段落', en: 'paragraph' }, at: '/blocks' }],
    unitOf: () => 'block',
  },
});
