import { factoryOperations } from './kind-operations';
import { defineKind } from '@editor-platform/artifact-kinds';
import { isFactoryDocument, newFactory, type FactoryDocument } from '@editor-platform/factory-core';

/** The Factory kind (docs/kind-registry-design.md). */
export const factoryKind = defineKind<FactoryDocument>({
  kind: 'factory',
  display: {
    family: 'diagram',
    iconName: 'factory',
    units: [
      { id: 'object', label: { ja: '設備', en: 'object' }, at: '/objects' },
      { id: 'link', label: { ja: '搬送', en: 'link' }, at: '/links' },
      { id: 'product', label: { ja: '製品', en: 'product' }, at: '/products' },
    ],
  },
  area: 'engineering',
  label: 'Factory',
  icon: '⚙',
  description: 'Model a production line and simulate its material flow: throughput and bottlenecks',
  creatable: true,
  create: (count) => ({ name: `Factory ${count}`, content: newFactory('Factory') }),
  validate: isFactoryDocument,
  operations: factoryOperations,
});
