import { type Expression, type Rounding } from '@editor-platform/calculation-core';

export const financeSchemaVersion = 1;
export const financeEngineVersion = 'business-finance/2';
export const financeLimits = { months: 36, series: 200, scenarios: 8, lag: 12, sensitivity: 20 };

/** A same-month gross cash saving adopted from a retained process comparison. */
export interface ProcessSavingSource {
  schemaVersion: 1;
  pin: { artifactId: string; versionId: string; revision: number; contentHash: string };
  selector: { comparisonId: string; metricId: 'avoidable-labor-cost'; periodKey: string };
  unit: string;
  basis: { engineVersion: string; basisHash: string; resultHash: string };
}
export type ProcessSavingInput = {
  state: 'estimated' | 'confirmed';
  decimal: string;
  processSaving: ProcessSavingSource;
};

export type InputValue =
  | { state: 'unknown' }
  | {
      state: 'estimated' | 'observed' | 'confirmed';
      decimal: string;
      evidence?: string;
      processSaving?: ProcessSavingSource;
    };

export interface Driver {
  id: string;
  unit: string;
  kind: 'constant' | 'monthly';
  meaning?: 'gross-avoidable-cash';
  inputs: { periodKey: string; value: InputValue }[];
}

export interface Formula {
  id: string;
  unit: string;
  expression: Expression;
  reads: { id: string; seriesId: string; lag: number; opening?: InputValue }[];
}

export interface FinanceScenario {
  id: string;
  overrides: { driverId: string; periodKey: string; value: InputValue }[];
}
export interface FinanceAccount {
  id: string;
  kind: 'revenue' | 'variableCost' | 'fixedCost' | 'depreciation';
  seriesId: string;
}
export interface CashTiming {
  accountId: string;
  offset: number;
}
export interface CashEvent {
  id: string;
  month: string;
  amount: InputValue;
}
export interface FinanceContent {
  schemaVersion: typeof financeSchemaVersion;
  id: string;
  calendar: { startMonth: string; months: number; fiscalStartMonth: number };
  money: { currency: string; minorScale: number; rounding: Rounding };
  openingCashDriverId: string;
  drivers: Driver[];
  formulas: Formula[];
  accounts: FinanceAccount[];
  timing: CashTiming[];
  openingSettlements: (CashEvent & { direction: 'in' | 'out' })[];
  capitalEvents: (CashEvent & { depreciationAccountId?: string })[];
  scenarios: FinanceScenario[];
  retiredIds: string[];
}

export type Value =
  | { state: 'known' | 'estimated'; decimal: string }
  | { state: 'unknown' | 'error'; code: string; sourceId?: string };

export function financeCurrency(money: FinanceContent['money']) {
  return `currency:${money.currency}:${money.minorScale}`;
}

export function shiftMonth(periodKey: string, offset: number): string {
  const [year, month] = periodKey.split('-').map(Number);
  const index = year * 12 + month - 1 + offset;
  return `${String(Math.floor(index / 12)).padStart(4, '0')}-${String((index % 12) + 1).padStart(2, '0')}`;
}
