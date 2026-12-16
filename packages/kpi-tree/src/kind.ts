import { defineKind } from '@editor-platform/artifact-kinds';
import { kpiOperations } from './kind-operations';
import { assertKpiContent, type KpiContent } from '@editor-platform/kpi-tree-core';
import {
  createKpiSample,
  freeDefinitionMapping,
  freeDisplayLink,
  freeObservationSlot,
  otherEvidence,
} from './sample';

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
      {
        id: 'metric',
        at: '/metrics',
        label: { ja: '指標', en: 'metric' },
        // Every metric has its active definition: a new one comes with a copy of the copied
        // metric's definition.
        sampleMember: (metric, id, content) => {
          const doc = content as KpiContent;
          const m = metric as KpiContent['metrics'][number];
          const definition = doc.definitions.find((d) => d.id === m.activeDefinitionId);
          if (!definition) return metric;
          const definitionId = `${id}-definition`;
          // eslint-disable-next-line @typescript-eslint/no-unused-vars
          const { supersedesDefinitionId, ...copy } = structuredClone(definition);
          doc.definitions.push({ ...copy, id: definitionId, metricId: id });
          // eslint-disable-next-line @typescript-eslint/no-unused-vars
          const { replacesMetricId, ...rest } = m;
          return { ...rest, activeDefinitionId: definitionId };
        },
        companions: [{ unit: 'definition', added: 1 }],
      },
      { id: 'definition', at: '/definitions', label: { ja: '定義', en: 'definition' } },
      { id: 'population', at: '/populations', label: { ja: '母集団', en: 'population' } },
      {
        id: 'coverage',
        at: '/coverages',
        memberKey: 'key',
        label: { ja: '対象範囲', en: 'coverage' },
        // Its key, population and leaves are references; people choose the evidence for it.
        sampleChange: (coverage, content) => ({
          ...(coverage as object),
          partitionEvidenceId: otherEvidence(
            content as KpiContent,
            (coverage as { partitionEvidenceId: string }).partitionEvidenceId,
          ),
        }),
      },
      {
        id: 'equivalent-definition',
        at: '/equivalentDefinitions',
        label: { ja: '同等の定義', en: 'equivalent definition' },
        // One mapping per pair of definitions of the same metric.
        sampleMember: (mapping, id, content) => ({
          ...(mapping as object),
          ...freeDefinitionMapping(content as KpiContent),
          id,
        }),
      },
      {
        id: 'observation',
        at: '/observations',
        label: { ja: '実績値', en: 'observation' },
        // One value per slot: a new one goes in a free month of an input definition.
        sampleMember: (observation, id, content) => ({
          ...(observation as object),
          ...freeObservationSlot(content as KpiContent, observation as never),
          id,
        }),
        sampleChange: (observation) => {
          const o = observation as { datum: { decimal?: string } };
          const decimal = o.datum.decimal;
          return {
            ...o,
            datum: {
              ...o.datum,
              decimal: decimal && /^\d+$/.test(decimal) ? String(BigInt(decimal) + 1n) : decimal,
            },
          };
        },
      },
      { id: 'evidence', at: '/evidence', label: { ja: '根拠', en: 'evidence' } },
      {
        id: 'display-link',
        at: '/displayLinks',
        label: { ja: '表示の結び付け', en: 'display link' },
        // One link per pair, without cycles: a new one hangs a leaf metric under another metric.
        sampleMember: (link, id, content) => ({
          ...(link as object),
          ...freeDisplayLink(content as KpiContent),
          id,
        }),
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
