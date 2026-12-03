import {
  add,
  assertPersistable,
  CalculationError,
  convert,
  decimal,
  decimalType,
  divide,
  evaluateScalar,
  exactConversionStep,
  expressionType,
  formatDecimal,
  multiply,
  persistedDecimalDigits,
  quantize,
  sameDimension,
  subtract,
  unitInfo,
  type Decimal,
  type ScalarEnvironment,
  type ScalarValue,
} from '@editor-platform/calculation-core';
import {
  financeLimits,
  financeCurrency,
  shiftMonth,
  type FinanceContent,
  type FinanceScenario,
  type Formula,
  type InputValue,
  type Value,
} from './model';
import { assertFinanceContent, assertFinanceInput, orderFinanceFormulas } from './validation';
import {
  firstPersistableRoundedBreakEven,
  nextBookableRoundedBreakEven,
} from './rounded-break-even';

const ZERO: Value = { state: 'known', decimal: '0' };
const hasValue = (value: Value): value is Extract<Value, { decimal: string }> => 'decimal' in value;

function diagnostic(error: unknown, sourceId?: string): Value {
  if (!(error instanceof CalculationError)) throw error;
  return { state: 'error', code: error.code, ...(sourceId ? { sourceId } : {}) };
}
function inputValue(value: InputValue | undefined, sourceId: string): Value {
  if (!value || value.state === 'unknown')
    return { state: 'unknown', code: 'missing-input', sourceId };
  return { state: value.state === 'estimated' ? 'estimated' : 'known', decimal: value.decimal };
}
function computed(n: Decimal, estimated: boolean): Value {
  assertPersistable(n);
  return { state: estimated ? 'estimated' : 'known', decimal: formatDecimal(n) };
}
function combine(a: Value, b: Value, op = add): Value {
  if (a.state === 'error') return a;
  if (b.state === 'error') return b;
  if (!hasValue(a)) return a;
  if (!hasValue(b)) return b;
  try {
    return computed(
      op(decimal(a.decimal), decimal(b.decimal)),
      a.state === 'estimated' || b.state === 'estimated',
    );
  } catch (error) {
    return diagnostic(error);
  }
}

function seriesCalculator(
  doc: FinanceContent,
  scenario: FinanceScenario | undefined,
  periods: string[],
) {
  const units = new Map([...doc.drivers, ...doc.formulas].map((line) => [line.id, line.unit]));
  const series = new Map([...units.keys()].map((id) => [id, [] as Value[]]));
  const overrides = new Map(
    scenario?.overrides.map((o) => [JSON.stringify([o.driverId, o.periodKey]), o.value]),
  );
  const defaults = new Map(
    doc.drivers.map((d) => [d.id, new Map(d.inputs.map((i) => [i.periodKey, i.value]))]),
  );
  const formulas = orderFinanceFormulas(doc.formulas).map((formula) => {
    const fields: ScalarEnvironment['fields'] = Object.create(null);
    for (const read of formula.reads) fields[read.id] = decimalType(units.get(read.seriesId)!);
    const env: ScalarEnvironment = { fields, parameters: Object.create(null) };
    const type = expressionType(formula.expression, env);
    if (type.kind !== 'decimal') throw new CalculationError('formula-unit-mismatch', formula.id);
    return { formula, env, unit: type.unit };
  });

  for (const [index, month] of periods.entries()) {
    for (const driver of doc.drivers) {
      const key = driver.kind === 'constant' ? '*' : month;
      const value =
        overrides.get(JSON.stringify([driver.id, key])) ?? defaults.get(driver.id)?.get(key);
      series.get(driver.id)!.push(inputValue(value, driver.id));
    }
    for (const { formula, env, unit } of formulas)
      series.get(formula.id)!.push(evaluateFormula(formula, env, unit, index, series));
  }
  return series;
}

function evaluateFormula(
  formula: Formula,
  env: ScalarEnvironment,
  unit: string,
  month: number,
  series: Map<string, Value[]>,
): Value {
  const fields: Record<string, ScalarValue> = Object.create(null);
  let missing: Value | undefined;
  let activeError: Value | undefined;
  let estimated = false;
  for (const read of formula.reads) {
    const source =
      month - read.lag < 0
        ? inputValue(read.opening, read.seriesId)
        : series.get(read.seriesId)![month - read.lag];
    // The scalar evaluator chooses the active branch. Observe only the reads it performs.
    Object.defineProperty(fields, read.id, {
      get() {
        if (!hasValue(source)) {
          if (source.state === 'error') {
            activeError = source;
            throw new CalculationError(source.code, source.sourceId);
          }
          missing ??= source;
          return null;
        }
        estimated ||= source.state === 'estimated';
        return source.decimal;
      },
    });
  }
  try {
    const result = evaluateScalar(formula.expression, env, fields, {});
    if (result === null)
      return missing ?? { state: 'unknown', code: 'missing-value', sourceId: formula.id };
    if (typeof result !== 'string') throw new CalculationError('invalid-result');
    return computed(convert(decimal(result, false), unit, formula.unit), estimated);
  } catch (error) {
    return activeError ?? diagnostic(error, formula.id);
  }
}

