import { clone } from '@editor-platform/artifact-core';
import { assertJson, CalculationError, record } from '@editor-platform/calculation-core';
import { type FinanceResult } from './evaluate';
import { type Value } from './model';
import { verifyFinanceRun } from './run';

const monthMetrics = [
  'revenue',
  'variableCost',
  'fixedCost',
  'depreciation',
  'operatingProfit',
  'cashIn',
  'cashOut',
  'netCash',
  'closingCash',
] as const;

export type FinancePublicationTarget = {
  periodKey: string;
  metricId: (typeof monthMetrics)[number];
};

export interface FinancePublicationPolicy {
  allowEstimated?: boolean;
}

export function assertPublicationPolicy(
  policy: unknown,
): asserts policy is FinancePublicationPolicy {
  assertJson(policy);
  const value = record(policy, [], ['allowEstimated']);
  if (Object.hasOwn(value, 'allowEstimated') && typeof value.allowEstimated !== 'boolean')
    throw new CalculationError('invalid-publication-policy');
}

function publishable(
  value: Value,
  path: string,
  policy: FinancePublicationPolicy,
): asserts value is Extract<Value, { decimal: string }> {
  if (value.state === 'unknown' || value.state === 'error')
    throw new CalculationError('unpublishable-value', path, `unpublishable-value: ${value.code}`);
  if (value.state === 'estimated' && policy.allowEstimated !== true)
    throw new CalculationError('estimate-approval-required', path);
}

export function assertPublishableResult(result: FinanceResult, policy: FinancePublicationPolicy) {
  for (const row of result.months)
    for (const metricId of monthMetrics)
      publishable(row[metricId], `${row.periodKey}/${metricId}`, policy);
  for (const series of result.series)
    for (const [i, value] of series.values.entries())
      publishable(value, `${result.months[i].periodKey}/series/${series.id}`, policy);
  for (const settlement of result.unpaid)
    publishable(settlement.amount, `${settlement.periodKey}/settlement/${settlement.key}`, policy);
}

/** Validate only the requested outputs and their propagated calculation state. */
export async function selectFinancePublicationValues(
  rawRun: unknown,
  targets: readonly FinancePublicationTarget[],
  policy: FinancePublicationPolicy = {},
) {
  assertPublicationPolicy(policy);
  const admission = clone(policy);
  assertJson(targets);
  if (!Array.isArray(targets) || !targets.length || targets.length > 36 * monthMetrics.length)
    throw new CalculationError('invalid-publication-targets');
  // Keep the request issued against this revision through asynchronous verification.
  const requested: readonly FinancePublicationTarget[] = clone(targets);
  const run = await verifyFinanceRun(rawRun);
  const months = new Map(run.values.months.map((row) => [row.periodKey, row]));
  const seen = new Set<string>();
  const values = requested.map((target) => {
    record(target, ['periodKey', 'metricId']);
    const row = months.get(target.periodKey);
    const key = JSON.stringify([target.periodKey, target.metricId]);
    if (!row || !monthMetrics.includes(target.metricId) || seen.has(key))
      throw new CalculationError('invalid-publication-target', key);
    seen.add(key);
    const value = row[target.metricId];
    publishable(value, `${row.periodKey}/${target.metricId}`, admission);
    return { ...target, value };
  });
  return { basisHash: run.basisHash, resultHash: run.resultHash, values };
}
