import {
  canonicalJson,
  clone,
  contentHash,
  deepFreeze,
  type Artifact,
} from '@editor-platform/artifact-core';
import {
  assertJson,
  CalculationError,
  identifier,
  record,
} from '@editor-platform/calculation-core';
import { evaluateComparison } from './evaluate';
import {
  processEngineVersion,
  type ProcessContent,
  type ProcessMetricSelector,
  type RouteStep,
} from './model';
import { assertProcessContent } from './validation';
import { assertProcessComparisonHistory } from './comparison-history';

/** Build a reproducible calculation record from a model. This primitive also accepts drafts. */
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
  const input = record(clone(raw), [
    'comparisonId',
    'engineVersion',
    'basisHash',
    'basis',
    'result',
    'resultHash',
  ]);
  identifier(input.comparisonId);
  identifier(input.engineVersion);
  const basisHash = await contentHash({ engineVersion: input.engineVersion, basis: input.basis });
  if (basisHash !== input.basisHash) throw new CalculationError('basis-hash-mismatch');
  if ((await contentHash({ basisHash, result: input.result })) !== input.resultHash)
    throw new CalculationError('result-hash-mismatch');
  assertProcessContent(input.basis);
  if (input.basis.comparisons.length !== 1 || input.basis.comparisons[0].id !== input.comparisonId)
    throw new CalculationError('basis-comparison-mismatch');
  if (input.engineVersion !== processEngineVersion)
    throw new CalculationError('engine-unavailable');
  const expected = await prepareProcessComparison(input.basis, input.comparisonId);
  if (canonicalJson(expected) !== canonicalJson(input))
    throw new CalculationError('result-verification-failed');
  return expected;
}

/** Prepare a record from the authoritative saved history. The Host supplies authorization. */
export async function prepareSavedProcessComparison(
  artifact: Artifact<unknown>,
  versionId: string,
  comparisonId: string,
) {
  if (artifact.kind !== 'business-process') throw new CalculationError('wrong-artifact-kind');
  const version = artifact.versions.find((entry) => entry.versionId === versionId);
  if (!version) throw new CalculationError('missing-version', versionId);
  if (version.artifactId !== artifact.id) throw new CalculationError('wrong-artifact');
  assertProcessComparisonHistory(version.content, artifact.versions);
  const captured = clone(version);
  if ((await contentHash(captured.content)) !== captured.contentHash)
    throw new CalculationError('source-hash-mismatch');
  return prepareProcessComparison(captured.content, comparisonId);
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

/** Same-month gross saving from an authorized, explicitly selected immutable source. */
export async function readSavedProcessSaving(
  artifact: Artifact<unknown>,
  expected: { artifactId: string; versionId: string; contentHash: string },
  comparisonId: string,
  periodKey: string,
  allowEstimated: boolean,
) {
  const { artifactId, versionId, contentHash } = expected;
  const pin = { artifactId, versionId, contentHash };
  if (artifact.id !== pin.artifactId) throw new CalculationError('wrong-artifact');
  const index = artifact.versions.findIndex((row) => row.versionId === pin.versionId);
  if (index < 0 || artifact.versions[index].contentHash !== pin.contentHash)
    throw new CalculationError('source-hash-mismatch');
  const verified = await prepareSavedProcessComparison(artifact, pin.versionId, comparisonId);
  if (
    verified.result.periodKey !== periodKey ||
    verified.basis.comparisons[0].mode !== 'normalized'
  )
    throw new CalculationError('incompatible-comparison-period');
  const metricId = 'avoidable-labor-cost';
  const metric = verified.result.metrics.find((row) => row.metricId === metricId);
  if (!metric || !('decimal' in metric))
    throw new CalculationError('metric-not-calculable', metricId);
  if (metric.state === 'estimated' && allowEstimated !== true)
    throw new CalculationError('estimate-approval-required', metricId);
  if (
    artifact.versions[index]?.versionId !== pin.versionId ||
    artifact.versions[index]?.contentHash !== pin.contentHash
  )
    throw new CalculationError('source-hash-mismatch');
  return deepFreeze({
    state: metric.state === 'estimated' ? ('estimated' as const) : ('confirmed' as const),
    decimal: metric.decimal,
    processSaving: {
      schemaVersion: 1 as const,
      pin: { ...pin, revision: index + 1 },
      selector: { comparisonId, metricId, periodKey } as const,
      unit: metric.unit,
      basis: {
        engineVersion: verified.engineVersion,
        basisHash: verified.basisHash,
        resultHash: verified.resultHash,
      },
    },
  });
}