export interface MonthResult {
  periodKey: string;
  revenue: Value;
  variableCost: Value;
  fixedCost: Value;
  depreciation: Value;
  operatingProfit: Value;
  cashIn: Value;
  cashOut: Value;
  netCash: Value;
  closingCash: Value;
}
export interface Settlement {
  key: string;
  periodKey: string;
  direction: 'in' | 'out';
  amount: Value;
}
export interface FinanceResult {
  scenarioId?: string;
  months: MonthResult[];
  series: { id: string; values: Value[] }[];
  unpaid: Settlement[];
}

function currencyValue(value: Value, doc: FinanceContent, sourceId: string) {
  if (!hasValue(value)) return value;
  const amount = decimal(value.decimal);
  if (amount.coefficient < 0n)
    return { state: 'error', code: 'negative-account-amount', sourceId } satisfies Value;
  return computed(
    quantize(amount, doc.money.minorScale, doc.money.rounding),
    value.state === 'estimated',
  );
}

export function evaluateFinance(raw: unknown, scenarioId?: string): FinanceResult {
  assertFinanceContent(raw);
  const scenario = raw.scenarios.find((s) => s.id === scenarioId);
  if (scenarioId !== undefined && !scenario)
    throw new CalculationError('missing-scenario', scenarioId);
  const months = Array.from({ length: raw.calendar.months }, (_, i) =>
    shiftMonth(raw.calendar.startMonth, i),
  );
  const series = seriesCalculator(raw, scenario, months);
  const sortedAccounts = [...raw.accounts].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const timings = new Map(raw.timing.map((t) => [t.accountId, t.offset]));
  const pending: Settlement[] = [];
  for (const event of raw.openingSettlements)
    pending.push({
      key: JSON.stringify(['opening', event.id]),
      periodKey: event.month,
      direction: event.direction,
      amount: currencyValue(inputValue(event.amount, event.id), raw, event.id),
    });
  for (const event of raw.capitalEvents)
    pending.push({
      key: JSON.stringify(['capital', event.id]),
      periodKey: event.month,
      direction: 'out',
      amount: currencyValue(inputValue(event.amount, event.id), raw, event.id),
    });

  const opening = series.get(raw.openingCashDriverId)![0];
  let balance = hasValue(opening)
    ? computed(
        quantize(decimal(opening.decimal), raw.money.minorScale, raw.money.rounding),
        opening.state === 'estimated',
      )
    : opening;
  const result: MonthResult[] = months.map((periodKey, index) => {
    const totals = { revenue: ZERO, variableCost: ZERO, fixedCost: ZERO, depreciation: ZERO };
    for (const a of sortedAccounts) {
      const value = currencyValue(series.get(a.seriesId)![index], raw, a.id);
      totals[a.kind] = combine(totals[a.kind], value);
      if (a.kind !== 'depreciation')
        pending.push({
          key: JSON.stringify(['account', a.id, periodKey]),
          periodKey: shiftMonth(periodKey, timings.get(a.id)!),
          direction: a.kind === 'revenue' ? 'in' : 'out',
          amount: value,
        });
    }
    let cashIn = ZERO;
    let cashOut = ZERO;
    const sorted = pending
      .filter((s) => s.periodKey === periodKey)
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    for (const item of sorted) {
      if (item.direction === 'in') cashIn = combine(cashIn, item.amount);
      else cashOut = combine(cashOut, item.amount);
    }
    const operatingProfit = combine(
      totals.revenue,
      combine(combine(totals.variableCost, totals.fixedCost), totals.depreciation),
      subtract,
    );
    const netCash = combine(cashIn, cashOut, subtract);
    balance = combine(balance, netCash);
    return {
      periodKey,
      ...totals,
      operatingProfit,
      cashIn,
      cashOut,
      netCash,
      closingCash: balance,
    };
  });
  const unpaid = pending
    .filter((s) => s.periodKey > months[months.length - 1])
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return {
    ...(scenario ? { scenarioId: scenario.id } : {}),
    months: result,
    series: [...series.keys()].sort().map((id) => ({ id, values: series.get(id)! })),
    unpaid,
  };
}

