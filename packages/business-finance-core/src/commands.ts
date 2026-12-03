import { canonicalJson, clone } from '@editor-platform/artifact-core';
import { assertJson, CalculationError, record } from '@editor-platform/calculation-core';
import { immutableCommand, withCommandReads } from '@editor-platform/editor-core';
import {
  type Driver,
  type FinanceContent,
  type FinanceScenario,
  type Formula,
  type InputValue,
  type ProcessSavingInput,
  financeCurrency,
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

function applyEdit(content: FinanceContent, input: FinanceEdit) {
  switch (input.type) {
    case 'setInput': {
      record(input, ['type', 'driverId', 'periodKey', 'value']);
      assertFinanceInput(input.value, true);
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

/** Prepare an atomic data-only edit for EditorSession. Its conservative read-set pins the model. */
export function prepareFinanceEdit(snapshot: unknown, edits: unknown) {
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
    applyEdit(result, input as FinanceEdit);
  }
  assertFinanceContent(result);
  const base = canonicalJson(snapshot);
  return withCommandReads(
    immutableCommand<FinanceContent>('business-finance.edit', 'Edit business finance', (live) => {
      if (canonicalJson(live) !== base) throw new CalculationError('stale-edit');
      return clone(result);
    }),
    { content: ['*'] },
  );
}

/** Use after the Host has re-read and authorized the pinned source. One slot per target month. */
export function prepareProcessSavingAdoption(snapshot: unknown, saving: ProcessSavingInput) {
  assertFinanceContent(snapshot);
  assertJson(saving);
  assertFinanceInput(saving, true);
  if (!saving.processSaving) throw new CalculationError('missing-process-saving-source');
  const { unit, selector } = saving.processSaving;
  if (unit !== financeCurrency(snapshot.money))
    throw new CalculationError('process-saving-unit-mismatch');
  const existing = snapshot.drivers.find((driver) => driver.meaning === 'gross-avoidable-cash');
  const slot = existing?.inputs.find(({ periodKey }) => periodKey === selector.periodKey);
  if (slot && slot.value.state !== 'unknown' && !slot.value.processSaving)
    throw new CalculationError('process-saving-manual-input-conflict');
  const driverId = existing?.id ?? 'process-gross-saving';
  if (!existing && snapshot.drivers.some(({ id }) => id === driverId))
    throw new CalculationError('process-saving-driver-conflict');
  const edits: FinanceEdit[] = existing
    ? []
    : [
        {
          type: 'putDriver',
          driver: {
            id: driverId,
            unit,
            kind: 'monthly',
            meaning: 'gross-avoidable-cash',
            inputs: [],
          },
        },
      ];
  edits.push({ type: 'setInput', driverId, periodKey: selector.periodKey, value: saving });
  return prepareFinanceEdit(snapshot, edits);
}
