import type { Artifact } from '@editor-platform/artifact-core';
import { prepareSavedProcessComparison } from '@editor-platform/business-process-core';
import { evaluateInvestment, shiftMonth } from '@editor-platform/business-finance-core';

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
  const read = (
    id: 'avoidable-labor-cost' | 'incremental-operating-cost' | 'one-off-investment',
  ) => {
    const metric = comparison.result.metrics.find((entry) => entry.metricId === id);
    if (!metric || !('decimal' in metric)) throw new Error(`指標 ${id} の根拠を確定してください。`);
    if (metric.state === 'estimated' && !chosen.allowEstimated)
      throw new Error('推定値を使う場合は許可を指定してください。');
    return metric.decimal;
  };
  const savings = read('avoidable-labor-cost');
  const cost = read('incremental-operating-cost');
  const investment = read('one-off-investment');
  const periods = months.map((month) => ({
    month,
    savings: month >= chosen.effectStart ? savings : '0',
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
    estimated: comparison.result.metrics.some((metric) => metric.state === 'estimated'),
    periods,
    ...evaluateInvestment(investment, periods),
  };
}
