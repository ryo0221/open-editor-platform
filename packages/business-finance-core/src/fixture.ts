import { type FinanceContent, type InputValue } from './model';

const amount = (decimal: string): InputValue => ({ state: 'confirmed', decimal });
const yen = 'currency:JPY:0';

export function subscriptionFinanceExample(): FinanceContent {
  return {
    schemaVersion: 1,
    id: 'subscriptions',
    calendar: { startMonth: '2026-06', months: 3, fiscalStartMonth: 4 },
    money: { currency: 'JPY', minorScale: 0, divideScale: 8, rounding: 'half-even' },
    openingCashDriverId: 'opening',
    drivers: [
      {
        id: 'opening',
        kind: 'constant',
        unit: yen,
        inputs: [{ periodKey: '*', value: amount('500000') }],
      },
      {
        id: 'price',
        kind: 'constant',
        unit: `${yen}/count`,
        inputs: [{ periodKey: '*', value: amount('5000') }],
      },
      {
        id: 'quantity',
        kind: 'constant',
        unit: 'count',
        inputs: [{ periodKey: '*', value: amount('100') }],
      },
      {
        id: 'unit-cost',
        kind: 'constant',
        unit: `${yen}/count`,
        inputs: [{ periodKey: '*', value: amount('1000') }],
      },
      {
        id: 'fixed',
        kind: 'constant',
        unit: yen,
        inputs: [{ periodKey: '*', value: amount('300000') }],
      },
    ],
    formulas: [
      {
        id: 'sales',
        unit: yen,
        expression: {
          op: 'multiply',
          left: { op: 'field', id: 'p' },
          right: { op: 'field', id: 'q' },
        },
        reads: [
          { id: 'p', seriesId: 'price', lag: 0 },
          { id: 'q', seriesId: 'quantity', lag: 0 },
        ],
      },
      {
        id: 'variable',
        unit: yen,
        expression: {
          op: 'multiply',
          left: { op: 'field', id: 'c' },
          right: { op: 'field', id: 'q' },
        },
        reads: [
          { id: 'c', seriesId: 'unit-cost', lag: 0 },
          { id: 'q', seriesId: 'quantity', lag: 0 },
        ],
      },
    ],
    accounts: [
      { id: 'sales-account', kind: 'revenue', seriesId: 'sales' },
      { id: 'variable-account', kind: 'variableCost', seriesId: 'variable' },
      { id: 'fixed-account', kind: 'fixedCost', seriesId: 'fixed' },
    ],
    timing: [
      { accountId: 'sales-account', offset: 1 },
      { accountId: 'variable-account', offset: 0 },
      { accountId: 'fixed-account', offset: 0 },
    ],
    openingSettlements: [],
    capitalEvents: [{ id: 'equipment', month: '2026-06', amount: amount('200000') }],
    scenarios: [
      {
        id: 'optimistic',
        overrides: [{ driverId: 'quantity', periodKey: '*', value: amount('120') }],
      },
      {
        id: 'pessimistic',
        overrides: [{ driverId: 'quantity', periodKey: '*', value: amount('75') }],
      },
    ],
    retiredIds: [],
  };
}
