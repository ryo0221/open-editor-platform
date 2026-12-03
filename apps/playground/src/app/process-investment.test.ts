import { expect, test } from 'vitest';
import { commitVersion, createArtifact, updateDraft } from '@editor-platform/artifact-core';
import {
  expenseProcessExample,
  readSavedProcessSaving,
} from '@editor-platform/business-process-core';
import {
  assertFinanceContent,
  evaluateFinance,
  prepareFinanceRun,
  prepareProcessSavingAdoption,
  subscriptionFinanceExample,
} from '@editor-platform/business-finance-core';
import { processInvestmentForecast } from './process-investment';

test('adopts gross savings into one exact monthly input and retains the immutable source in the run', async () => {
  const original = await commitVersion(
    createArtifact('business-process', 'expense', expenseProcessExample()),
    null,
    null,
  );
  const { versionId, contentHash } = original.versions[0];
  const pin = { artifactId: original.id, versionId, contentHash };
  const finance = subscriptionFinanceExample();
  const chosen = await readSavedProcessSaving(original, pin, 'expense-comparison', '2026-06', true);
  expect(chosen).toMatchObject({
    state: 'estimated',
    decimal: '150000',
    processSaving: {
      pin: { ...pin, revision: 1 },
      selector: { comparisonId: 'expense-comparison', periodKey: '2026-06' },
    },
  });
  const command = prepareProcessSavingAdoption(finance, chosen);
  const draft = command.apply(finance);
  const stored = JSON.parse(JSON.stringify(draft));
  assertFinanceContent(stored);
  expect(stored.drivers.at(-1)).toMatchObject({
    meaning: 'gross-avoidable-cash',
    inputs: [{ periodKey: '2026-06', value: chosen }],
  });
  expect(
    evaluateFinance(stored).series.find(({ id }) => id === 'process-gross-saving')?.values,
  ).toMatchObject([
    { state: 'estimated', decimal: '150000' },
    { state: 'unknown' },
    { state: 'unknown' },
  ]);
  expect(
    (await prepareFinanceRun(stored)).inputs.drivers.find(({ id }) => id === 'process-gross-saving')
      ?.inputs[0].value,
  ).toEqual(chosen);
  expect(prepareProcessSavingAdoption(stored, chosen).apply(stored)).toEqual(stored);
  await expect(
    readSavedProcessSaving(original, pin, 'expense-comparison', '2026-07', true),
  ).rejects.toThrow('incompatible-comparison-period');
  await expect(
    readSavedProcessSaving(original, pin, 'expense-comparison', '2026-06', false),
  ).rejects.toThrow('estimate-approval-required');
  await expect(
    readSavedProcessSaving(
      original,
      { ...pin, contentHash: '0'.repeat(64) },
      'expense-comparison',
      '2026-06',
      true,
    ),
  ).rejects.toThrow('source-hash-mismatch');
  expect(() =>
    prepareProcessSavingAdoption(finance, {
      ...chosen,
      processSaving: { ...chosen.processSaving, unit: 'currency:USD:2' },
    }),
  ).toThrow('process-saving-unit-mismatch');
  expect(() => command.apply({ ...finance, id: 'other-plan' })).toThrow('stale-edit');
});

