import { canonicalJson, type Artifact } from '@editor-platform/artifact-core';
import {
  evaluateComparison,
  prepareSavedProcessComparison,
  readSavedProcessValue,
  verifyAdoptedProcessValue,
  type ProcessValueRequest,
} from '@editor-platform/business-process-core';
import {
  evaluateInvestment,
  prepareProcessValueAdoption,
  shiftMonth,
  type FinanceContent,
} from '@editor-platform/business-finance-core';
import { CalculationError } from '@editor-platform/calculation-core';

export interface ProcessInvestmentSelection {
  artifactId: string;
  versionId: string;
  comparisonId: string;
  effectStart: string;
  operatingStart: string;
  allowEstimated: boolean;
  currency: string;
}

/** Local, fixed-version forecast. The source is selected by the reference Host. */
export async function processInvestmentForecast(
  artifact: Artifact<unknown>,
  selection: ProcessInvestmentSelection,
) {
  const chosen = { ...selection };
  if (artifact.id !== chosen.artifactId) throw new Error('引用元が変わりました。');
  const version = artifact.versions.find((entry) => entry.versionId === chosen.versionId);
  if (!version) throw new Error('引用元の保存版が見つかりません。');
  const comparison = await prepareSavedProcessComparison(
    artifact,
    chosen.versionId,
    chosen.comparisonId,
  );
  const period = comparison.result.periodKey;
  if (!period) throw new Error('同じ月の件数で標準化した比較を選んでください。');
  if (comparison.basis.money.currency !== chosen.currency)
    throw new Error('引用元と収支の通貨を揃えてください。');
  const months = Array.from({ length: 12 }, (_, offset) => shiftMonth(period, offset));
  if (months.some((month) => month.length !== 7))
    throw new Error('12か月先まで表現できる比較月を選んでください。');
  if (!months.includes(chosen.effectStart) || !months.includes(chosen.operatingStart))
    throw new Error('開始月は比較月から12か月の範囲で選んでください。');

  const sourceComparison = comparison.basis.comparisons[0];
  const { inputs } = sourceComparison;
  const confirmedStart =
    inputs.avoidance.state === 'confirmed' ? inputs.avoidance.effectiveMonth : period;
  const effectStart = confirmedStart > chosen.effectStart ? confirmedStart : chosen.effectStart;
  let savingsMetric = comparison.result.metrics.find(
    (metric) => metric.metricId === 'avoidable-labor-cost',
  );
  if (confirmedStart > period && months.includes(effectStart)) {
    // Use the same workload and staffing assumptions in a forecast month where avoidance is effective.
    // The returned source hashes still identify the immutable comparison, including its original month.
    const projection = evaluateComparison(
      {
        ...comparison.basis,
        comparisons: [
          {
            ...sourceComparison,
            inputs: {
              ...inputs,
              baseline: { ...inputs.baseline, periodKey: effectStart },
              candidate: { ...inputs.candidate, periodKey: effectStart },
            },
          },
        ],
      },
      chosen.comparisonId,
    );
    savingsMetric = projection.metrics.find((metric) => metric.metricId === 'avoidable-labor-cost');
  }
  let estimated = false;
  const read = (
    id: 'avoidable-labor-cost' | 'incremental-operating-cost' | 'one-off-investment',
  ) => {
    const metric =
      id === 'avoidable-labor-cost'
        ? savingsMetric
        : comparison.result.metrics.find((entry) => entry.metricId === id);
    if (!metric || !('decimal' in metric)) throw new Error(`指標 ${id} の根拠を確定してください。`);
    if (metric.state === 'estimated') {
      if (!chosen.allowEstimated) throw new Error('推定値を使う場合は許可を指定してください。');
      estimated = true;
    }
    return metric.decimal;
  };
  const savings = read('avoidable-labor-cost');
  const cost = read('incremental-operating-cost');
  const investment = read('one-off-investment');
  const periods = months.map((month) => ({
    month,
    savings: month >= effectStart ? savings : '0',
    operatingCost: month >= chosen.operatingStart ? cost : '0',
    initialInvestment: month === period ? investment : '0',
  }));
  return {
    pin: {
      artifactId: artifact.id,
      versionId: version.versionId,
      contentHash: version.contentHash,
      comparisonId: chosen.comparisonId,
    },
    basisHash: comparison.basisHash,
    resultHash: comparison.resultHash,
    sourceRevision: artifact.versions.indexOf(version) + 1,
    estimated,
    effectStart,
    periods,
    ...evaluateInvestment(investment, periods),
  };
}

