import { defineKind } from '@editor-platform/artifact-kinds';
import { financeOperations } from './kind-operations';
import {
  assertFinanceContent,
  subscriptionFinanceExample,
  type FinanceContent,
} from '@editor-platform/business-finance-core';

export const businessFinanceKind = defineKind<FinanceContent>({
  kind: 'business-finance',
  display: {
    family: 'sheet',
    iconName: 'finance',
    units: [
      {
        id: 'driver',
        label: { ja: '前提', en: 'assumption' },
        at: '/drivers',
        sampleChange: (driver) => withFirstValue(driver, 'inputs'),
      },
      { id: 'formula', label: { ja: '計算式', en: 'formula' }, at: '/formulas' },
      {
        id: 'account',
        label: { ja: '科目', en: 'account' },
        at: '/accounts',
        // A new account books a money series no account books yet, with its settlement timing.
        sampleMember: (account, id, content) => {
          const c = content as FinanceContent;
          const booked = new Set(c.accounts.map((a) => a.seriesId));
          const free = c.drivers.find((d) => d.unit === c.drivers[0]?.unit && !booked.has(d.id));
          if (!free) return account;
          c.timing.push({ accountId: id, offset: 0 });
          return { ...(account as object), kind: 'fixedCost', seriesId: free.id };
        },
        sampleChange: (account) => {
          const a = account as { kind: string };
          return { ...a, kind: a.kind === 'fixedCost' ? 'variableCost' : 'fixedCost' };
        },
      },
      {
        id: 'scenario',
        label: { ja: 'シナリオ', en: 'scenario' },
        at: '/scenarios',
        sampleChange: (scenario) => withFirstValue(scenario, 'overrides'),
      },
      {
        id: 'opening-settlement',
        label: { ja: '期首の精算', en: 'opening settlement' },
        at: '/openingSettlements',
        sampleChange: (event) => {
          const e = event as { amount: { decimal?: string } };
          return { ...e, amount: { ...e.amount, decimal: plusOne(e.amount.decimal) } };
        },
      },
      {
        id: 'capital-event',
        label: { ja: '資金の出入り', en: 'capital event' },
        at: '/capitalEvents',
        sampleChange: (event) => {
          const e = event as { amount: { decimal?: string } };
          return { ...e, amount: { ...e.amount, decimal: plusOne(e.amount.decimal) } };
        },
      },
    ],
  },
  area: 'office',
  label: '事業収支シミュレーション',
  icon: '¥',
  description: '売上と費用の前提から月次の損益・資金残高を比較',
  creatable: true,
  create: (count) => ({
    name: `サブスク事業の収支計画 ${count}`,
    content: subscriptionFinanceExample(),
  }),
  operations: financeOperations,
  validate(content): content is FinanceContent {
    try {
      assertFinanceContent(content);
      return true;
    } catch {
      return false;
    }
  },
});

/** A whole-number decimal text one larger (other values as they are). */
function plusOne(decimal: string | undefined): string | undefined {
  return decimal !== undefined && /^\d+$/.test(decimal) ? String(BigInt(decimal) + 1n) : decimal;
}
/** A copy whose first input (or override) value is one larger: what people edit. */
function withFirstValue(member: unknown, list: 'inputs' | 'overrides'): unknown {
  const m = member as Record<string, { value: { decimal?: string } }[]>;
  const [first, ...rest] = m[list];
  if (!first) return member;
  return {
    ...m,
    [list]: [
      { ...first, value: { ...first.value, decimal: plusOne(first.value.decimal) } },
      ...rest,
    ],
  };
}
