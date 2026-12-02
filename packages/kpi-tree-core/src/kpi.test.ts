import {
  commitVersion,
  createArtifact,
  deserializeArtifact,
  serializeArtifact,
} from '@editor-platform/artifact-core';
import { EditorSession } from '@editor-platform/editor-core';
import { describe, expect, it } from 'vitest';
import fixture from '../../../docs/verification/enterprise-editors/enterprise-fixture.json';
import {
  assertKpiContent,
  assertKpiHistory,
  createKpiEvaluator,
  emptyKpiContent,
  prepareKpiEdit,
  type KpiContent,
  type KpiDefinition,
  type KpiSlot,
} from './index';

const yen = 'currency:JPY:0';
const calendar = {
  id: 'gregorian',
  timezone: 'Asia/Tokyo',
  firstMonth: '2026-06',
  monthCount: 2,
};
const june: KpiSlot = {
  definitionId: 'margin-1',
  periodKey: '2026-06',
  coverageKey: 'company',
  series: 'actual',
};

const evidenceId = 'synthetic';
const division = {
  coverageKey: 'company',
  firstMonth: '2026-06',
  endExclusive: '2026-08',
  definitionId: 'margin-1',
  series: 'actual',
} as const;

function company() {
  const doc = emptyKpiContent(calendar);
  doc.evidence = [{ id: evidenceId, kind: 'manual', note: 'Synthetic enterprise fixture' }];
  doc.populations = [
    {
      id: 'claims',
      definitionVersion: 'population-1',
      leafIds: ['east', 'west'],
      filterEvidenceId: evidenceId,
    },
  ];
  doc.coverages = [
    {
      key: 'company',
      populationId: 'claims',
      leafIds: ['east', 'west'],
      partitionEvidenceId: evidenceId,
    },
    ...['east', 'west'].map((key) => ({
      key,
      populationId: 'claims',
      leafIds: [key],
      partitionEvidenceId: evidenceId,
    })),
  ];
  doc.metrics = ['margin', 'profit', 'revenue', 'expense'].map((id) => ({
    id,
    role: id === 'margin' ? 'kgi' : 'kpi',
    name: id,
    description: '',
    activeDefinitionId: id + '-1',
  }));
  doc.definitions = doc.metrics.map(({ id, activeDefinitionId }) => ({
    id: activeDefinitionId,
    metricId: id,
    unit: id === 'margin' ? 'dimensionless' : yen,
    meaning: id,
    populationId: 'claims',
    direction: 'higher',
    rollup: { kind: 'sum' },
  }));
  doc.definitions[0].rollup = {
    kind: 'ratio',
    numeratorId: 'profit-1',
    denominatorId: 'revenue-1',
  };
  doc.definitions[1].expression = {
    op: 'subtract',
    left: { op: 'ref', definitionId: 'revenue-1' },
    right: { op: 'ref', definitionId: 'expense-1' },
    operandMeanings: ['revenue', 'expense'],
    meaning: 'profit',
  };
  for (const row of fixture.kpi.months) {
    const {
      periodKey,
      observedRevenueYen,
      observedProfitYen,
      forecastRevenueYen,
      baselineForecastProfitYen,
    } = row;
    doc.observations.push(
      ...(
        [
          ['revenue-1', 'actual', observedRevenueYen, 'observed'],
          [
            'expense-1',
            'actual',
            String(Number(observedRevenueYen) - Number(observedProfitYen)),
            'observed',
          ],
          ['revenue-1', 'forecast', forecastRevenueYen, 'planned'],
          [
            'expense-1',
            'forecast',
            String(Number(forecastRevenueYen) - Number(baselineForecastProfitYen)),
            'planned',
          ],
        ] as const
      ).map(([definitionId, series, decimal, quality]) => ({
        id: [definitionId, series, periodKey].join('/'),
        definitionId,
        periodKey,
        coverageKey: 'company',
        series,
        datum: { state: 'known' as const, decimal, quality, evidenceId },
      })),
    );
  }
  doc.displayLinks = [
    { id: 'margin-profit', parentId: 'margin', childId: 'profit', order: 0 },
    { id: 'margin-revenue', parentId: 'margin', childId: 'revenue', order: 1 },
    { id: 'profit-revenue', parentId: 'profit', childId: 'revenue', order: 0 },
  ];
  return doc;
}

function addRevision(doc: KpiContent, id: string, prior: string) {
  const definition: KpiDefinition = {
    ...doc.definitions.find((item) => item.id === prior)!,
    id,
    supersedesDefinitionId: prior,
  };
  doc.definitions.push(definition);
  doc.metrics.find((metric) => metric.id === definition.metricId)!.activeDefinitionId = id;
  return definition;
}