export function summarizeFinance(
  result: FinanceResult,
  fiscalStartMonth: number,
  grain: 'quarter' | 'year',
) {
  if (!Number.isInteger(fiscalStartMonth) || fiscalStartMonth < 1 || fiscalStartMonth > 12)
    throw new CalculationError('invalid-fiscal-start');
  const width = grain === 'quarter' ? 3 : 12;
  const groups = new Map<string, MonthResult[]>();
  for (const row of result.months) {
    const month = Number(row.periodKey.slice(5));
    const index = (month - fiscalStartMonth + 12) % 12;
    const start = shiftMonth(row.periodKey, -(index % width));
    const group = groups.get(start) ?? [];
    group.push(row);
    groups.set(start, group);
  }
  return [...groups].map(([periodKey, rows]) => {
    const fields = [
      'revenue',
      'variableCost',
      'fixedCost',
      'depreciation',
      'operatingProfit',
      'cashIn',
      'cashOut',
      'netCash',
    ] as const;
    const totals = Object.fromEntries(
      fields.map((field) => [field, rows.reduce((acc, row) => combine(acc, row[field]), ZERO)]),
    ) as Pick<MonthResult, (typeof fields)[number]>;
    return {
      periodKey,
      partial: rows.length !== width,
      ...totals,
      closingCash: rows[rows.length - 1].closingCash,
    };
  });
}

export function breakEvenUnits(
  price: string,
  variableCost: string,
  fixedCost: string,
  discrete: boolean,
) {
  return breakEven(decimal(price), decimal(variableCost), decimal(fixedCost), discrete);
}

export function breakEvenQuantity(
  price: { decimal: string; unit: string },
  variableCost: { decimal: string; unit: string },
  fixedCost: string,
  quantityUnit: string,
  money: FinanceContent['money'],
) {
  // Multiplying each unit price by one quantity gives its currency conversion ratio.
  const priceUnit = `${price.unit}*${quantityUnit}`;
  const costUnit = `${variableCost.unit}*${quantityUnit}`;
  const moneyUnit = financeCurrency(money);
  if (!sameDimension(priceUnit, moneyUnit) || !sameDimension(costUnit, moneyUnit))
    throw new CalculationError('unit-mismatch');
  if (quantityUnit === 'count') {
    const priceRate = { amount: decimal(price.decimal), unit: priceUnit };
    const costRate = { amount: decimal(variableCost.decimal), unit: costUnit };
    const step = exactConversionStep([priceRate, costRate], moneyUnit);
    const convertedAmount = (rate: typeof priceRate, count: bigint) =>
      convert(multiply(rate.amount, { coefficient: count, scale: 0 }), rate.unit, moneyUnit);
    // Evaluate a whole block of contracts whose two account amounts convert exactly.
    const revenue = convertedAmount(priceRate, step);
    const cost = convertedAmount(costRate, step);
    const fixed = decimal(fixedCost);
    if (!positiveMargin(revenue, cost, fixed)) return noPositiveMargin;
    const roundedFixed = quantize(fixed, money.minorScale, money.rounding);
    const maximum = (10n ** BigInt(persistedDecimalDigits) - 1n) / step;
    let count = firstPersistableRoundedBreakEven(
      revenue,
      cost,
      roundedFixed,
      money.minorScale,
      money.rounding,
    );
    if (count > maximum) throw new CalculationError('numeric-overflow');
    function assertMonthlyTotals(revenueAmount: Decimal, costAmount: Decimal) {
      const bookedRevenue = quantize(revenueAmount, money.minorScale, money.rounding);
      const totalCost = add(quantize(costAmount, money.minorScale, money.rounding), roundedFixed);
      assertPersistable(totalCost);
      assertPersistable(subtract(bookedRevenue, totalCost));
    }
    const blocks = { coefficient: count, scale: 0 };
    try {
      assertMonthlyTotals(multiply(revenue, blocks), multiply(cost, blocks));
    } catch (error) {
      if (!(error instanceof CalculationError) || error.code !== 'numeric-overflow') throw error;
      count = nextBookableRoundedBreakEven(
        revenue,
        cost,
        roundedFixed,
        money.minorScale,
        money.rounding,
        count + 1n,
        maximum,
      );
    }
    const quantity = { coefficient: count * step, scale: 0 };
    assertPersistable(quantity);
    const revenueAmount = convertedAmount(priceRate, quantity.coefficient);
    const costAmount = convertedAmount(costRate, quantity.coefficient);
    assertPersistable(revenueAmount);
    assertPersistable(costAmount);
    assertMonthlyTotals(revenueAmount, costAmount);
    return { state: 'known', decimal: formatDecimal(quantity) } as const;
  }
  const priceFactor = unitInfo(priceUnit);
  const costFactor = unitInfo(costUnit);
  // Keep both rates on the same rational denominator, without rounding before finding the margin.
  const scaled = (value: string, factor: bigint) =>
    multiply(decimal(value), decimal(String(factor), false));
  return breakEven(
    scaled(price.decimal, priceFactor.numerator * costFactor.denominator),
    scaled(variableCost.decimal, costFactor.numerator * priceFactor.denominator),
    scaled(fixedCost, priceFactor.denominator * costFactor.denominator),
    false,
  );
}

