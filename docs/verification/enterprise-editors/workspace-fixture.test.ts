import { describe, expect, it } from 'vitest';
import { commitVersion, createArtifact } from '@editor-platform/artifact-core';
import fixture from '../../../tests/fixtures/enterprise-editors.json';
import {
  expenseProcessExample,
  prepareSavedProcessComparison,
  readProcessMetric,
} from '@editor-platform/business-process-core';
import { evaluateInvestment, shiftMonth } from '@editor-platform/business-finance-core';

describe('expense comparison feeding Finance investment arithmetic', () => {
  it.each(fixture.cases)('$id', async ({ claims, avoidance, operatingYen, expected }) => {
    const model = expenseProcessExample(claims, avoidance);
    model.comparisons[0].inputs.additionalOperatingCost = {
      state: 'observed',
      decimal: operatingYen,
    };
    const { comparisonId, caseSet, periodKey, horizonMonths } = fixture.process;
    expect(model.comparisons[0].cohortId).toBe(caseSet);
    const artifact = await commitVersion(
      createArtifact('business-process', 'Fixture', model),
      null,
      null,
    );
    const saved = JSON.parse(
      JSON.stringify(
        await prepareSavedProcessComparison(artifact, artifact.versions[0].versionId, comparisonId),
      ),
    );
    const target = { comparisonId, periodKey };
    const hours = await readProcessMetric(saved, {
      ...target,
      metricId: 'saved-labor-hours',
    });
    const gross = await readProcessMetric(saved, {
      ...target,
      metricId: 'avoidable-labor-cost',
    });
    const cost = await readProcessMetric(saved, {
      ...target,
      metricId: 'incremental-operating-cost',
    });
    const investment = await readProcessMetric(saved, {
      ...target,
      metricId: 'one-off-investment',
    });

    expect(hours).toMatchObject({
      decimal: expected.savedHumanHours,
      unit: 'person-hour',
      state: 'observed',
    });
    expect(gross).toMatchObject({
      decimal: expected.grossYen,
      unit: 'currency:JPY:0',
      state: 'estimated',
    });
    expect(cost).toMatchObject({
      decimal: operatingYen,
      unit: 'currency:JPY:0',
    });
    expect(investment).toMatchObject({
      decimal: fixture.process.initialInvestmentYen,
      unit: 'currency:JPY:0',
    });
    for (const metric of [hours, gross, cost, investment]) {
      expect(metric.basisHash).toBe(saved.basisHash);
    }
    await expect(
      readProcessMetric(saved, {
        ...target,
        periodKey: '2026-07',
        metricId: gross.metricId,
      }),
    ).rejects.toThrow('missing-metric-target');

    // Supply declared constant forecast inputs for arithmetic only.
    // The production typed forecast conversion is a separate implementation.
    expect(
      evaluateInvestment(
        investment.decimal,
        Array.from({ length: horizonMonths }, () => ({
          savings: gross.decimal,
          operatingCost: cost.decimal,
        })),
      ),
    ).toMatchObject({
      roiPercent: expected.roiPercent,
      paybackMonths: expected.paybackMonth,
    });
  });
});
// These cases validate arithmetic for an explicitly supplied forecast, not the production binding.
describe('monthly forecast inputs feeding investment arithmetic', () => {
  it.each(fixture.forecast.timingCases)('$id', async (timing) => {
    const source = fixture.cases.find((entry) => entry.id === timing.withCase);
    if (!source) throw new Error('Missing source case');
    const { comparisonId, periodKey, horizonMonths, initialInvestmentYen } = fixture.process;
    const { firstMonth, endExclusive, investmentPaymentMonth } = fixture.forecast;
    expect(shiftMonth(firstMonth, horizonMonths)).toBe(endExclusive);
    // The current core accepts a single initial payment at the beginning of the horizon.
    expect(investmentPaymentMonth).toBe(firstMonth);
    expect(fixture.forecast.investmentRule).toBe('once-at-month-start');
    const fixedSavings = async (claims: number) => {
      const sourceModel = expenseProcessExample(claims, source.avoidance);
      const sourceArtifact = await commitVersion(
        createArtifact('business-process', 'Forecast source', sourceModel),
        null,
        null,
      );
      const record = await prepareSavedProcessComparison(
        sourceArtifact,
        sourceArtifact.versions[0].versionId,
        comparisonId,
      );
      return (
        await readProcessMetric(record, {
          comparisonId,
          periodKey,
          metricId: 'avoidable-labor-cost',
        })
      ).decimal;
    };
    const base = await fixedSavings(source.claims);
    const newSavings =
      timing.plannedClaims === undefined ? base : await fixedSavings(timing.plannedClaims);
    const start = timing.savingsStartMonth ?? fixture.forecast.effectStartMonth;
    const cashEvents: { month: string; amount: string }[] = [];
    const periods = Array.from({ length: horizonMonths }, (_, offset) => {
      const month = shiftMonth(firstMonth, offset);
      if (month === investmentPaymentMonth)
        cashEvents.push({ month, amount: initialInvestmentYen });
      return {
        savings:
          month < start
            ? '0'
            : timing.changeMonth && month >= timing.changeMonth
              ? newSavings
              : base,
        operatingCost: month < fixture.forecast.operatingStartMonth ? '0' : source.operatingYen,
      };
    });
    expect(cashEvents).toEqual([{ month: investmentPaymentMonth, amount: initialInvestmentYen }]);
    if (timing.expected.totalSavingsYen !== undefined)
      expect(periods.reduce((sum, p) => sum + BigInt(p.savings), 0n).toString()).toBe(
        timing.expected.totalSavingsYen,
      );
    if (timing.expected.totalInvestmentYen !== undefined) {
      expect(cashEvents).toHaveLength(timing.expected.cashEvents);
      expect(cashEvents[0].amount).toBe(timing.expected.totalInvestmentYen);
    }
    expect(evaluateInvestment(cashEvents[0].amount, periods)).toMatchObject({
      roiPercent: timing.expected.roiPercent,
      paybackMonths: timing.expected.paybackMonth,
    });
  });
});
