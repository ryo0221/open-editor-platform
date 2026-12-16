import { estimateOperations } from './kind-operations';
import { defineKind } from '@editor-platform/artifact-kinds';
import { createEstimate, isEstimate, type EstimateDocument } from '@editor-platform/estimate-core';

/** The 見積・積算 kind (docs/kind-registry-design.md). */
export const estimateKind = defineKind<EstimateDocument>({
  kind: 'estimate',
  display: {
    family: 'data',
    iconName: 'estimate',
    units: [
      { id: 'line', label: { ja: '明細', en: 'line' }, at: '/lines' },
      { id: 'quantity', label: { ja: '数量', en: 'quantity' }, at: '/quantities' },
      { id: 'rate', label: { ja: '単価', en: 'rate' }, at: '/rates' },
      { id: 'adjustment', label: { ja: '調整', en: 'adjustment' }, at: '/adjustments' },
      { id: 'work-rule', label: { ja: '作業の決まり', en: 'work rule' }, at: '/workRules' },
      { id: 'scenario', label: { ja: 'ケース', en: 'scenario' }, at: '/scenarios' },
      { id: 'calculation', label: { ja: '計算', en: 'calculation' }, at: '/calculations' },
    ],
  },
  area: 'office',
  label: '見積・積算',
  icon: '¥',
  description: '数量・単価・配賦と条件別見積',
  creatable: true,
  create: (count) => ({ name: `見積・積算 ${count}`, content: createEstimate() }),
  validate: isEstimate,
  operations: estimateOperations,
});