const noPositiveMargin = { state: 'unavailable', code: 'non-positive-margin' } as const;

function positiveMargin(price: Decimal, variableCost: Decimal, fixedCost: Decimal) {
  if (fixedCost.coefficient < 0n || variableCost.coefficient < 0n)
    throw new CalculationError('negative-cost');
  const margin = subtract(price, variableCost);
  return margin.coefficient > 0n ? margin : undefined;
}

function breakEven(price: Decimal, variableCost: Decimal, fixedCost: Decimal, discrete: boolean) {
  const marginal = positiveMargin(price, variableCost, fixedCost);
  if (!marginal) return noPositiveMargin;
  return {
    state: 'known',
    decimal: formatDecimal(
      divide(fixedCost, marginal, discrete ? 0 : 8, discrete ? 'ceil' : 'half-even'),
    ),
  } as const;
}

export function evaluateInvestment(
  initialInvestment: string,
  periods: { savings: string; operatingCost: string }[],
) {
  if (!periods.length || periods.length > financeLimits.months)
    throw new CalculationError('invalid-investment-periods');
  const initial = decimal(initialInvestment);
  if (initial.coefficient < 0n) throw new CalculationError('negative-investment');
  let cumulative = subtract(decimal('0'), initial);
  let paybackMonths: number | null = null;
  let fallsBelowAfterRecovery = false;
  for (const [index, period] of periods.entries()) {
    const savings = decimal(period.savings);
    const operatingCost = decimal(period.operatingCost);
    if (savings.coefficient < 0n || operatingCost.coefficient < 0n)
      throw new CalculationError('negative-investment-input');
    cumulative = add(cumulative, subtract(savings, operatingCost));
    if (initial.coefficient > 0n && paybackMonths === null && cumulative.coefficient >= 0n)
      paybackMonths = index + 1;
    else if (paybackMonths !== null && cumulative.coefficient < 0n) fallsBelowAfterRecovery = true;
  }
  const roi =
    initial.coefficient > 0n
      ? formatDecimal(divide(multiply(cumulative, decimal('100')), initial, 8, 'half-even'))
      : null;
  return { roiPercent: roi, paybackMonths, fallsBelowAfterRecovery };
}

export function evaluateFinanceSensitivity(
  raw: unknown,
  scenarioId: string | undefined,
  driverId: string,
  periodKey: string,
  samples: InputValue[],
) {
  assertFinanceContent(raw);
  if (samples.length < 5 || samples.length > financeLimits.sensitivity)
    throw new CalculationError('invalid-sensitivity-samples');
  const driver = raw.drivers.find((d) => d.id === driverId);
  if (!driver) throw new CalculationError('missing-driver');
  const selected =
    scenarioId === undefined ? undefined : raw.scenarios.find((s) => s.id === scenarioId);
  if (scenarioId !== undefined && !selected) throw new CalculationError('missing-scenario');
  return samples.map((value) => {
    assertFinanceInput(value);
    const target = { driverId, periodKey, value };
    const override =
      selected?.overrides.filter((o) => o.driverId !== driverId || o.periodKey !== periodKey) ?? [];
    // This ID belongs to an ephemeral single-scenario calculation.
    let id = 'sensitivity';
    const existingIds = [
      raw.id,
      ...raw.retiredIds,
      ...[raw.drivers, raw.formulas, raw.accounts, raw.openingSettlements, raw.capitalEvents]
        .flat()
        .map((item) => item.id),
    ];
    while (existingIds.includes(id)) id += '-';
    return evaluateFinance({ ...raw, scenarios: [{ id, overrides: [...override, target] }] }, id);
  });
}
