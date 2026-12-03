import { describe, expect, it } from 'vitest';
import { contentHash } from '@editor-platform/artifact-core';
import {
  add,
  decimal,
  formatDecimal,
  multiply,
  quantize,
  subtract,
} from '@editor-platform/calculation-core';
import { EditorSession } from '@editor-platform/editor-core';
import {
  createFinanceRunLibrary,
  inspectFinanceRunLibrary,
  retainFinanceRun,
  verifyFinanceRunLibrary,
} from './run-library';
import {
  breakEvenQuantity,
  breakEvenUnits,
  evaluateFinance,
  evaluateFinanceSensitivity,
  evaluateInvestment,
  prepareFinanceEdit,
  prepareFinanceRun,
  selectFinancePublicationValues,
  subscriptionFinanceExample,
  summarizeFinance,
  verifyFinanceRun,
  type InputValue,
  type Value,
} from './index';

const val = (value: Value) => ('decimal' in value ? value.decimal : value.code);
const known = (decimal: string): InputValue => ({ state: 'confirmed', decimal });

describe('business finance simulation', () => {
  it('keeps income recognition separate from cash settlements and tracks amounts outside the horizon', () => {
    const model = subscriptionFinanceExample();
    const base = evaluateFinance(model);
    expect(base.months.map((m) => val(m.operatingProfit))).toEqual(['100000', '100000', '100000']);
    expect(base.months.map((m) => val(m.closingCash))).toEqual(['-100000', '0', '100000']);
    expect(base.unpaid).toEqual([
      {
        key: '["account","sales-account","2026-08"]',
        periodKey: '2026-09',
        direction: 'in',
        amount: { state: 'known', decimal: '500000' },
      },
    ]);
    expect(
      summarizeFinance(base, 4, 'quarter').map((r) => [
        r.periodKey,
        r.partial,
        val(r.closingCash),
        val(r.operatingProfit),
      ]),
    ).toEqual([
      ['2026-04', true, '-100000', '100000'],
      ['2026-07', true, '100000', '200000'],
    ]);
    expect(breakEvenUnits('5000', '1000', '300000', true)).toEqual({
      state: 'known',
      decimal: '75',
    });
    expect(breakEvenUnits('1000', '1000', '300000', true).state).toBe('unavailable');
  });

  it('converts different rate units before calculating a continuous break-even quantity', () => {
    const money = subscriptionFinanceExample().money;
    const price = { decimal: '5000', unit: 'currency:JPY:0/hour' };
    const cost = { decimal: '10', unit: 'currency:JPY:0/minute' };
    expect(breakEvenQuantity(price, cost, '300000', 'hour', money)).toEqual({
      state: 'known',
      decimal: '68.18181818',
    });
    expect(breakEvenQuantity(price, cost, '300000', 'minute', money)).toEqual({
      state: 'known',
      decimal: '4090.90909091',
    });
    expect(() => breakEvenQuantity(price, cost, '300000', 'count', money)).toThrow('unit-mismatch');
    expect(
      breakEvenQuantity(
        { decimal: '5000', unit: 'currency:JPY:0/count' },
        { decimal: '1000', unit: 'currency:JPY:0/count' },
        '300001',
        'count',
        money,
      ),
    ).toEqual({ state: 'known', decimal: '76' });
  });

  it.each(['half-even', 'half-up', 'floor', 'ceil'] as const)(
    'finds the first count with nonnegative monthly profit under %s rounding',
    (rounding) => {
      for (const minorScale of [0, 2]) {
        const money = { currency: 'JPY', minorScale, rounding };
        const unit = `currency:JPY:${minorScale}/count`;
        const round = (amount: ReturnType<typeof decimal>) =>
          quantize(amount, minorScale, rounding);
        // Compare with an independent ascending scan using the monthly account rule.
        for (let p = 1; p <= 15; p++) {
          const price = { coefficient: BigInt(p), scale: minorScale + 1 };
          for (let c = 0; c < p; c++) {
            const cost = { coefficient: BigInt(c), scale: minorScale + 1 };
            for (const f of [4n, 8n, 20n]) {
              const fixed = { coefficient: f, scale: minorScale + 1 };
              const roundedFixed = round(fixed);
              const profit = (n: bigint) =>
                subtract(
                  round(multiply({ coefficient: n, scale: 0 }, price)),
                  add(round(multiply({ coefficient: n, scale: 0 }, cost)), roundedFixed),
                ).coefficient;
              let first = 0n;
              while (profit(first) < 0n) first++;
              expect(
                breakEvenQuantity(
                  { decimal: formatDecimal(price), unit },
                  { decimal: formatDecimal(cost), unit },
                  formatDecimal(fixed),
                  'count',
                  money,
                ),
              ).toEqual({ state: 'known', decimal: String(first) });
            }
          }
        }
      }
    },
  );

  it('finds the rounded break-even count even when a tiny margin spans billions of counts', () => {
    const money = subscriptionFinanceExample().money;
    const unit = 'currency:JPY:0/count';
    expect(
      breakEvenQuantity(
        { decimal: '0.000000000001', unit },
        { decimal: '0', unit },
        '1',
        'count',
        money,
      ),
    ).toEqual({ state: 'known', decimal: '500000000001' });
  });

  it.each([
    {
      price: `${3n * 10n ** 32n}.1`,
      cost: '0',
      fixed: String(10n ** 33n),
      firstOverflow: 4,
      count: 10,
    },
    {
      price: String(6n * 10n ** 32n),
      cost: `${3n * 10n ** 32n}.1`,
      fixed: String(10n ** 33n),
      firstOverflow: 4,
      count: 10,
    },
    {
      price: `${4n * 10n ** 31n}.01`,
      cost: '0',
      fixed: String(95n * 10n ** 31n),
      firstOverflow: 24,
      count: 100,
    },
  ])('skips overflowing account amounts before a valid break-even at $count', (example) => {
    const model = subscriptionFinanceExample();
    for (const [id, value] of Object.entries({
      price: example.price,
      'unit-cost': example.cost,
      fixed: example.fixed,
    }))
      model.drivers.find((driver) => driver.id === id)!.inputs[0].value = known(value);
    const quantity = model.drivers.find(({ id }) => id === 'quantity')!;
    const monthlyProfit = (count: number) => {
      quantity.inputs[0].value = known(String(count));
      return evaluateFinance(model).months[0].operatingProfit;
    };
    const unit = 'currency:JPY:0/count';
    expect(
      breakEvenQuantity(
        { decimal: example.price, unit },
        { decimal: example.cost, unit },
        example.fixed,
        'count',
        model.money,
      ),
    ).toEqual({ state: 'known', decimal: String(example.count) });
    expect(monthlyProfit(example.firstOverflow)).toMatchObject({
      state: 'error',
      code: 'numeric-overflow',
    });
    for (let count = 0; count < example.count; count++) {
      const profit = monthlyProfit(count);
      if ('decimal' in profit) expect(decimal(profit.decimal).coefficient).toBeLessThan(0n);
    }
    const profit = monthlyProfit(example.count);
    expect(profit.state).toBe('known');
    expect(decimal(val(profit)).coefficient).toBeGreaterThanOrEqual(0n);
  });

  it('stops when an account amount cannot fit even after removing every fractional digit', () => {
    const unit = 'currency:JPY:0/count';
    expect(() =>
      breakEvenQuantity(
        { decimal: `${9n * 10n ** 32n}.1`, unit },
        { decimal: '0', unit },
        String(91n * 10n ** 32n),
        'count',
        subscriptionFinanceExample().money,
      ),
    ).toThrow('numeric-overflow');
  });

  it.each([
    { price: 2n * 10n ** 33n, cost: '0.25', fixed: '0.5', count: 2, profit: 4n * 10n ** 33n - 1n },
    {
      price: 2n * 10n ** 33n,
      cost: '0.25',
      fixed: String(2n * 10n ** 33n),
      count: 4,
      profit: 6n * 10n ** 33n - 1n,
    },
  ])('checks operating profit and total costs at the first bookable count ($count)', (example) => {
    const currency = 'currency:USD:2';
    const unit = `${currency}/count`;
    const model = subscriptionFinanceExample();
    model.money = { currency: 'USD', minorScale: 2, rounding: 'half-even' };
    for (const series of [...model.drivers, ...model.formulas])
      series.unit = series.unit.replace('currency:JPY:0', currency);
    for (const [id, amount] of Object.entries({
      price: String(example.price),
      'unit-cost': example.cost,
      fixed: example.fixed,
    }))
      model.drivers.find((driver) => driver.id === id)!.inputs[0].value = known(amount);
    const quantity = model.drivers.find(({ id }) => id === 'quantity')!;
    expect(
      breakEvenQuantity(
        { decimal: String(example.price), unit },
        { decimal: example.cost, unit },
        example.fixed,
        'count',
        model.money,
      ),
    ).toEqual({ state: 'known', decimal: String(example.count) });
    for (let count = 0; count <= example.count; count++) {
      quantity.inputs[0].value = known(String(count));
      const profit = evaluateFinance(model).months[0].operatingProfit;
      if (count === example.count)
        expect(profit).toEqual({ state: 'known', decimal: String(example.profit) });
      else if ('decimal' in profit) expect(decimal(profit.decimal).coefficient).toBeLessThan(0n);
    }
    quantity.inputs[0].value = known(String(example.count - 1));
    const month = evaluateFinance(model).months[0];
    expect([month.revenue.state, month.variableCost.state, month.fixedCost.state]).toEqual([
      'known',
      'known',
      'known',
    ]);
    expect(month.operatingProfit).toEqual({ state: 'error', code: 'numeric-overflow' });
  });

  it.each([
    ['half-even', '6'],
    ['half-up', '5'],
    ['floor', '6'],
    ['ceil', '5'],
  ] as const)('finds the necessary rounded cost residue with %s', (rounding, count) => {
    const unit = 'currency:USD:2/count';
    expect(
      breakEvenQuantity(
        { decimal: String(5n * 10n ** 32n), unit },
        { decimal: '0.005', unit },
        '0.97',
        'count',
        { currency: 'USD', minorScale: 2, rounding },
      ),
    ).toEqual({ state: 'known', decimal: count });
  });

  it('stops when the rounded profit cannot be booked at any profitable count', () => {
    const unit = 'currency:USD:2/count';
    expect(() =>
      breakEvenQuantity(
        { decimal: String(2n * 10n ** 33n), unit },
        { decimal: '0', unit },
        '0.5',
        'count',
        { currency: 'USD', minorScale: 2, rounding: 'half-even' },
      ),
    ).toThrow('numeric-overflow');
  });

  it('finds a bookable cost total across a long interval of overflowing totals', () => {
    const unit = 'currency:USD:2/count';
    const expected = 10n ** 33n + 10n ** 21n + 10n ** 12n;
    expect(
      breakEvenQuantity(
        { decimal: '1', unit },
        { decimal: '0.000000000001', unit },
        String(10n ** 33n + 5n * 10n ** 11n),
        'count',
        { currency: 'USD', minorScale: 2, rounding: 'floor' },
      ),
    ).toEqual({ state: 'known', decimal: String(expected) });
  });

  it.each([
    { costRate: '0', costUnit: 'currency:JPY:0/count', count: 3, profit: '0' },
    {
      costRate: '0.000000000001',
      costUnit: 'currency:JPY:0/count*mm/cm',
      count: 30,
      profit: '45',
    },
  ])('finds the first count whose compound rate amounts can be booked ($count)', (example) => {
    const model = subscriptionFinanceExample();
    const price = model.drivers.find(({ id }) => id === 'price')!;
    const cost = model.drivers.find(({ id }) => id === 'unit-cost')!;
    const fixed = model.drivers.find(({ id }) => id === 'fixed')!;
    const quantity = model.drivers.find(({ id }) => id === 'quantity')!;
    price.unit = 'currency:JPY:0/count*minute/hour';
    price.inputs[0].value = known('100');
    cost.unit = example.costUnit;
    cost.inputs[0].value = known(example.costRate);
    fixed.inputs[0].value = known('5');
    expect(
      breakEvenQuantity(
        { decimal: '100', unit: price.unit },
        { decimal: example.costRate, unit: cost.unit },
        '5',
        'count',
        model.money,
      ),
    ).toEqual({ state: 'known', decimal: String(example.count) });

    const monthlyProfit = (count: number) => {
      quantity.inputs[0].value = known(String(count));
      return evaluateFinance(model).months[0].operatingProfit;
    };
    expect(monthlyProfit(1)).toMatchObject({ state: 'error', code: 'explicit-rounding-required' });
    if (example.count === 30)
      expect(monthlyProfit(3)).toMatchObject({ state: 'error', code: 'numeric-overflow' });
    for (let count = 0; count < example.count; count++) {
      const profit = monthlyProfit(count);
      if ('decimal' in profit) expect(decimal(profit.decimal).coefficient).toBeLessThan(0n);
    }
    expect(monthlyProfit(example.count)).toEqual({ state: 'known', decimal: example.profit });
  });

  it('counts an opening receivable, capital payments and depreciation independently', () => {
    const model = subscriptionFinanceExample();
    const yen = 'currency:JPY:0';
    model.openingSettlements.push({
      id: 'opening-invoice',
      month: '2026-06',
      direction: 'in',
      amount: known('50000'),
    });
    model.drivers.push({
      id: 'depreciation-value',
      unit: yen,
      kind: 'constant',
      inputs: [{ periodKey: '*', value: known('20000') }],
    });
    model.accounts.push({
      id: 'depreciation',
      kind: 'depreciation',
      seriesId: 'depreciation-value',
    });
    model.capitalEvents[0].depreciationAccountId = 'depreciation';
    const june = evaluateFinance(model).months[0];
    expect([june.cashIn, june.cashOut, june.operatingProfit].map(val)).toEqual([
      '50000',
      '600000',
      '80000',
    ]);
    model.timing.push({ accountId: 'depreciation', offset: 0 });
    expect(() => evaluateFinance(model)).toThrow('invalid-or-duplicate-settlement');
    model.timing.pop();
    model.timing.push({ ...model.timing[0] });
    expect(() => evaluateFinance(model)).toThrow('invalid-or-duplicate-settlement');
  });

  it('validates cycles and lags and reports missing and zero division precisely', () => {
    const model = subscriptionFinanceExample();
    model.formulas.push({
      id: 'counter',
      unit: 'count',
      expression: {
        op: 'add',
        left: { op: 'field', id: 'previous' },
        right: { op: 'literal', type: { kind: 'decimal', unit: 'count' }, value: '1' },
      },
      reads: [{ id: 'previous', seriesId: 'counter', lag: 1, opening: known('0') }],
    });
    expect(
      evaluateFinance(model)
        .series.find((item) => item.id === 'counter')
        ?.values.map(val),
    ).toEqual(['1', '2', '3']);
    model.formulas[2].reads[0].lag = 0;
    delete model.formulas[2].reads[0].opening;
    expect(() => evaluateFinance(model)).toThrow('formula-cycle');
    model.formulas[2] = {
      id: 'counter',
      unit: 'count',
      expression: {
        op: 'divide',
        left: { op: 'field', id: 'q' },
        right: { op: 'literal', type: { kind: 'decimal', unit: 'dimensionless' }, value: '0' },
        scale: 8,
        rounding: 'half-even',
      },
      reads: [{ id: 'q', seriesId: 'quantity', lag: 0 }],
    };
    expect(
      evaluateFinance(model).series.find((item) => item.id === 'counter')?.values[0],
    ).toMatchObject({ state: 'error', code: 'division-by-zero' });
    model.drivers.find((d) => d.id === 'quantity')!.inputs = [];
    expect(evaluateFinance(model).months[0].revenue).toMatchObject({
      state: 'unknown',
      code: 'missing-input',
    });
  });

  it('compares scenarios, varies one input and uses native history for edits', () => {
    const doc = subscriptionFinanceExample();
    expect(val(evaluateFinance(doc, 'optimistic').months[0].operatingProfit)).toBe('180000');
    expect(val(evaluateFinance(doc, 'pessimistic').months[0].operatingProfit)).toBe('0');
    const samples = ['75', '80', '90', '100', '120'].map(known);
    expect(
      evaluateFinanceSensitivity(doc, undefined, 'quantity', '*', samples).map((r) =>
        val(r.months[0].operatingProfit),
      ),
    ).toEqual(['0', '20000', '60000', '100000', '180000']);
    const session = new EditorSession(doc);
    const operation = prepareFinanceEdit(doc, [
      { type: 'setInput', driverId: 'quantity', periodKey: '*', value: known('120') },
    ]);
    session.execute(operation);
    expect(val(evaluateFinance(session.content).months[0].operatingProfit)).toBe('180000');
    expect(() => operation.apply(session.content)).toThrow('stale-edit');
    session.undo();
    expect(val(evaluateFinance(session.content).months[0].operatingProfit)).toBe('100000');
    session.redo();
    expect(val(evaluateFinance(session.content).months[0].operatingProfit)).toBe('180000');
  });

  it('reproduces the retained run after model and scenario changes, and distinguishes invalid and unavailable data', async () => {
    const doc = subscriptionFinanceExample();
    const run = await prepareFinanceRun(doc, 'optimistic');
    const edited = prepareFinanceEdit(doc, [
      { type: 'setInput', driverId: 'price', periodKey: '*', value: known('6000') },
      { type: 'removeScenario', id: 'optimistic' },
    ]).apply(doc);
    await expect(prepareFinanceRun(edited, 'optimistic')).rejects.toThrow('missing-scenario');
    expect(await verifyFinanceRun(JSON.parse(JSON.stringify(run)))).toEqual(run);
    const { inputs, ...incomplete } = run;
    await expect(verifyFinanceRun(incomplete)).rejects.toThrow('missing-run-inputs');
    await expect(
      verifyFinanceRun({
        ...run,
        inputs: { ...inputs, calendar: { ...inputs.calendar, startMonth: '2026-07' } },
      }),
    ).rejects.toThrow('input-hash-mismatch');
    await expect(verifyFinanceRun({ ...run, resultHash: '0'.repeat(64) })).rejects.toThrow(
      'result-hash-mismatch',
    );
    const engineVersion = 'business-finance/99';
    const basisHash = await contentHash({
      inputSnapshotHash: run.inputSnapshotHash,
      engineVersion,
    });
    const resultHash = await contentHash({ basisHash, values: run.values });
    await expect(
      verifyFinanceRun({ ...run, engineVersion, basisHash, resultHash }),
    ).rejects.toThrow('engine-unavailable');
  });

  it('retains draft diagnostics and refuses formal publication for affected periods and indicators', async () => {
    const model = subscriptionFinanceExample();
    const qty = model.drivers.find((d) => d.id === 'quantity')!;
    qty.inputs = [];
    const targets = [{ periodKey: '2026-06', metricId: 'revenue' as const }];
    const missing = await prepareFinanceRun(model);
    expect(await verifyFinanceRun(missing)).toEqual(missing);
    await expect(retainFinanceRun(createFinanceRunLibrary(), 'missing', missing)).rejects.toThrow(
      'missing-input',
    );
    await expect(selectFinancePublicationValues(missing, targets)).rejects.toThrow('missing-input');
    qty.inputs = [{ periodKey: '*', value: known('100') }];
    const sales = model.formulas.find((f) => f.id === 'sales')!;
    const revenue = sales.expression;
    sales.expression = {
      op: 'divide',
      left: revenue,
      right: {
        op: 'literal',
        type: { kind: 'decimal', unit: 'dimensionless' },
        value: '0',
      },
      scale: 8,
      rounding: 'half-even',
    };
    const invalid = await prepareFinanceRun(model);
    await expect(retainFinanceRun(createFinanceRunLibrary(), 'invalid', invalid)).rejects.toThrow(
      'division-by-zero',
    );
    await expect(selectFinancePublicationValues(invalid, targets)).rejects.toThrow(
      'division-by-zero',
    );
    // July inherits June's error through the receipt lag, while June's cash out has a different dependency set.
    await expect(
      selectFinancePublicationValues(invalid, [{ periodKey: '2026-07', metricId: 'cashIn' }]),
    ).rejects.toThrow('division-by-zero');
    const subset = await selectFinancePublicationValues(invalid, [
      { periodKey: '2026-06', metricId: 'cashOut' },
    ]);
    expect(subset.values[0].value).toEqual({ state: 'known', decimal: '600000' });
    sales.expression = revenue;
    model.drivers.find((d) => d.id === 'fixed')!.inputs[0].value = known('-1');
    const negative = await prepareFinanceRun(model);
    await expect(retainFinanceRun(createFinanceRunLibrary(), 'negative', negative)).rejects.toThrow(
      'negative-account-amount',
    );
    await expect(
      selectFinancePublicationValues(negative, [
        { periodKey: '2026-06', metricId: 'operatingProfit' },
      ]),
    ).rejects.toThrow('negative-account-amount');
  });

  it('requires and retains explicit permission to publish estimated values', async () => {
    const model = subscriptionFinanceExample();
    model.drivers.find((d) => d.id === 'quantity')!.inputs[0].value = {
      state: 'estimated',
      decimal: '100',
    };
    const run = await prepareFinanceRun(model);
    const target = [{ periodKey: '2026-06', metricId: 'operatingProfit' as const }];
    await expect(selectFinancePublicationValues(run, target)).rejects.toThrow(
      'estimate-approval-required',
    );
    expect(
      (await selectFinancePublicationValues(run, target, { allowEstimated: true })).values[0].value,
    ).toEqual({ state: 'estimated', decimal: '100000' });
    await expect(retainFinanceRun(createFinanceRunLibrary(), 'estimate', run)).rejects.toThrow(
      'estimate-approval-required',
    );
    const approved = await retainFinanceRun(createFinanceRunLibrary(), 'estimate', run, {
      allowEstimated: true,
    });
    expect(approved.publishedRuns[0].allowEstimated).toBe(true);
    await expect(verifyFinanceRunLibrary(JSON.parse(JSON.stringify(approved)))).resolves.toEqual(
      approved,
    );
  });

  it('uses the scale and rounding declared on each division expression', () => {
    const model = subscriptionFinanceExample();
    const type = { kind: 'decimal', unit: 'dimensionless' } as const;
    for (const [id, scale, rounding] of [
      ['ratio-a', 2, 'half-even'],
      ['ratio-b', 3, 'ceil'],
    ] as const) {
      model.formulas.push({
        id,
        unit: 'dimensionless',
        reads: [],
        expression: {
          op: 'divide',
          left: { op: 'literal', type, value: '1' },
          right: { op: 'literal', type, value: '3' },
          scale,
          rounding,
        },
      });
    }
    const result = evaluateFinance(model).series;
    expect(result.find((s) => s.id === 'ratio-a')?.values.map(val)).toEqual([
      '0.33',
      '0.33',
      '0.33',
    ]);
    expect(result.find((s) => s.id === 'ratio-b')?.values.map(val)).toEqual([
      '0.334',
      '0.334',
      '0.334',
    ]);
  });

  it('keeps an intact older-engine result as history, withholds publication, and appends new results', async () => {
    const current = await prepareFinanceRun(subscriptionFinanceExample());
    const engineVersion = 'business-finance/1';
    const inputs = { ...current.inputs, money: { ...current.inputs.money, divideScale: 8 } };
    const inputSnapshotHash = await contentHash(inputs);
    const basisHash = await contentHash({ inputSnapshotHash, engineVersion });
    const resultHash = await contentHash({ basisHash, values: current.values });
    const row = {
      id: 'older',
      engineVersion,
      inputSnapshotHash,
      basisHash,
      resultHash,
      values: current.values,
    };
    const old = {
      schemaVersion: 1,
      publishedRuns: [row],
      runInputsByHash: { [inputSnapshotHash]: inputs },
    };
    const inspection = await inspectFinanceRunLibrary(old);
    expect(inspection.unverifiedRunIds).toEqual(['older']);
    expect(inspection.library).toEqual(old);
    const oldRun = {
      engineVersion,
      inputSnapshotHash,
      basisHash,
      resultHash,
      inputs,
      values: current.values,
    };
    await expect(
      selectFinancePublicationValues(oldRun, [{ periodKey: '2026-06', metricId: 'revenue' }]),
    ).rejects.toThrow('engine-unavailable');
    const extended = await retainFinanceRun(old, 'new', current);
    expect((await inspectFinanceRunLibrary(extended)).unverifiedRunIds).toEqual(['older']);
    expect(extended.publishedRuns).toHaveLength(2);
    const tampered = { ...old, publishedRuns: [{ ...row, resultHash: '0'.repeat(64) }] };
    await expect(inspectFinanceRunLibrary(tampered)).rejects.toThrow('result-hash-mismatch');
  });

  it('deduplicates retained inputs and rejects missing snapshot links on reload', async () => {
    const run = await prepareFinanceRun(subscriptionFinanceExample());
    const first = await retainFinanceRun(createFinanceRunLibrary(), 'first', run);
    expect(await retainFinanceRun(first, 'first', run)).toEqual(first);
    const second = await retainFinanceRun(first, 'second', run);
    expect(Object.keys(second.runInputsByHash)).toEqual([run.inputSnapshotHash]);
    expect(
      (await verifyFinanceRunLibrary(JSON.parse(JSON.stringify(second)))).publishedRuns,
    ).toHaveLength(2);
    await expect(verifyFinanceRunLibrary({ ...second, runInputsByHash: {} })).rejects.toThrow(
      'missing-run-inputs',
    );
  });

  it.each([
    ['150000', '200', 4],
    ['120000', '140', 5],
    ['75000', '50', 8],
    ['0', '-100', null],
  ])(
    'reproduces the process-review cash case at %s JPY/month',
    (savings, roiPercent, paybackMonths) => {
      expect(
        evaluateInvestment(
          '600000',
          Array.from({ length: 12 }, () => ({ savings, operatingCost: '0' })),
        ),
      ).toEqual({
        roiPercent,
        paybackMonths,
        fallsBelowAfterRecovery: false,
      });
    },
  );
});

