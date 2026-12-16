import {
  emptyKpiContent,
  kpiSlotKey,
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

/**
 * For the display unit check: the sample with what it leaves empty, two equivalent-definition
 * mappings (two more definitions of the hourly rate, the same meaning), two hypotheses and two
 * initiative links.
 */
export function createKpiUnitSample(): KpiContent {
  const doc = createKpiSample();
  const rate = doc.definitions.find((d) => d.id === 'rate')!;
  for (const id of ['rate-survey', 'rate-ledger'])
    doc.definitions.push({ ...structuredClone(rate), id });
  doc.equivalentDefinitions = ['rate-survey', 'rate-ledger'].map((toId) => ({
    id: `rate-${toId}`,
    fromId: 'rate',
    toId,
    evidenceId,
    acceptedVersion: '1',
  }));
  doc.hypotheses = [
    ['volume', 'gross', '処理件数が増えると回避可能な支出も増える'],
    ['processing', 'gain', '処理時間が短いほど改善効果が大きい'],
  ].map(([fromId, toId, statement], i) => ({
    id: `hypothesis-${i + 1}`,
    fromId,
    toId,
    statement,
    status: 'hypothesis' as const,
    evidenceIds: [evidenceId],
  }));
  doc.initiativeLinks = [
    ['processing', 'driver'],
    ['margin', 'outcome'],
  ].map(([metricId, role], i) => ({
    id: `initiative-${i + 1}`,
    metricId,
    initiativeRef: 'ai-intake',
    role: role as 'driver' | 'outcome',
  }));
  return doc;
}

/** Another evidence ID than `current` (the same when there is none). */
export function otherEvidence(doc: KpiContent, current: string): string {
  return doc.evidence.find((e) => e.id !== current)?.id ?? current;
}

/** A slot no observation fills: the same series in a month or input definition still free. */
export function freeObservationSlot(
  doc: KpiContent,
  observation: KpiContent['observations'][number],
): Pick<KpiContent['observations'][number], 'definitionId' | 'periodKey'> {
  const used = new Set(doc.observations.map((o) => kpiSlotKey(o)));
  const [year, month] = doc.calendar.firstMonth.split('-').map(Number);
  const months = Array.from({ length: doc.calendar.monthCount }, (_, i) => {
    const m = year * 12 + month - 1 + i;
    return `${Math.floor(m / 12)}-${String((m % 12) + 1).padStart(2, '0')}`;
  });
  const population = doc.coverages.find((c) => c.key === observation.coverageKey)?.populationId;
  const inputs = doc.definitions.filter(
    (d) =>
      d.populationId === population &&
      d.expression === undefined &&
      d.rollup.kind !== 'ratio' &&
      d.rollup.kind !== 'weighted-mean',
  );
  for (const definition of [...inputs.filter((d) => d.id === observation.definitionId), ...inputs])
    for (const periodKey of months) {
      const slot = { ...observation, definitionId: definition.id, periodKey };
      if (!used.has(kpiSlotKey(slot))) return { definitionId: definition.id, periodKey };
    }
  return { definitionId: observation.definitionId, periodKey: observation.periodKey };
}

/** A display link no link has: a metric without children hung under another metric. */
export function freeDisplayLink(
  doc: KpiContent,
): Pick<KpiContent['displayLinks'][number], 'parentId' | 'childId' | 'order'> {
  const pairs = new Set(doc.displayLinks.map((l) => `${l.parentId}\u0000${l.childId}`));
  const parents = new Set(doc.displayLinks.map((l) => l.parentId));
  const order = Math.max(-1, ...doc.displayLinks.map((l) => l.order)) + 1;
  for (const child of doc.metrics.filter((m) => !parents.has(m.id)))
    for (const parent of doc.metrics)
      if (parent.id !== child.id && !pairs.has(`${parent.id}\u0000${child.id}`))
        return { parentId: parent.id, childId: child.id, order };
  return { parentId: '', childId: '', order };
}

/** Two definitions of one metric that no mapping pairs yet. */
export function freeDefinitionMapping(
  doc: KpiContent,
): Pick<KpiContent['equivalentDefinitions'][number], 'fromId' | 'toId'> {
  const pair = (a: string, b: string) => JSON.stringify([a, b].sort());
  const mapped = new Set(doc.equivalentDefinitions.map((m) => pair(m.fromId, m.toId)));
  for (const from of doc.definitions)
    for (const to of doc.definitions)
      if (from.id < to.id && from.metricId === to.metricId && !mapped.has(pair(from.id, to.id)))
        return { fromId: from.id, toId: to.id };
  return { fromId: '', toId: '' };
}
