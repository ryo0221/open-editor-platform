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
      {
        id: 'link',
        label: { ja: '搬送', en: 'link' },
        at: '/links',
        // One link per pair of objects: the new one joins the first pair the floor accepts.
        sampleMember: (copy, id, content) => {
          const doc = content as FactoryDocument;
          const link = copy as FactoryDocument['links'][number];
          for (const from of doc.objects)
            for (const to of doc.objects) {
              if (doc.links.some((l) => l.from === from.id && l.to === to.id)) continue;
              const candidate = { id, from: from.id, to: to.id };
              if (isFactoryDocument({ ...doc, links: [...doc.links, candidate] })) return candidate;
            }
          return link;
        },
        // From and to are references: the link carries every product by name instead (or no
        // longer filters them).
        sampleChange: (copy, content) => {
          const { productIds, ...link } = copy as FactoryDocument['links'][number];
          return productIds
            ? link
            : { ...link, productIds: (content as FactoryDocument).products.map((p) => p.id) };
        },
      },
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