describe('adopted process values and economic events', () => {
  const hash = 'a'.repeat(64);
  const binding = (
    metricId: 'avoidable-labor-cost' | 'incremental-operating-cost',
    ids?: string[],
  ) => ({
    schemaVersion: 1 as const,
    pin: { artifactId: 'process', versionId: 'v1', revision: 1, contentHash: hash },
    selector: { comparisonId: 'c', metricId, periodKey: '2026-06' },
    unit: 'currency:JPY:0',
    basis: { engineVersion: 'business-process/2', basisHash: hash, resultHash: hash },
    ...(ids ? { economicEventIds: ids } : {}),
  });
  const withDriver = (driver: Record<string, unknown>) => {
    const model = subscriptionFinanceExample();
    return { ...model, drivers: [...model.drivers, driver] };
  };
  const monthly = { unit: 'currency:JPY:0', kind: 'monthly' };

  it('validates meanings, bindings and canonical event lists', async () => {
    const { assertFinanceContent } = await import('./validation');
    const bound = (value: unknown, meaning = 'gross-avoidable-cash') =>
      withDriver({ id: 'g', ...monthly, meaning, inputs: [{ periodKey: '2026-06', value }] });
    expect(() =>
      assertFinanceContent(
        bound({
          state: 'estimated',
          decimal: '1',
          processBinding: binding('avoidable-labor-cost'),
        }),
      ),
    ).not.toThrow();
    // A gross saving cannot name cost components; an operating total must.
    expect(() =>
      assertFinanceContent(
        bound({
          state: 'estimated',
          decimal: '1',
          processBinding: binding('avoidable-labor-cost', ['a']),
        }),
      ),
    ).toThrow('invalid-process-binding');
    expect(() =>
      assertFinanceContent(
        bound(
          {
            state: 'confirmed',
            decimal: '1',
            processBinding: binding('incremental-operating-cost'),
          },
          'incremental-operating-cash',
        ),
      ),
    ).toThrow('invalid-economic-events');
    // Values land only in the driver whose meaning matches the metric, and never as actuals.
    expect(() =>
      assertFinanceContent(
        bound({
          state: 'confirmed',
          decimal: '1',
          processBinding: binding('incremental-operating-cost', ['a']),
        }),
      ),
    ).toThrow('process-binding-destination-mismatch');
    expect(() =>
      assertFinanceContent(
        bound({ state: 'observed', decimal: '1', processBinding: binding('avoidable-labor-cost') }),
      ),
    ).toThrow('invalid-process-binding');
    expect(() =>
      assertFinanceContent(
        bound({
          state: 'estimated',
          decimal: '-1',
          processBinding: binding('avoidable-labor-cost'),
        }),
      ),
    ).toThrow('invalid-process-binding');
    expect(() =>
      assertFinanceContent(
        withDriver({ id: 'x', ...monthly, economicEventIds: ['b', 'a'], inputs: [] }),
      ),
    ).toThrow('invalid-economic-events');
    expect(() =>
      assertFinanceContent(withDriver({ id: 'x', ...monthly, economicEventIds: [], inputs: [] })),
    ).toThrow('invalid-economic-events');
    expect(() =>
      assertFinanceContent(
        withDriver({
          id: 'x',
          unit: 'count',
          kind: 'monthly',
          economicEventIds: ['a'],
          inputs: [],
        }),
      ),
    ).toThrow('invalid-economic-events');
    expect(() =>
      assertFinanceContent(withDriver({ id: 'x', ...monthly, meaning: 'revenue', inputs: [] })),
    ).toThrow('invalid-process-binding-driver');
    const two = withDriver({ id: 'g1', ...monthly, meaning: 'gross-avoidable-cash', inputs: [] });
    two.drivers.push({
      id: 'g2',
      ...monthly,
      meaning: 'gross-avoidable-cash',
      inputs: [],
    } as never);
    expect(() => assertFinanceContent(two)).toThrow('duplicate-process-binding-driver');
    // Bindings are not accepted in scenario overrides or formula openings.
    expect(() =>
      prepareFinanceEdit(subscriptionFinanceExample(), [
        {
          type: 'putScenario',
          scenario: {
            id: 's',
            overrides: [
              {
                driverId: 'fixed',
                periodKey: '*',
                value: {
                  state: 'estimated',
                  decimal: '1',
                  processBinding: binding('avoidable-labor-cost'),
                },
              },
            ],
          },
        },
      ]),
    ).toThrow('invalid-process-binding');
  });

  it('evaluates an adopted value like any other monthly input', () => {
    const model = withDriver({
      id: 'g',
      ...monthly,
      meaning: 'gross-avoidable-cash',
      inputs: [
        {
          periodKey: '2026-06',
          value: {
            state: 'estimated',
            decimal: '150000',
            processBinding: binding('avoidable-labor-cost'),
          },
        },
      ],
    });
    expect(
      evaluateFinance(model as never)
        .series.find(({ id }) => id === 'g')
        ?.values.map(val),
    ).toEqual(['150000', 'missing-input', 'missing-input']);
  });
});
