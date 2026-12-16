import { defineKind } from '@editor-platform/artifact-kinds';
import { processOperations } from './kind-operations';
import {
  assertProcessContent,
  expenseProcessExample,
  type ProcessContent,
} from '@editor-platform/business-process-core';

export const businessProcessKind = defineKind<ProcessContent>({
  kind: 'business-process',
  display: {
    family: 'diagram',
    iconName: 'process',
    units: [
      { id: 'variant', label: { ja: '案', en: 'variant' }, at: '/variants' },
      { id: 'lane', label: { ja: 'レーン', en: 'lane' }, at: '/variants/*/lanes' },
      { id: 'node', label: { ja: '工程', en: 'step' }, at: '/variants/*/nodes' },
      { id: 'edge', label: { ja: '接続', en: 'connection' }, at: '/variants/*/edges' },
      { id: 'route', label: { ja: '経路', en: 'route' }, at: '/variants/*/routes' },
      { id: 'comparison', label: { ja: '比較', en: 'comparison' }, at: '/comparisons' },
    ],
  },
  area: 'office',
  label: '業務プロセス',
  icon: '↳',
  description: '経費精算のサンプルを使って現状と改善案を比較',
  creatable: true,
  create: (count) => ({ name: `経費精算の業務改善 ${count}`, content: expenseProcessExample() }),
  operations: processOperations,
  validate(content): content is ProcessContent {
    try {
      assertProcessContent(content);
      return true;
    } catch {
      return false;
    }
  },
});
