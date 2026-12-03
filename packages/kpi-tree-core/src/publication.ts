import { contentHash, deepFreeze, type Artifact } from '@editor-platform/artifact-core';
import { assertJson, CalculationError, record } from '@editor-platform/calculation-core';
import {
  kpiRunSelectionKey,
  readKpiRunSelections,
  verifySavedKpiRun,
  type KpiRunSelection,
} from './run';

export interface KpiPublicationPolicy {
  allowEstimated?: boolean;
}

/** An authorized Host can use this candidate when it creates a dependent saved Data version. */
export async function prepareKpiPublication(
  artifact: Artifact<unknown>,
  rawRun: unknown,
  targets: readonly KpiRunSelection[],
  policy: KpiPublicationPolicy = {},
) {
  assertJson(policy);
  const admission = record(policy, [], ['allowEstimated']);
  if (Object.hasOwn(admission, 'allowEstimated') && typeof admission.allowEstimated !== 'boolean')
    throw new CalculationError('invalid-publication-policy');
  const allowEstimated = admission.allowEstimated === true;
  const selections = readKpiRunSelections(targets, 100);
  const run = await verifySavedKpiRun(rawRun, artifact);
  const results = new Map(run.results.map((row) => [kpiRunSelectionKey(row.selection), row]));
  const values = selections.map((selection) => {
    const key = kpiRunSelectionKey(selection);
    const result = results.get(key);
    if (!result) throw new CalculationError('missing-run-selection', key);
    if (result.value.state !== 'known')
      throw new CalculationError(
        'unpublishable-value',
        key,
        'unpublishable-value: ' + result.value.reason,
      );
    if (result.value.quality === 'estimated' && !allowEstimated)
      throw new CalculationError('estimate-approval-required', key);
    return { ...result, value: result.value };
  });
  const candidate = {
    schemaVersion: 1 as const,
    source: run.source,
    runId: run.runId,
    engineVersion: run.engineVersion,
    basisHash: run.basisHash,
    resultHash: run.resultHash,
    allowance: { allowEstimated },
    values,
  };
  const result = { ...candidate, requestDigest: await contentHash(candidate) };
  assertJson(result);
  return deepFreeze(result);
}
