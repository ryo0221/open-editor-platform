import { expect, test } from 'vitest';
import { commitVersion, createArtifact, updateDraft } from '@editor-platform/artifact-core';
import {
  expenseProcessExample,
  readSavedProcessValue,
  verifyAdoptedProcessValue,
  type ProcessContent,
} from '@editor-platform/business-process-core';
import {
  assertFinanceContent,
  evaluateFinance,
  prepareFinanceEdit,
  prepareFinanceRun,
  prepareProcessValueAdoption,
  subscriptionFinanceExample,
  type FinanceContent,
} from '@editor-platform/business-finance-core';
import fixture from '../../../../tests/fixtures/enterprise-editors.json';
import {
  inspectProcessAdoptions,
  prepareProcessAdoption,
  processInvestmentForecast,
} from './process-investment';

type Pin = { artifactId: string; versionId: string; contentHash: string };
/** Gross saving for one comparison month. */
const readGrossSaving = (
  artifact: Parameters<typeof readSavedProcessValue>[0],
  pin: Pin,
  comparisonId: string,
  periodKey: string,
  allowEstimated: boolean,
) =>
  readSavedProcessValue(artifact, {
    pin,
    selector: { comparisonId, metricId: 'avoidable-labor-cost', periodKey },
    allowEstimated,
  });

