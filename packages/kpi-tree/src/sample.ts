import {
  emptyKpiContent,
  type KpiContent,
  type KpiExpression,
  type KpiQuality,
  type KpiSeries,
} from '@editor-platform/kpi-tree-core';

const evidenceId = 'synthetic-plan';
const currency = 'currency:JPY:0';
const reference = (id: string): KpiExpression => ({ op: 'ref', definitionId: id });
function operation(
  op: 'add' | 'subtract' | 'multiply' | 'divide',
  meaning: string,
  left: KpiExpression,
  right: KpiExpression,
  operandMeanings: [string, string],
): KpiExpression {
  return { op, meaning, left, right, operandMeanings };
}

export const sampleTrialMetricId = 'processing';

export function createKpiSample(): KpiContent {
  const doc = emptyKpiContent({
    id: 'aoba-calendar',
    timezone: 'Asia/Tokyo',
    firstMonth: '2026-06',
    monthCount: 2,
  });
  doc.evidence = [
    {
      id: evidenceId,
      kind: 'manual',
      note: '青葉オフィスサービスの合成事業計画。月600件、回避単価3,000円/人時、回避率100%。',
    },
    {
      id: 'synthetic-report',
      kind: 'manual',
      note: '同梱の合成月次実績。実績は試算で更新されません。',
    },
    {
      id: 'ai-cost-plan',
      kind: 'manual',
      note: '改善案の月額運用費。AI 10,000円、設備8,000円、追加運用12,000円。',
    },
  ];
  doc.populations = [
    { id: 'company', definitionVersion: '1', filterEvidenceId: evidenceId, leafIds: ['company'] },
  ];
  doc.coverages = [
    {
      key: 'company',
      populationId: 'company',
      partitionEvidenceId: evidenceId,
      leafIds: ['company'],
    },
  ];
  const specs = [
    ['margin', '営業利益率', 'kgi', 'dimensionless', 'ratio'],
    ['profit', '営業利益', 'kpi', currency, 'flow'],
    ['revenue', '売上', 'kpi', currency, 'flow'],
    ['baseline', '改善前の利益', 'kpi', currency, 'flow'],
    ['gain', '月次の改善効果', 'kpi', currency, 'flow'],
    ['gross', '回避可能な支出', 'kpi', currency, 'flow'],
    ['operating', '追加運用費', 'activity', currency, 'flow'],
    ['processing', '1件あたりの処理時間', 'activity', 'minute', 'ratio'],
    ['original', '改善前の処理時間', 'activity', 'minute', 'ratio'],
    ['volume', '月間の処理件数', 'activity', 'count', 'flow'],
    ['rate', '回避可能な人時単価', 'activity', currency + '/hour', 'ratio'],
  ] as const;
  const savings = operation(
    'subtract',
    'time-saved',
    reference('original'),
    reference('processing'),
    ['original', 'processing'],
  );
  const totalTime = operation('multiply', 'case-minutes', savings, reference('volume'), [
    'time-saved',
    'volume',
  ]);
  const timeHours = operation(
    'divide',
    'work-time',
    totalTime,
    {
      op: 'literal',
      decimal: '1',
      unit: 'count',
      meaning: 'case-unit',
    },
    ['case-minutes', 'case-unit'],
  );
  const expressions: Record<string, KpiExpression> = {
    profit: operation('add', 'profit', reference('baseline'), reference('gain'), [
      'baseline',
      'gain',
    ]),
    gain: operation('subtract', 'gain', reference('gross'), reference('operating'), [
      'gross',
      'operating',
    ]),
    gross: operation('multiply', 'gross', timeHours, reference('rate'), ['work-time', 'rate']),
  };
  for (const [id, name, role, unit, valueKind] of specs) {
    doc.metrics.push({ id, name, role, description: '', activeDefinitionId: id });
    doc.definitions.push({
      id,
      metricId: id,
      unit,
      valueKind,
      meaning: id,
      populationId: 'company',
      direction: id === 'processing' || id === 'operating' ? 'lower' : 'higher',
      rollup:
        id === 'margin'
          ? { kind: 'ratio', numeratorId: 'profit', denominatorId: 'revenue' }
          : { kind: valueKind === 'flow' ? 'sum' : 'none' },
      ...(expressions[id] ? { expression: expressions[id] } : {}),
    });
  }
  const hierarchy = [
    ['margin', 'profit'],
    ['margin', 'revenue'],
    ['profit', 'gain'],
    ['profit', 'baseline'],
    ['gain', 'gross'],
    ['gain', 'operating'],
    ['gross', 'processing'],
    ['gross', 'original'],
    ['gross', 'volume'],
    ['gross', 'rate'],
  ];
  doc.displayLinks = hierarchy.map(([parentId, childId], order) => ({
    id: parentId + '-' + childId,
    parentId,
    childId,
    order,
  }));

  function put(
    definitionId: string,
    periodKey: string,
    series: KpiSeries,
    decimal: string,
    quality: KpiQuality,
  ) {
    doc.observations.push({
      id: [definitionId, periodKey, series].join('/'),
      definitionId,
      periodKey,
      series,
      coverageKey: 'company',
      datum: {
        state: 'known',
        decimal,
        quality,
        evidenceId: quality === 'observed' ? 'synthetic-report' : evidenceId,
      },
    });
  }
  for (const [period, revenue, actualProfit, forecastProfit] of [
    ['2026-06', '3000000', '150000', '150000'],
    ['2026-07', '2000000', '160000', '60000'],
  ]) {
    put('margin', period, 'target', '0.1', 'planned');
    for (const [id, value] of [
      ['revenue', revenue],
      ['baseline', actualProfit],
      ['original', '12'],
      ['processing', '12'],
      ['volume', '600'],
      ['rate', '3000'],
      ['operating', '0'],
    ])
      put(id, period, 'actual', value, 'observed');
    for (const [id, value] of [
      ['revenue', revenue],
      ['baseline', forecastProfit],
      ['original', '12'],
      ['processing', '12'],
      ['volume', '600'],
      ['rate', '3000'],
      ['operating', '0'],
    ])
      put(id, period, 'forecast', value, 'planned');
  }
  doc.scenarios = [
    {
      id: 'ai-trial',
      label: 'AI改善案',
      purpose: 'reduce-expense-processing-time',
      overrides: ['2026-06', '2026-07'].flatMap((periodKey) =>
        [
          ['processing', '12', evidenceId],
          ['operating', '30000', 'ai-cost-plan'],
        ].map(([definitionId, decimal, evidenceId]) => ({
          definitionId,
          periodKey,
          coverageKey: 'company',
          datum: { state: 'known', decimal, quality: 'estimated', evidenceId },
        })),
      ),
    },
  ];
  return doc;
}
