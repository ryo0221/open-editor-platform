import { canonicalJson, clone } from '@editor-platform/artifact-core';
import { assertJson, CalculationError, record } from '@editor-platform/calculation-core';
import { immutableCommand, withCommandReads } from '@editor-platform/editor-core';
import {
  type Driver,
  type FinanceContent,
  type FinanceScenario,
  type Formula,
  type InputValue,
  type ProcessBoundInput,
  financeCurrency,
  processBindingMeanings,
} from './model';
import { assertFinanceContent, assertFinanceInput } from './validation';

export type FinanceEdit =
  | { type: 'setInput'; driverId: string; periodKey: string; value: InputValue }
  | { type: 'putDriver'; driver: Driver }
  | { type: 'putFormula'; formula: Formula }
  | { type: 'putScenario'; scenario: FinanceScenario }
  | { type: 'removeScenario'; id: string };

function upsert<T extends { id: string }>(members: T[], item: T) {
  const copy = clone(item);
  const index = members.findIndex((row) => row.id === copy?.id);
  if (index === -1) members.push(copy);
  else members[index] = copy;
}

function applyEdit(content: FinanceContent, input: FinanceEdit, allowBinding: boolean) {
  switch (input.type) {
    case 'setInput': {
      record(input, ['type', 'driverId', 'periodKey', 'value']);
      assertFinanceInput(input.value, allowBinding);
      const driver = content.drivers.find((d) => d.id === input.driverId);
      if (!driver) throw new CalculationError('missing-driver');
      const index = driver.inputs.findIndex((i) => i.periodKey === input.periodKey);
      const value = { periodKey: input.periodKey, value: clone(input.value) };
      if (index === -1) driver.inputs.push(value);
      else driver.inputs[index] = value;
      break;
    }
    case 'putDriver':
      record(input, ['type', 'driver']);
      upsert(content.drivers, input.driver);
      break;
    case 'putFormula':
      record(input, ['type', 'formula']);
      upsert(content.formulas, input.formula);
      break;
    case 'putScenario':
      record(input, ['type', 'scenario']);
      upsert(content.scenarios, input.scenario);
      break;
    case 'removeScenario':
      record(input, ['type', 'id']);
      if (!content.scenarios.some((item) => item.id === input.id))
        throw new CalculationError('missing-scenario');
      content.scenarios = content.scenarios.filter((item) => item.id !== input.id);
      content.retiredIds.push(input.id);
      break;
    default:
      throw new CalculationError('unknown-edit');
  }
}

/** Adopted cells by driver and month, with their exact canonical values. */
function boundCells(content: FinanceContent) {
  const cells = new Map<string, string>();
  for (const driver of content.drivers)
    for (const { periodKey, value } of driver.inputs)
      if ('processBinding' in value)
        cells.set(JSON.stringify([driver.id, periodKey]), canonicalJson(value));
  return cells;
}

function prepareEdit(snapshot: unknown, edits: unknown, allowBinding: boolean) {
  assertFinanceContent(snapshot);
  assertJson(edits);
  if (!Array.isArray(edits) || !edits.length || edits.length > 256)
    throw new CalculationError('invalid-edit-batch');
  const result = clone(snapshot);
  for (const input of edits) {
    record(
      input,
      ['type'],
      ['driverId', 'periodKey', 'value', 'driver', 'formula', 'scenario', 'id'],
    );
    applyEdit(result, input as FinanceEdit, allowBinding);
  }
  assertFinanceContent(result);
  if (!allowBinding) {
    // Ordinary edits, including proposals, can keep an adoption or clear it to unknown, but never
    // forge one or replace it with another number.
    const before = boundCells(snapshot);
    const after = boundCells(result);
    for (const [key, value] of after)
      if (before.get(key) !== value)
        throw new CalculationError('process-binding-requires-adoption', key);
    for (const key of before.keys()) {
      if (after.has(key)) continue;
      const [driverId, periodKey] = JSON.parse(key) as [string, string];
      const replaced = result.drivers
        .find(({ id }) => id === driverId)
        ?.inputs.find((cell) => cell.periodKey === periodKey);
      if (replaced && replaced.value.state !== 'unknown')
        throw new CalculationError('process-binding-requires-adoption', key);
    }
  }
  const base = canonicalJson(snapshot);
  return withCommandReads(
    immutableCommand<FinanceContent>('business-finance.edit', 'Edit business finance', (live) => {
      if (canonicalJson(live) !== base) throw new CalculationError('stale-edit');
      return clone(result);
    }),
    { content: ['*'] },
  );
}

/** Prepare an atomic data-only edit for EditorSession. Its conservative read-set pins the model. */
export function prepareFinanceEdit(snapshot: unknown, edits: unknown) {
  return prepareEdit(snapshot, edits, false);
}

const defaultBindingDrivers = {
  'gross-avoidable-cash': 'process-gross-saving',
  'incremental-operating-cash': 'process-operating-cost',
} as const;

/**
 * Adopt one same-month process value. Use only after the Host has re-read and authorized the
 * pinned source. One slot per meaning and month; a newer source version needs a new adoption.
 */
export function prepareProcessValueAdoption(snapshot: unknown, value: ProcessBoundInput) {
  assertFinanceContent(snapshot);
  assertJson(value);
  assertFinanceInput(value, true);
  if (!value.processBinding) throw new CalculationError('missing-process-binding');
  const { unit, selector } = value.processBinding;
  if (unit !== financeCurrency(snapshot.money))
    throw new CalculationError('process-binding-unit-mismatch');
  const meaning = processBindingMeanings[selector.metricId];
  const existing = snapshot.drivers.find((driver) => driver.meaning === meaning);
  const slot = existing?.inputs.find(({ periodKey }) => periodKey === selector.periodKey);
  if (slot && slot.value.state !== 'unknown' && !('processBinding' in slot.value))
    throw new CalculationError('process-binding-manual-input-conflict');
  const driverId = existing?.id ?? defaultBindingDrivers[meaning];
  const edits: FinanceEdit[] = existing
    ? []
    : [{ type: 'putDriver', driver: { id: driverId, unit, kind: 'monthly', meaning, inputs: [] } }];
  if (!existing && snapshot.drivers.some(({ id }) => id === driverId))
    throw new CalculationError('process-binding-driver-conflict');
  edits.push({ type: 'setInput', driverId, periodKey: selector.periodKey, value });
  return prepareEdit(snapshot, edits, true);
}