test('adopts gross savings into one exact monthly input and retains the immutable source in the run', async () => {
  const original = await commitVersion(
    createArtifact('business-process', 'expense', expenseProcessExample()),
    null,
    null,
  );
  const { versionId, contentHash } = original.versions[0];
  const pin = { artifactId: original.id, versionId, contentHash };
  const finance = subscriptionFinanceExample();
  const chosen = await readGrossSaving(original, pin, 'expense-comparison', '2026-06', true);
  expect(chosen).toMatchObject({
    state: 'estimated',
    decimal: '150000',
    processBinding: {
      pin: { ...pin, revision: 1 },
      selector: { comparisonId: 'expense-comparison', periodKey: '2026-06' },
    },
  });
  const command = prepareProcessValueAdoption(finance, chosen);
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
  expect(prepareProcessValueAdoption(stored, chosen).apply(stored)).toEqual(stored);
  await expect(
    readGrossSaving(original, pin, 'expense-comparison', '2026-07', true),
  ).rejects.toThrow('incompatible-comparison-period');
  await expect(
    readGrossSaving(original, pin, 'expense-comparison', '2026-06', false),
  ).rejects.toThrow('estimate-approval-required');
  await expect(
    readGrossSaving(
      original,
      { ...pin, contentHash: '0'.repeat(64) },
      'expense-comparison',
      '2026-06',
      true,
    ),
  ).rejects.toThrow('source-hash-mismatch');
  expect(() =>
    prepareProcessValueAdoption(finance, {
      ...chosen,
      processBinding: { ...chosen.processBinding, unit: 'currency:USD:2' },
    }),
  ).toThrow('process-binding-unit-mismatch');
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
    return readGrossSaving(
      second,
      { artifactId: second.id, versionId, contentHash },
      'expense-comparison',
      '2026-06',
      true,
    );
  };
  const oldSaving = await readSaving(1);
  const newSaving = await readSaving(2);
  expect(oldSaving).toMatchObject({ decimal: '150000', processBinding: { pin: { revision: 1 } } });
  expect(newSaving).toMatchObject({ decimal: '120000', processBinding: { pin: { revision: 2 } } });
  const finance = subscriptionFinanceExample();
  const adopted = prepareProcessValueAdoption(finance, oldSaving).apply(finance);
  const replaced = prepareProcessValueAdoption(adopted, newSaving).apply(adopted);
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

const components = fixture.dOperatingComponents.map(({ eventId }) => eventId);
const operatingTotal = fixture.dOperatingComponents
  .reduce((sum, { amountYen }) => sum + BigInt(amountYen), 0n)
  .toString();

/** Case D: the same comparison with an operating cost total made of three named components. */
async function processWithCosts() {
  const content: ProcessContent = expenseProcessExample();
  content.comparisons[0].inputs.additionalOperatingCost = {
    state: 'observed',
    decimal: operatingTotal,
    evidence: 'Synthetic D components',
  };
  const artifact = await commitVersion(
    createArtifact('business-process', 'expense', content),
    null,
    null,
  );
  const { versionId, contentHash } = artifact.versions[0];
  return { artifact, pin: { artifactId: artifact.id, versionId, contentHash } };
}

const operatingRequest = (pin: Pin, economicEventIds?: string[]) => ({
  pin,
  selector: {
    comparisonId: 'expense-comparison',
    metricId: 'incremental-operating-cost' as const,
    periodKey: '2026-06',
  },
  allowEstimated: false,
  ...(economicEventIds ? { economicEventIds } : {}),
});

test('ordinary edits and proposals cannot forge or alter an adopted source', async () => {
  const { artifact, pin } = await processWithCosts();
  const finance = subscriptionFinanceExample();
  const saving = await readGrossSaving(artifact, pin, 'expense-comparison', '2026-06', true);
  const adopted = prepareProcessValueAdoption(finance, saving).apply(finance);
  const driverId = 'process-gross-saving';
  const forged = { ...saving, decimal: '999999' };
  expect(() =>
    prepareFinanceEdit(adopted, [
      { type: 'setInput', driverId, periodKey: '2026-06', value: forged },
    ]),
  ).toThrow('invalid-process-binding');
  expect(() =>
    prepareFinanceEdit(finance, [
      {
        type: 'putDriver',
        driver: {
          id: driverId,
          unit: 'currency:JPY:0',
          kind: 'monthly',
          meaning: 'gross-avoidable-cash',
          inputs: [{ periodKey: '2026-06', value: saving }],
        },
      },
    ]),
  ).toThrow('process-binding-requires-adoption');
  const driver = adopted.drivers.find(({ id }) => id === driverId)!;
  expect(() =>
    prepareFinanceEdit(adopted, [
      {
        type: 'putDriver',
        driver: { ...driver, inputs: [{ periodKey: '2026-06', value: forged }] },
      },
    ]),
  ).toThrow('process-binding-requires-adoption');
  // Replacing the adopted value with another number drops its provenance and is rejected.
  expect(() =>
    prepareFinanceEdit(adopted, [
      {
        type: 'setInput',
        driverId,
        periodKey: '2026-06',
        value: { state: 'confirmed', decimal: '999' },
      },
    ]),
  ).toThrow('process-binding-requires-adoption');
  expect(() =>
    prepareFinanceEdit(adopted, [
      {
        type: 'putDriver',
        driver: {
          ...driver,
          inputs: [{ periodKey: '2026-06', value: { state: 'estimated', decimal: '1' } }],
        },
      },
    ]),
  ).toThrow('process-binding-requires-adoption');
  // Keeping the adoption while editing other parts, or removing it explicitly, is allowed.
  expect(
    prepareFinanceEdit(adopted, [
      {
        type: 'setInput',
        driverId: 'fixed',
        periodKey: '*',
        value: { state: 'estimated', decimal: '1' },
      },
    ])
      .apply(adopted)
      .drivers.find(({ id }) => id === driverId),
  ).toEqual(driver);
  expect(
    prepareFinanceEdit(adopted, [
      { type: 'setInput', driverId, periodKey: '2026-06', value: { state: 'unknown' } },
    ])
      .apply(adopted)
      .drivers.find(({ id }) => id === driverId)?.inputs,
  ).toEqual([{ periodKey: '2026-06', value: { state: 'unknown' } }]);
  expect(() =>
    prepareFinanceEdit(adopted, [
      {
        type: 'putScenario',
        scenario: {
          id: 'lower',
          overrides: [
            { driverId, periodKey: '2026-06', value: { state: 'estimated', decimal: '1' } },
          ],
        },
      },
    ]),
  ).toThrow('process-binding-override');
});

test('rejects an operating cost total and its components in the same month (case D)', async () => {
  const { artifact, pin } = await processWithCosts();
  expect(components).toEqual(['ai-subscription', 'equipment-operation', 'additional-operations']);
  await expect(readSavedProcessValue(artifact, operatingRequest(pin))).rejects.toThrow(
    'missing-economic-events',
  );
  await expect(
    readSavedProcessValue(artifact, operatingRequest(pin, ['ai-subscription', 'ai-subscription'])),
  ).rejects.toThrow('duplicate-economic-event');
  const total = await readSavedProcessValue(artifact, operatingRequest(pin, components));
  expect(total).toMatchObject({
    state: 'confirmed',
    decimal: '30000',
    processBinding: {
      selector: { metricId: 'incremental-operating-cost', periodKey: '2026-06' },
      economicEventIds: [...components].sort(),
    },
  });
  const finance = subscriptionFinanceExample();
  const adopted = prepareProcessValueAdoption(finance, total).apply(finance);
  expect(adopted.drivers.at(-1)).toMatchObject({
    id: 'process-operating-cost',
    meaning: 'incremental-operating-cash',
  });
  // A manual component that counts one of the same events in the adopted month is rejected.
  const component = (periodKey: string) => ({
    id: 'ai-cost',
    unit: 'currency:JPY:0',
    kind: 'monthly' as const,
    economicEventIds: ['ai-subscription'],
    inputs: [{ periodKey, value: { state: 'estimated' as const, decimal: '10000' } }],
  });
  expect(() =>
    prepareFinanceEdit(adopted, [{ type: 'putDriver', driver: component('2026-06') }]),
  ).toThrow('duplicate-cost-event');
  // The same component in another month is a separate counting key.
  const july = prepareFinanceEdit(adopted, [
    { type: 'putDriver', driver: component('2026-07') },
  ]).apply(adopted);
  expect(july.drivers.map(({ id }) => id)).toEqual(expect.arrayContaining(['ai-cost']));
  // Adopting the total for a month where a component already counts the event is rejected too.
  const withComponent = prepareFinanceEdit(finance, [
    { type: 'putDriver', driver: component('2026-06') },
  ]).apply(finance);
  expect(() => prepareProcessValueAdoption(withComponent, total)).toThrow('duplicate-cost-event');
  // A constant component counts in every month.
  expect(() =>
    prepareFinanceEdit(july, [
      {
        type: 'putDriver',
        driver: {
          ...component('*'),
          id: 'ai-constant',
          kind: 'constant',
          economicEventIds: ['equipment-operation'],
        },
      },
    ]),
  ).toThrow('duplicate-cost-event');
  // A scenario override can bring a component into the adopted month.
  const unknownJune = prepareFinanceEdit(adopted, [
    {
      type: 'putDriver',
      driver: {
        ...component('2026-06'),
        inputs: [{ periodKey: '2026-06', value: { state: 'unknown' } }],
      },
    },
  ]).apply(adopted);
  expect(() =>
    prepareFinanceEdit(unknownJune, [
      {
        type: 'putScenario',
        scenario: {
          id: 'with-ai',
          overrides: [
            {
              driverId: 'ai-cost',
              periodKey: '2026-06',
              value: { state: 'estimated', decimal: '1' },
            },
          ],
        },
      },
    ]),
  ).toThrow('duplicate-cost-event');
  // Alternative scenarios are separate calculations: each may count the event through a
  // different driver, as long as no single calculation counts it twice.
  const tagged = (id: string) => ({
    id,
    unit: 'currency:JPY:0',
    kind: 'monthly' as const,
    economicEventIds: ['subscription'],
    inputs: [],
  });
  const alternatives = prepareFinanceEdit(finance, [
    { type: 'putDriver', driver: tagged('vendor-a') },
    { type: 'putDriver', driver: tagged('vendor-b') },
    {
      type: 'putScenario',
      scenario: {
        id: 'with-a',
        overrides: [
          {
            driverId: 'vendor-a',
            periodKey: '2026-06',
            value: { state: 'estimated', decimal: '1' },
          },
        ],
      },
    },
    {
      type: 'putScenario',
      scenario: {
        id: 'with-b',
        overrides: [
          {
            driverId: 'vendor-b',
            periodKey: '2026-06',
            value: { state: 'estimated', decimal: '1' },
          },
        ],
      },
    },
  ]).apply(finance);
  expect(alternatives.scenarios.map(({ id }) => id)).toEqual(
    expect.arrayContaining(['with-a', 'with-b']),
  );
  expect(() =>
    prepareFinanceEdit(alternatives, [
      {
        type: 'putScenario',
        scenario: {
          id: 'with-both',
          overrides: [
            {
              driverId: 'vendor-a',
              periodKey: '2026-06',
              value: { state: 'estimated', decimal: '1' },
            },
            {
              driverId: 'vendor-b',
              periodKey: '2026-06',
              value: { state: 'estimated', decimal: '1' },
            },
          ],
        },
      },
    ]),
  ).toThrow('duplicate-cost-event');
  // Clearing a base component only in a scenario does not stop the base plan from counting it.
  const baseComponent = prepareFinanceEdit(finance, [
    { type: 'putDriver', driver: component('2026-06') },
  ]).apply(finance);
  const cleared = prepareFinanceEdit(baseComponent, [
    {
      type: 'putScenario',
      scenario: {
        id: 'without-ai',
        overrides: [{ driverId: 'ai-cost', periodKey: '2026-06', value: { state: 'unknown' } }],
      },
    },
  ]).apply(baseComponent);
  expect(() => prepareProcessValueAdoption(cleared, total)).toThrow('duplicate-cost-event');
  // An operating total cannot be typed by hand, because its components would be unknown.
  expect(() =>
    prepareFinanceEdit(adopted, [
      {
        type: 'setInput',
        driverId: 'process-operating-cost',
        periodKey: '2026-07',
        value: { state: 'estimated', decimal: '30000' },
      },
    ]),
  ).toThrow('unbound-operating-cost');
  // A recurring event must not repeat a one-off capital payment.
  const withCapital: FinanceContent = {
    ...finance,
    capitalEvents: [
      {
        id: 'ai-subscription',
        month: '2026-06',
        amount: { state: 'confirmed', decimal: '600000' },
      },
    ],
  };
  expect(() => prepareProcessValueAdoption(withCapital, total)).toThrow('duplicate-cost-event');
});

test('keeps the adopted old version through save and reload, and reports a newer source version', async () => {
  const { artifact, pin } = await processWithCosts();
  const saving = await readGrossSaving(artifact, pin, 'expense-comparison', '2026-06', true);
  const total = await readSavedProcessValue(artifact, operatingRequest(pin, components));
  const plan = createArtifact('business-finance', 'plan', subscriptionFinanceExample());
  let content = plan.draft.content as FinanceContent;
  content = prepareProcessValueAdoption(content, saving).apply(content);
  content = prepareProcessValueAdoption(content, total).apply(content);
  const saved = await commitVersion(updateDraft(plan, content), null, 'adopted');
  const reloaded = JSON.parse(JSON.stringify(saved.versions[0].content)) as FinanceContent;
  assertFinanceContent(reloaded);
  expect(reloaded).toEqual(content);

  const revised: ProcessContent = expenseProcessExample();
  const { baseline, candidate } = revised.comparisons[0].inputs;
  for (const workload of [baseline, candidate]) {
    workload.totalCases = 480;
    workload.counts[0].cases = 480;
  }
  const newer = await commitVersion(updateDraft(artifact, revised), null, null);
  const rows = await inspectProcessAdoptions(reloaded, (id) =>
    id === newer.id ? newer : undefined,
  );
  expect(rows.map(({ periodKey, value, status }) => [periodKey, value.decimal, status])).toEqual([
    ['2026-06', '150000', { state: 'newer-version', revision: 1, latestRevision: 2 }],
    ['2026-06', '30000', { state: 'newer-version', revision: 1, latestRevision: 2 }],
  ]);
  expect(await verifyAdoptedProcessValue(artifact, saving)).toEqual({
    revision: 1,
    latestRevision: 1,
    newerVersion: false,
  });
  // Tampering with a saved adoption, or losing the source version, is a diagnostic, not a value.
  await expect(verifyAdoptedProcessValue(newer, { ...saving, decimal: '160000' })).rejects.toThrow(
    'adopted-value-mismatch',
  );
  const lost = { ...newer, versions: newer.versions.slice(1) };
  const [status] = await inspectProcessAdoptions(reloaded, () => lost);
  expect(status.status).toMatchObject({ state: 'unavailable' });

  // Adoption re-reads the Host's current copy and refuses a version that disappeared meanwhile.
  let reads = 0;
  await expect(
    prepareProcessAdoption(() => (reads++ ? lost : newer), reloaded, {
      pin,
      selector: {
        comparisonId: 'expense-comparison',
        metricId: 'avoidable-labor-cost',
        periodKey: '2026-06',
      },
      allowEstimated: true,
    }),
  ).rejects.toThrow('source-hash-mismatch');
  const fresh = await prepareProcessAdoption(() => newer, reloaded, {
    pin: {
      artifactId: newer.id,
      versionId: newer.versions[1].versionId,
      contentHash: newer.versions[1].contentHash,
    },
    selector: {
      comparisonId: 'expense-comparison',
      metricId: 'avoidable-labor-cost',
      periodKey: '2026-06',
    },
    allowEstimated: true,
  });
  expect(
    fresh.command.apply(reloaded).drivers.find(({ meaning }) => meaning === 'gross-avoidable-cash')
      ?.inputs,
  ).toEqual([{ periodKey: '2026-06', value: fresh.value }]);
  expect(fresh.value.decimal).toBe('120000');
});
