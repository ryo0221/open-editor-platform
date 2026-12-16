import { schematicOperations } from './kind-operations';
import { defineKind } from '@editor-platform/artifact-kinds';
import {
  isSchematicDocument,
  schematicStarter,
  type SchematicDocument,
} from '@editor-platform/schematic-core';

/** The Schematic kind (docs/kind-registry-design.md). */
export const schematicKind = defineKind<SchematicDocument>({
  kind: 'schematic',
  display: {
    family: 'diagram',
    iconName: 'circuit',
    units: [
      { id: 'part', label: { ja: '部品', en: 'part' }, at: '/parts' },
      { id: 'wire', label: { ja: '配線', en: 'wire' }, at: '/wires' },
      { id: 'label', label: { ja: 'ラベル', en: 'label' }, at: '/labels' },
      { id: 'junction', label: { ja: '接続点', en: 'junction' }, at: '/junctions' },
      { id: 'power', label: { ja: '電源', en: 'power' }, at: '/powers' },
      { id: 'symbol', label: { ja: '記号', en: 'symbol' }, at: '/symbols' },
    ],
  },
  area: 'engineering',
  label: 'Schematic',
  icon: '⏚',
  description: 'Draw a circuit: symbols, wires, net labels and power ports',
  creatable: true,
  create: (count) => ({ name: `Schematic ${count}`, content: schematicStarter() }),
  validate: isSchematicDocument,
  operations: schematicOperations,
});