describe('KPI calculation', () => {
  it('subtracts unlike measures on the same scope and recomputes a ratio from period totals', () => {
    const calculator = createKpiEvaluator(company());
    expect(calculator.month({ ...june, definitionId: 'profit-1' })).toMatchObject({
      decimal: fixture.kpi.arithmeticCase.expectedProfitYen,
    });
    for (const row of fixture.kpi.months) {
      expect(calculator.month({ ...june, periodKey: row.periodKey })).toEqual({
        state: 'known',
        decimal: row.expectedActualRatio,
        quality: 'observed',
        evidenceIds: [evidenceId],
      });
    }
    expect(calculator.range(division)).toMatchObject({
      decimal: fixture.kpi.expectedObservedWeightedRatio,
    });
  });

  it('keeps forecast overrides out of actuals and retains scenario precision and provenance', () => {
    const doc = company();
    doc.scenarios.push({
      id: 'improved',
      label: 'Improved',
      overrides: fixture.kpi.months.map((row) => ({
        definitionId: 'expense-1',
        periodKey: row.periodKey,
        coverageKey: 'company',
        datum: {
          state: 'known',
          decimal: String(Number(row.forecastRevenueYen) - Number(row.improvedForecastProfitYen)),
          quality: 'estimated',
          evidenceId,
        },
      })),
    });
    doc.observations.push(
      ...fixture.kpi.months.map(({ periodKey, targetRatio }) => ({
        ...june,
        id: 'target-margin/' + periodKey,
        series: 'target' as const,
        periodKey,
        datum: {
          state: 'known' as const,
          decimal: targetRatio,
          quality: 'planned' as const,
          evidenceId,
        },
      })),
    );
    const calculator = createKpiEvaluator(doc);
    for (const row of fixture.kpi.months) {
      const period = { ...june, periodKey: row.periodKey };
      const forecast = { ...period, series: 'forecast' as const };
      expect(calculator.month(forecast)).toMatchObject({
        decimal: row.expectedBaselineForecastRatio,
      });
      expect(calculator.month({ ...forecast, scenarioId: 'improved' })).toMatchObject({
        decimal: row.expectedImprovedForecastRatio,
        quality: 'estimated',
      });
      expect(calculator.month({ ...period, series: 'target' })).toMatchObject({
        decimal: row.targetRatio,
      });
      expect(calculator.month(period)).toMatchObject({
        decimal: row.expectedActualRatio,
      });
      expect(() => calculator.month({ ...period, scenarioId: 'improved' })).toThrow(
        'invalid-scenario-slot',
      );
    }
    expect(calculator.range({ ...division, series: 'target' })).toEqual({
      state: 'missing',
      reason: 'target-rollup-basis-required',
    });
    const actual = doc.observations.find(({ series }) => series === 'actual')!;
    if (actual.datum.state !== 'known') throw new Error('Broken fixture');
    actual.datum.quality = 'estimated';
    expect(() => assertKpiContent(doc)).toThrow('invalid-choice');
  });

  it('propagates missing separately from zero and rejects a zero divisor', () => {
    const doc = company();
    const revenue = doc.observations.find(({ id }) => id === 'revenue-1/actual/2026-06')!;
    revenue.datum = { state: 'missing', reason: 'not measured' };
    expect(createKpiEvaluator(doc).month(june)).toEqual({
      state: 'missing',
      reason: 'not measured',
    });
    revenue.datum = {
      state: 'known',
      decimal: '0',
      quality: 'observed',
      evidenceId,
    };
    expect(createKpiEvaluator(doc).month(june)).toMatchObject({
      state: 'error',
    });
    expect(createKpiEvaluator(doc).month({ ...june, definitionId: 'revenue-1' })).toMatchObject({
      state: 'known',
      decimal: '0',
    });
  });

  it('uses a complete partition, rejects overlap and reports an unpopulated part', () => {
    const doc = company();
    const options = { ...division, definitionId: 'revenue-1' };
    const rows = doc.observations.filter(
      (row) => row.definitionId === options.definitionId && row.series === 'actual',
    );
    for (const row of rows) {
      for (const [coverageKey, decimal] of [
        ['east', '1700000'],
        ['west', '800000'],
      ]) {
        doc.observations.push({
          ...row,
          id: row.id + '/' + coverageKey,
          coverageKey,
          datum: { state: 'known', decimal, quality: 'observed', evidenceId },
        });
      }
    }
    const calculator = createKpiEvaluator(doc);
    expect(calculator.range({ ...options, parts: ['east', 'west'] })).toMatchObject({
      decimal: '5000000',
    });
    expect(() => calculator.range({ ...options, parts: ['company', 'east'] })).toThrow(
      'overlapping-coverage',
    );
    expect(() => calculator.range({ ...options, parts: ['east'] })).toThrow('incomplete-coverage');
    expect(() => calculator.range({ ...options, endExclusive: '2026-09' })).toThrow(
      'invalid-period-range',
    );
    doc.observations.pop();
    expect(createKpiEvaluator(doc).range({ ...options, parts: ['east', 'west'] })).toMatchObject({
      state: 'missing',
    });
  });

  it('weights values from each month and uses the final month for a stock', () => {
    const doc = company();
    for (const [id, rollup] of [
      ['stock', { kind: 'last' }],
      ['weighted', { kind: 'weighted-mean', valueId: 'stock-1', weightId: 'revenue-1' }],
    ] as const) {
      doc.metrics.push({
        id,
        role: 'kpi',
        description: '',
        name: id,
        activeDefinitionId: id + '-1',
      });
      doc.definitions.push({
        id: id + '-1',
        metricId: id,
        unit: 'count',
        meaning: id,
        populationId: 'claims',
        rollup,
        direction: 'higher',
      });
    }
    for (const [periodKey, decimal] of [
      ['2026-06', '20'],
      ['2026-07', '5'],
    ]) {
      doc.observations.push({
        ...june,
        id: periodKey,
        periodKey,
        definitionId: 'stock-1',
        datum: { state: 'known', decimal, quality: 'observed', evidenceId },
      });
    }
    const calculator = createKpiEvaluator(doc);
    expect(calculator.range({ ...division, definitionId: 'stock-1' })).toMatchObject({
      decimal: '5',
    });
    expect(calculator.range({ ...division, definitionId: 'weighted-1' })).toMatchObject({
      decimal: '14',
    });
  });
});

