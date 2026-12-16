import { canonicalJson } from '@editor-platform/artifact-core';
import {
  patchOnlyOperations,
  replaceRequest,
  type KindOperations,
} from '@editor-platform/artifact-kinds/operations';
import {
  assertEstimate,
  assertRateSources,
  calculateEstimate,
  createEstimate,
  type EstimateDocument,
} from '@editor-platform/estimate-core';

/**
 * 見積・積算 operations (docs/agent-operations-design.md K2, O3c): the model replaces the whole
 * estimate after `assertEstimate` (`replaceEstimate`), so an agent writes through the shared
 * `content.patch` into the recipe only. Currency, rounding, calculations (immutable runs) and
 * retained sources stay closed. Quality and source of an existing quantity or rate are kept: a
 * measured or sourced value (and a measured unit) changes only through its override (with a reason), and a new
 * quantity or rate is manual, without a source.
 */
export const ESTIMATE_WRITABLE = [
  '/title',
  '/description',
  '/quantities/**',
  '/rates/**',
  '/lines/**',
  '/adjustments/**',
  '/scenarios/**',
] as const;

const same = (a: unknown, b: unknown) => canonicalJson(a ?? null) === canonicalJson(b ?? null);

export function estimateChangeProblems(
  before: EstimateDocument,
  after: EstimateDocument,
): string[] {
  // Provenance first, so a forged source is named as such rather than as invalid content.
  const problems: string[] = [];
  const quantities = new Map(before.quantities.map((q) => [q.id, q]));
  for (const q of after.quantities) {
    const old = quantities.get(q.id);
    if (!old) {
      if (q.quality !== 'manual' || q.source)
        problems.push(`quantity ${q.id}: a new quantity is manual, without a source`);
    } else if (old.quality !== q.quality || !same(old.source, q.source))
      problems.push(`quantity ${q.id}: its quality and source are kept`);
    else if (old.quality !== 'manual' && (old.value !== q.value || old.unit !== q.unit))
      problems.push(
        `quantity ${q.id}: a measured value and its unit change only through its override`,
      );
  }
  const rates = new Map(before.rates.map((r) => [r.id, r]));
  for (const r of after.rates) {
    const old = rates.get(r.id);
    if (!old) {
      if (r.source) problems.push(`rate ${r.id}: a new rate has no source`);
    } else if (!same(old.source, r.source)) problems.push(`rate ${r.id}: its source is kept`);
    else if (old.source && old.unitPrice !== r.unitPrice)
      problems.push(`rate ${r.id}: a sourced price changes only through its override`);
  }
  if (problems.length) return problems;
  try {
    assertEstimate(after);
    assertRateSources(after.rates, after.retainedSources);
  } catch (error) {
    return [`estimate: ${error instanceof Error ? error.message : String(error)}`];
  }
  return [];
}

/** A small manual estimate (two parts, two prices, two lines). */
export function estimateSample(): EstimateDocument {
  const d = createEstimate('架空の部品見積');
  d.quantities = [
    { id: 'panel', name: 'パネル', unit: 'count', value: '1' },
    { id: 'bolt', name: 'ボルト', unit: 'count', value: '6' },
  ].map((q) => ({
    ...q,
    quality: 'manual' as const,
    evidence: '架空の手入力',
    inclusion: 'include' as const,
    exclusionReason: '',
  }));
  d.rates = [
    { id: 'panel-price', name: 'パネル単価', unitPrice: '1200' },
    { id: 'bolt-price', name: 'ボルト単価', unitPrice: '25' },
  ].map((r) => ({ ...r, perUnit: 'count', currency: 'JPY', evidence: '架空の価格' }));
  d.lines = d.quantities.map((q) => ({
    id: `line-${q.id}`,
    name: q.name,
    category: '材料',
    note: '',
    bindings: [{ quantityId: q.id, allocationRatio: '1' }],
    rateId: `${q.id}-price`,
    wasteRatio: '0',
    inclusion: 'include' as const,
    exclusionReason: '',
  }));
  return d;
}

/**
 * The sample with two of each collection the sample leaves empty (adjustments, work rules,
 * scenarios and calculations), for the display unit check.
 */
export async function estimateUnitSample(): Promise<EstimateDocument> {
  const d = estimateSample();
  d.adjustments = [
    {
      id: 'discount',
      name: '値引き',
      kind: 'fixed',
      value: '-10',
      basisLineIds: [],
      reason: '架空の値引き',
    },
    {
      id: 'margin',
      name: '利益',
      kind: 'percent',
      value: '0.1',
      basisLineIds: ['line-panel'],
      reason: '架空の利益率',
    },
  ];
  d.workRules = ['組立', '締結'].map((name, i) => ({
    id: `rule-${i + 1}`,
    name,
    setupHours: '0',
    hoursPerUnit: '1',
    perUnit: 'count',
    crewCount: 1,
    hoursPerDay: '8',
  }));
  d.scenarios = ['少なめ', '多め'].map((name, i) => ({
    id: `case-${i + 1}`,
    name,
    quantities: [{ id: 'bolt', value: String(4 + i * 4), reason: '架空の条件' }],
    rates: [],
    waste: [],
    workRules: [],
  }));
  d.calculations = [
    await calculateEstimate(d, 'first'),
    await calculateEstimate(d, 'second', 'case-1'),
  ];
  return d;
}

/** Add one to the selected (or first) manual quantity with a whole-number value. */
function example(content: EstimateDocument, selected: readonly string[]) {
  const manual = content.quantities
    .map((q, i) => ({ q, i }))
    .filter(({ q }) => q.quality === 'manual' && /^\d{1,12}$/.test(q.value ?? ''));
  const pick = manual.find(({ q }) => selected.includes(q.id)) ?? manual[0];
  if (!pick) return undefined;
  const { q, i } = pick;
  return {
    summary: `${q.name}の数量を 1 増やす`,
    operations: [
      replaceRequest([
        { path: `/quantities/${i}/value`, before: q.value, after: String(Number(q.value) + 1) },
      ]),
    ],
  };
}

export const estimateOperations: KindOperations<EstimateDocument> = {
  ...patchOnlyOperations<EstimateDocument>(ESTIMATE_WRITABLE, estimateChangeProblems),
  conformance: {
    content: estimateSample,
    unitContent: estimateUnitSample,
    operationsFor: (content) => example(content, [])?.operations ?? [],
    outside: [replaceRequest([{ path: '/currency/code', before: 'JPY', after: 'USD' }])],
    example,
  },
};
