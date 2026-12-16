import { defineKind } from '@editor-platform/artifact-kinds';
import { kpiOperations } from './kind-operations';
import { assertKpiContent, type KpiContent } from '@editor-platform/kpi-tree-core';
import { createKpiSample } from './sample';

const KPI_UNITS: Readonly<Record<string, string>> = {
  metrics: 'metric',
  definitions: 'definition',
  populations: 'population',
  coverages: 'coverage',
  equivalentDefinitions: 'equivalent-definition',
  observations: 'observation',
  evidence: 'evidence',
  displayLinks: 'display-link',
  hypotheses: 'hypothesis',
  initiativeLinks: 'initiative-link',
  scenarios: 'scenario',
};

export const kpiTreeKind = defineKind<KpiContent>({
  kind: 'kpi-tree',
  display: {
    family: 'diagram',
    iconName: 'kpi',
    units: [
      { id: 'metric', at: '/metrics', label: { ja: '指標', en: 'metric' } },
      { id: 'definition', at: '/definitions', label: { ja: '定義', en: 'definition' } },
      { id: 'population', at: '/populations', label: { ja: '母集団', en: 'population' } },
      {
        id: 'coverage',
        at: '/coverages',
        memberKey: 'key',
        label: { ja: '対象範囲', en: 'coverage' },
      },
      {
        id: 'equivalent-definition',
        at: '/equivalentDefinitions',
        label: { ja: '同等の定義', en: 'equivalent definition' },
      },
      { id: 'observation', at: '/observations', label: { ja: '実績値', en: 'observation' } },
      { id: 'evidence', at: '/evidence', label: { ja: '根拠', en: 'evidence' } },
      {
        id: 'display-link',
        at: '/displayLinks',
        label: { ja: '表示の結び付け', en: 'display link' },
      },
      { id: 'hypothesis', at: '/hypotheses', label: { ja: '仮説', en: 'hypothesis' } },
      {
        id: 'initiative-link',
        at: '/initiativeLinks',
        label: { ja: '施策の結び付け', en: 'initiative link' },
      },
      { id: 'scenario', at: '/scenarios', label: { ja: 'シナリオ', en: 'scenario' } },
    ],
    // The review diff names a member `<collection>:<id>` (kind-operations.ts kpiEntries).
    unitOf: (change) => KPI_UNITS[change.elementId.split(':')[0]],
  },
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
