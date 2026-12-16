import {
  diffEntry,
  editBatchOperations,
  editBatchRequest,
  entriesDiff,
  type DiffEntry,
  type KindOperations,
} from '@editor-platform/artifact-kinds/operations';
import {
  prepareFinanceEdit,
  subscriptionFinanceExample,
  type FinanceContent,
} from '@editor-platform/business-finance-core';
import type { EditorCommand } from '@editor-platform/editor-core';

/**
 * 事業収支 operations (docs/agent-operations-design.md K3, O3c): the model's own edit batch
 * (`prepareFinanceEdit`: setInput, putDriver, …) as one operation, checked by the model.
 * Adopting a process value stays the Host's pinned flow (prepareProcessValueAdoption).
 */
const FINANCE_EDITS = 'finance.edits';

function financeEntries(content: FinanceContent): DiffEntry[] {
  const {
    drivers,
    formulas,
    scenarios,
    accounts,
    timing,
    openingSettlements,
    capitalEvents,
    ...settings
  } = content;
  const collections = [drivers, formulas, scenarios, accounts, openingSettlements, capitalEvents];
  return [
    {
      id: '',
      label: '事業収支',
      properties: {
        ...settings,
        timing,
        order: collections.map((items) => items.map(({ id }) => id)),
      },
    },
    ...collections.flatMap((items) => items.map((item) => diffEntry(item.id, item))),
  ];
}
export const financeProposalDiff = entriesDiff('business-finance', financeEntries);

/** Set the base driver (quantity, else the first) to 110 (or 120 when it is 110). */
function example(content: FinanceContent) {
  const driver = content.drivers.find((item) => item.id === 'quantity') ?? content.drivers[0];
  if (!driver) return undefined;
  const periodKey = driver.kind === 'constant' ? '*' : content.calendar.startMonth;
  const old = driver.inputs.find((item) => item.periodKey === periodKey)?.value;
  const value = {
    state: 'estimated' as const,
    decimal: old && 'decimal' in old && old.decimal === '110' ? '120' : '110',
  };
  return {
    summary: `基準の前提 ${driver.id} を ${value.decimal} ${driver.unit} として試算する`,
    operations: [
      editBatchRequest(FINANCE_EDITS, [
        { type: 'setInput', driverId: driver.id, periodKey, value },
      ]),
    ],
  };
}

/**
 * For the display unit check: the example with a money assumption no account books yet and two
 * opening settlements (the example has none).
 */
export function financeUnitSample(): FinanceContent {
  const d = subscriptionFinanceExample();
  const money = d.drivers.find((item) => item.id === 'fixed')!;
  d.drivers.push({ ...structuredClone(money), id: 'rent' });
  d.openingSettlements = [
    {
      id: 'receivable',
      month: d.calendar.startMonth,
      amount: { state: 'confirmed', decimal: '100000' },
      direction: 'in',
    },
    {
      id: 'payable',
      month: d.calendar.startMonth,
      amount: { state: 'confirmed', decimal: '50000' },
      direction: 'out',
    },
  ];
  return d;
}

export const financeOperations: KindOperations<FinanceContent> = {
  ...editBatchOperations<FinanceContent>(
    FINANCE_EDITS,
    "Edit the business finance model (the model's edit batch as JSON)",
    (content, edits) => prepareFinanceEdit(content, edits) as EditorCommand<FinanceContent>,
  ),
  review: financeProposalDiff,
  conformance: {
    content: subscriptionFinanceExample,
    unitContent: financeUnitSample,
    operationsFor: (content) => example(content)?.operations ?? [],
    outside: {
      exempt: '事業収支 offers no content.patch; every change goes through its edit batch',
    },
    example,
  },
};
