import { bimOperations } from './kind-operations';
import { defineKind } from '@editor-platform/artifact-kinds';
import { bimStarter, isBimDocument, type BimDocument } from '@editor-platform/bim-core';

/** The Building kind (docs/kind-registry-design.md). */
export const bimKind = defineKind<BimDocument>({
  kind: 'bim',
  display: {
    family: 'bim',
    iconName: 'bim',
    units: [
      { id: 'member', label: { ja: '部材', en: 'building element' }, at: '/elements' },
      { id: 'level', label: { ja: '階', en: 'level' }, at: '/levels' },
      { id: 'grid', label: { ja: '通り芯', en: 'grid' }, at: '/grids' },
      { id: 'type', label: { ja: 'タイプ', en: 'type' }, at: '/types' },
      { id: 'material', label: { ja: '材料', en: 'material' }, at: '/materials' },
      { id: 'join', label: { ja: '取り合い', en: 'join' }, at: '/joins' },
      { id: 'view', label: { ja: 'ビュー', en: 'view' }, at: '/views' },
      { id: 'property-set', label: { ja: '属性セット', en: 'property set' }, at: '/propertySets' },
    ],
  },
  area: 'engineering',
  label: 'Building',
  icon: '⌂',
  description: 'Model a building by levels, elements and types',
  creatable: true,
  create: (count) => ({ name: `Building ${count}`, content: bimStarter() }),
  validate: isBimDocument,
  operations: bimOperations,
});