describe('KPI content and edits', () => {
  it('shares display children, allows a causal feedback loop and rejects display and formula cycles independently', () => {
    const doc = company();
    doc.hypotheses = [
      {
        id: 'h1',
        fromId: 'profit',
        toId: 'margin',
        statement: 'hypothesis',
        status: 'hypothesis',
        evidenceIds: [],
      },
      {
        id: 'h2',
        fromId: 'margin',
        toId: 'profit',
        statement: 'feedback',
        status: 'hypothesis',
        evidenceIds: [],
      },
    ];
    expect(createKpiEvaluator(doc).month(june)).toMatchObject({
      decimal: '0.05',
    });
    const link = {
      id: 'reverse',
      parentId: 'profit',
      childId: 'margin',
      order: 2,
    };
    expect(() => assertKpiContent({ ...doc, displayLinks: [...doc.displayLinks, link] })).toThrow(
      'display-cycle',
    );
    doc.definitions[2].expression = {
      op: 'add',
      left: { op: 'ref', definitionId: 'profit-1' },
      right: { op: 'literal', unit: yen, decimal: '1', meaning: 'adjustment' },
      operandMeanings: ['profit', 'adjustment'],
      meaning: 'revenue',
    };
    expect(() => assertKpiContent(doc)).toThrow('formula-cycle');
  });

  it('checks operand semantics, dimensions, malformed schema, period and duplicate slots', () => {
    const test = (change: (doc: KpiContent) => void, error: string) => {
      const doc = company();
      change(doc);
      expect(() => assertKpiContent(doc)).toThrow(error);
    };
    test((d) => {
      d.definitions[3].unit = 'hour';
    }, 'unit-mismatch');
    test((d) => {
      d.definitions[3].unit = 'currency:USD:2';
    }, 'multiple-currencies');
    test((d) => {
      d.definitions[3].meaning = 'unrelated';
    }, 'operand-meaning-mismatch');
    test((d) => {
      d.observations[0].periodKey = '2026-08';
    }, 'period-out-of-bounds');
    test((d) => {
      d.observations.push({ ...d.observations[0], id: 'duplicate' });
    }, 'duplicate-slot');
    test((d) => {
      d.calendar.monthCount = 37;
    }, 'invalid-integer');
    expect(() => assertKpiContent({ ...company(), schemaVersion: 2 })).toThrow(
      'unsupported-schema',
    );
    expect(() => assertKpiContent({ ...company(), calendar: null })).toThrow('invalid-object');
    const doc = company();
    doc.observations[0].datum = {
      state: 'known',
      decimal: '1.0',
      quality: 'observed',
      evidenceId,
    };
    expect(() => assertKpiContent(doc)).toThrow('noncanonical-decimal');
  });

  it('uses only directly approved equivalence and preserves the old observation and definition', () => {
    const doc = company();
    addRevision(doc, 'revenue-2', 'revenue-1');
    addRevision(doc, 'revenue-3', 'revenue-2');
    doc.observations.find(
      (entry) =>
        entry.definitionId === 'revenue-1' &&
        entry.periodKey === '2026-07' &&
        entry.series === 'actual',
    )!.definitionId = 'revenue-3';
    doc.equivalentDefinitions = [
      {
        id: 'map12',
        fromId: 'revenue-1',
        toId: 'revenue-2',
        acceptedVersion: 'v2',
        evidenceId,
      },
      {
        id: 'map23',
        fromId: 'revenue-2',
        toId: 'revenue-3',
        acceptedVersion: 'v3',
        evidenceId,
      },
    ];
    const options = {
      ...division,
      definitionId: 'revenue-2',
      definitionsByMonth: { '2026-06': 'revenue-1', '2026-07': 'revenue-3' },
    };
    expect(() => createKpiEvaluator(doc).range(options)).toThrow('incompatible-definition');
    doc.equivalentDefinitions.push({
      id: 'map13',
      fromId: 'revenue-1',
      toId: 'revenue-3',
      acceptedVersion: 'v4',
      evidenceId,
    });
    expect(createKpiEvaluator(doc).range(options)).toMatchObject({
      decimal: '5000000',
    });
    expect(createKpiEvaluator(doc).month({ ...june, definitionId: 'revenue-1' })).toMatchObject({
      decimal: '3000000',
    });
  });

  it('applies atomic local edits with Undo, stale read protection and retained identity checks', async () => {
    const doc = company();
    const retained = await commitVersion(createArtifact('kpi-tree', 'Fixture', doc), null, null);
    const session = new EditorSession(doc);
    const edits = [
      {
        type: 'put',
        collection: 'metrics',
        item: { ...doc.metrics[0], name: 'Renamed' },
      },
      { type: 'remove', collection: 'displayLinks', id: 'margin-profit' },
    ];
    const command = prepareKpiEdit(doc, edits, retained.versions);
    session.execute(command);
    expect(session.content.metrics[0].name).toBe('Renamed');
    expect(session.content.displayLinks).toHaveLength(2);
    expect(() => command.apply(session.content)).toThrow('stale-edit');
    session.undo();
    expect(session.content).toEqual(doc);
    session.redo();
    expect(session.content.displayLinks).toHaveLength(2);
    expect(() =>
      prepareKpiEdit(doc, [{ type: 'remove', collection: 'metrics', id: 'profit' }]),
    ).toThrow('missing-metric');
    const another = company();
    another.definitions[0].direction = 'lower';
    expect(() => assertKpiHistory(another, retained.versions)).toThrow('issued-id-meaning-change');
    expect(() => assertKpiHistory(doc, retained.versions)).not.toThrow();
    const roundtrip = deserializeArtifact(serializeArtifact(retained));
    expect(() => assertKpiHistory(roundtrip.versions[0].content, roundtrip.versions)).not.toThrow();
    expect(createKpiEvaluator(roundtrip.versions[0].content).month(june)).toMatchObject({
      decimal: '0.05',
    });
  });
  it('uses issued versions to reject reuse after Undo removed a newly committed metric', async () => {
    const doc = company();
    const session = new EditorSession(doc);
    const definition: KpiDefinition = {
      id: 'activity-1',
      metricId: 'activity',
      unit: 'count',
      meaning: 'claims-reviewed',
      populationId: 'claims',
      rollup: { kind: 'sum' },
      direction: 'higher',
    };
    const metric = {
      id: 'activity',
      role: 'activity',
      name: 'Reviewed claims',
      description: '',
      activeDefinitionId: definition.id,
    };
    const edits = [
      { type: 'put', collection: 'metrics', item: metric },
      { type: 'put', collection: 'definitions', item: definition },
    ];
    session.execute(prepareKpiEdit(doc, edits));
    const artifact = await commitVersion(
      createArtifact('kpi-tree', 'Fixture', session.content),
      null,
      null,
    );
    session.undo();
    expect(session.content.metrics.some((item) => item.id === metric.id)).toBe(false);
    expect(() =>
      prepareKpiEdit(
        session.content,
        [edits[0], { ...edits[1], item: { ...definition, meaning: 'claims-rejected' } }],
        artifact.versions,
      ),
    ).toThrow('issued-id-meaning-change');
    expect(() => prepareKpiEdit(session.content, edits, artifact.versions)).not.toThrow();
  });
});