const adoptionMessages: Record<string, string> = {
  'estimate-approval-required': '推定値を採用する場合は、推定値の使用を許可してください。',
  'incompatible-comparison-period':
    '同じ月の件数で標準化した比較だけを、その月の前提に採用できます。',
  'source-hash-mismatch': '引用元の保存版を確認できません。',
  'source-version-unavailable': '引用元の保存版を確認できません。',
  'metric-not-calculable': '引用元の指標が未確定です。業務プロセス側で前提を確定してください。',
  'missing-economic-events': '追加運用費を採用するときは、内訳の費目IDを指定してください。',
  'duplicate-cost-event':
    '同じ月に同じ費目IDが既に計上されています。重複する前提を外してから採用してください。',
  'process-binding-manual-input-conflict':
    'その月には手入力の値があります。手入力を消してから採用してください。',
  'process-binding-unit-mismatch': '引用元と収支の通貨・桁を揃えてください。',
  'adopted-value-mismatch': '採用値が引用元の保存版と一致しません。',
};

/** Japanese text for a calculation diagnostic. The code stays visible for support. */
export function describeAdoptionError(error: unknown) {
  if (error instanceof CalculationError && adoptionMessages[error.code])
    return `${adoptionMessages[error.code]}（${error.message}）`;
  return error instanceof Error ? error.message : String(error);
}

/**
 * Reference Host adoption: read the pinned source, then read the Host's current copy again just
 * before preparing the command, so a replaced or removed version is never adopted.
 */
export async function prepareProcessAdoption(
  read: (artifactId: string) => Artifact<unknown> | undefined,
  finance: unknown,
  request: ProcessValueRequest,
) {
  const source = read(request.pin.artifactId);
  if (!source) throw new CalculationError('source-version-unavailable');
  const value = await readSavedProcessValue(source, request);
  const current = read(request.pin.artifactId);
  if (!current) throw new CalculationError('source-version-unavailable');
  if (canonicalJson(await readSavedProcessValue(current, request)) !== canonicalJson(value))
    throw new CalculationError('source-hash-mismatch');
  return { value, command: prepareProcessValueAdoption(finance, value) };
}

export type AdoptionStatus =
  | { state: 'current'; revision: number }
  | { state: 'newer-version'; revision: number; latestRevision: number }
  | { state: 'unavailable'; message: string };

/** Re-verify every adopted cell against its retained source version. */
export async function inspectProcessAdoptions(
  finance: FinanceContent,
  read: (artifactId: string) => Artifact<unknown> | undefined,
) {
  const rows = finance.drivers.flatMap((driver) =>
    driver.inputs.flatMap(({ periodKey, value }) =>
      'processBinding' in value ? [{ driverId: driver.id, periodKey, value }] : [],
    ),
  );
  return Promise.all(
    rows.map(async (row) => {
      let status: AdoptionStatus;
      try {
        const source = read(row.value.processBinding.pin.artifactId);
        if (!source) throw new CalculationError('source-version-unavailable');
        const checked = await verifyAdoptedProcessValue(source, row.value);
        status = checked.newerVersion
          ? {
              state: 'newer-version',
              revision: checked.revision,
              latestRevision: checked.latestRevision,
            }
          : { state: 'current', revision: checked.revision };
      } catch (error) {
        status = { state: 'unavailable', message: describeAdoptionError(error) };
      }
      return { ...row, status };
    }),
  );
}