test('uses the exact saved comparison, with an explicit effective month and single capital payment', async () => {
  const original = expenseProcessExample();
  const first = await commitVersion(
    createArtifact('business-process', 'expense', original),
    null,
    null,
  );
  const revised = expenseProcessExample();
  const { baseline, candidate } = revised.comparisons[0].inputs;
  for (const workload of [baseline, candidate]) {
    workload.totalCases = 480;
    workload.counts[0].cases = 480;
  }
  const second = await commitVersion(updateDraft(first, revised), null, null);
  const input = {
    artifactId: first.id,
    versionId: first.versions[0].versionId,
    comparisonId: 'expense-comparison',
    effectStart: '2026-06',
    operatingStart: '2026-06',
    allowEstimated: true,
    currency: 'JPY',
  };
  const old = await processInvestmentForecast(second, input);
  expect(old).toMatchObject({ roiPercent: '200', paybackMonths: 4, sourceRevision: 1 });
  expect(old.periods.filter((row) => row.initialInvestment !== '0')).toEqual([
    { month: '2026-06', savings: '150000', operatingCost: '0', initialInvestment: '600000' },
  ]);
  expect(
    await processInvestmentForecast(second, { ...input, effectStart: '2026-07' }),
  ).toMatchObject({ roiPercent: '175', paybackMonths: 5 });
  const latest = await processInvestmentForecast(second, {
    ...input,
    versionId: second.versions[1].versionId,
  });
  expect(latest).toMatchObject({ roiPercent: '140', paybackMonths: 5, sourceRevision: 2 });
  expect(old.basisHash).not.toEqual(latest.basisHash);
  const readSaving = (revision: number) => {
    const { versionId, contentHash } = second.versions[revision - 1];
    return readSavedProcessSaving(
      second,
      { artifactId: second.id, versionId, contentHash },
      'expense-comparison',
      '2026-06',
      true,
    );
  };
  const oldSaving = await readSaving(1);
  const newSaving = await readSaving(2);
  expect(oldSaving).toMatchObject({ decimal: '150000', processSaving: { pin: { revision: 1 } } });
  expect(newSaving).toMatchObject({ decimal: '120000', processSaving: { pin: { revision: 2 } } });
  const finance = subscriptionFinanceExample();
  const adopted = prepareProcessSavingAdoption(finance, oldSaving).apply(finance);
  const replaced = prepareProcessSavingAdoption(adopted, newSaving).apply(adopted);
  expect(adopted.drivers.at(-1)?.inputs[0].value).toEqual(oldSaving);
  expect(replaced.drivers.at(-1)?.inputs).toEqual([{ periodKey: '2026-06', value: newSaving }]);
  await expect(processInvestmentForecast(second, { ...input, currency: 'USD' })).rejects.toThrow(
    '通貨',
  );
  await expect(
    processInvestmentForecast(second, { ...input, effectStart: '2027-06' }),
  ).rejects.toThrow('12か月');
  await expect(
    processInvestmentForecast(
      { ...first, versions: [{ ...first.versions[0], contentHash: '0'.repeat(64) }] },
      input,
    ),
  ).rejects.toThrow('source-hash-mismatch');
});

test('starts savings at the later of the selected forecast month and saved effective month', async () => {
  const model = expenseProcessExample();
  const avoidance = model.comparisons[0].inputs.avoidance;
  if (avoidance.state !== 'confirmed')
    throw new Error('fixture requires a confirmed staffing rule');
  avoidance.effectiveMonth = '2026-07';
  const saved = await commitVersion(
    createArtifact('business-process', 'expense', model),
    null,
    null,
  );
  const selection = {
    artifactId: saved.id,
    versionId: saved.versions[0].versionId,
    comparisonId: 'expense-comparison',
    effectStart: '2026-06',
    operatingStart: '2026-06',
    allowEstimated: true,
    currency: 'JPY',
  };
  const july = await processInvestmentForecast(saved, selection);
  expect(july).toMatchObject({
    roiPercent: '175',
    paybackMonths: 5,
    effectStart: '2026-07',
    estimated: true,
  });
  expect(july.periods.slice(0, 2)).toMatchObject([{ savings: '0' }, { savings: '150000' }]);
  await expect(
    processInvestmentForecast(saved, { ...selection, allowEstimated: false }),
  ).rejects.toThrow('推定値');
  await expect(
    processInvestmentForecast(saved, { ...selection, effectStart: '2026-08' }),
  ).resolves.toMatchObject({ roiPercent: '150', paybackMonths: 6, effectStart: '2026-08' });
});

test('allows an estimated source only when specified; unknown values stay unpublishable', async () => {
  const model = expenseProcessExample();
  const inputs = model.comparisons[0].inputs;
  inputs.additionalOperatingCost = { state: 'estimated', decimal: '30000' };
  const first = await commitVersion(
    createArtifact('business-process', 'expense', model),
    null,
    null,
  );
  const selection = {
    artifactId: first.id,
    versionId: first.versions[0].versionId,
    comparisonId: 'expense-comparison',
    effectStart: '2026-06',
    operatingStart: '2026-06',
    allowEstimated: false,
    currency: 'JPY',
  };
  await expect(processInvestmentForecast(first, selection)).rejects.toThrow('推定値');
  await expect(
    processInvestmentForecast(first, { ...selection, allowEstimated: true }),
  ).resolves.toMatchObject({ roiPercent: '140', estimated: true });
  inputs.additionalOperatingCost = { state: 'unknown' };
  const second = await commitVersion(updateDraft(first, model), null, null);
  await expect(
    processInvestmentForecast(second, {
      ...selection,
      versionId: second.versions[1].versionId,
      allowEstimated: true,
    }),
  ).rejects.toThrow('incremental-operating-cost');
});
