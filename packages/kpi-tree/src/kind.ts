import { defineKind } from '@editor-platform/artifact-kinds';
import { kpiOperations } from './kind-operations';
import { assertKpiContent, type KpiContent } from '@editor-platform/kpi-tree-core';
import { createKpiSample } from './sample';

export const kpiTreeKind = defineKind<KpiContent>({
  kind: 'kpi-tree',
  area: 'office',
  label: 'KPIツリー',
  icon: 'K',
  description: '経営目標を分解し、目標・実績・予測と計算根拠を確認',
  creatable: true,
  create: (count) => ({
    name: `青葉オフィスサービスの事業計画 ${count}`,
    content: createKpiSample(),
  }),
  operations: kpiOperations,
  validate(content): content is KpiContent {
    try {
      assertKpiContent(content);
      return true;
    } catch {
      return false;
    }
  },
});
