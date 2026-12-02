import { canonicalJson, clone, contentHash, deepFreeze } from '@editor-platform/artifact-core';
import { assertJson, CalculationError } from '@editor-platform/calculation-core';
import { evaluateComparison } from './evaluate';
import {
  processEngineVersion,
  type ProcessContent,
  type ProcessMetricSelector,
  type RouteStep,
} from './model';
import { assertProcessContent } from './validation';

export async function prepareProcessComparison(raw: unknown, comparisonId: string) {
  assertProcessContent(raw);
  const comparison = raw.comparisons.find((c) => c.id === comparisonId);
  if (!comparison) throw new CalculationError('missing-comparison', comparisonId);
  const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const byId = <T extends { id: string }>(a: T, b: T) => byText(a.id, b.id);
  function orderedSteps(steps: RouteStep[]): RouteStep[] {
    return steps.map((step) => {
      if ('edgeId' in step) return step;
      const branches = step.branches
        .map(orderedSteps)
        .map((branch) => ({ branch, key: canonicalJson(branch) }))
        .sort((a, b) => byText(a.key, b.key))
        .map(({ branch }) => branch);
      return { ...step, branches };
    });
  }
  const variants = raw.variants
    .filter((v) => v.id === comparison.baselineVariantId || v.id === comparison.candidateVariantId)
    .map((v) => {
      const { derivedFrom, ...input } = v;
      void derivedFrom;
      return {
        ...input,
        title: input.id,
        lanes: input.lanes.map((l) => ({ ...l, title: l.id })).sort(byId),
        nodes: input.nodes
          .map((n) => ({
            ...n,
            title: n.id,
            ...(n.activity
              ? {
                  activity: {
                    ...n.activity,
                    resources: [...n.activity.resources].sort((a, b) =>
                      byText(a.resourceId, b.resourceId),
                    ),
                  },
                }
              : {}),
          }))
          .sort(byId),
        edges: [...input.edges].sort(byId),
        routes: input.routes
          .map((route) => ({ ...route, steps: orderedSteps(route.steps) }))
          .sort(byId),
      };
    })
    .sort(byId);
  const { baseline, candidate } = comparison.inputs;
  const sortCounts = (counts: typeof baseline.counts) =>
    [...counts].sort((a, b) => byText(a.routeId, b.routeId));
  const basis: ProcessContent = clone({
    schemaVersion: raw.schemaVersion,
    id: raw.id,
    money: raw.money,
    variants,
    comparisons: [
      {
        ...comparison,
        inputs: {
          ...comparison.inputs,
          baseline: { ...baseline, counts: sortCounts(baseline.counts) },
          candidate: { ...candidate, counts: sortCounts(candidate.counts) },
        },
      },
    ],
    retiredIds: [],
  });
  const result = evaluateComparison(basis, comparisonId);
  const basisHash = await contentHash({ engineVersion: processEngineVersion, basis });
  const resultHash = await contentHash({ basisHash, result });
  const publication = {
    comparisonId,
    engineVersion: processEngineVersion,
    basisHash,
    basis,
    result,
    resultHash,
  };
  assertJson(publication);
  return deepFreeze(publication);
}

export type ProcessComparisonPublication = Awaited<ReturnType<typeof prepareProcessComparison>>;

export async function verifyProcessComparison(raw: unknown): Promise<ProcessComparisonPublication> {
  assertJson(raw);
  const input = clone(raw) as ProcessComparisonPublication | null;
  if (!input || typeof input !== 'object' || typeof input.comparisonId !== 'string')
    throw new CalculationError('invalid-publication');
  if (input.engineVersion !== processEngineVersion)
    throw new CalculationError('engine-unavailable');
  const expected = await prepareProcessComparison(input.basis, input.comparisonId);
  if (expected.basisHash !== input.basisHash) throw new CalculationError('basis-hash-mismatch');
  if (canonicalJson(expected) !== canonicalJson(input))
    throw new CalculationError('result-hash-mismatch');
  return expected;
}

export async function readProcessMetric(raw: unknown, selector: ProcessMetricSelector) {
  const verified = await verifyProcessComparison(raw);
  if (
    verified.comparisonId !== selector.comparisonId ||
    verified.result.periodKey !== selector.periodKey
  )
    throw new CalculationError('missing-metric-target');
  const result = verified.result.metrics.find((metric) => metric.metricId === selector.metricId);
  if (!result) throw new CalculationError('missing-metric-target');
  if (!('decimal' in result))
    throw new CalculationError('metric-not-calculable', selector.metricId);
  return { ...result, basisHash: verified.basisHash };
}
