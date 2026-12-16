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
      { id: 'driver', label: { ja: '前提', en: 'assumption' }, at: '/drivers' },
      { id: 'formula', label: { ja: '計算式', en: 'formula' }, at: '/formulas' },
      { id: 'account', label: { ja: '科目', en: 'account' }, at: '/accounts' },
      { id: 'scenario', label: { ja: 'シナリオ', en: 'scenario' }, at: '/scenarios' },
      {
        id: 'opening-settlement',
        label: { ja: '期首の精算', en: 'opening settlement' },
        at: '/openingSettlements',
      },
      {
        id: 'capital-event',
        label: { ja: '資金の出入り', en: 'capital event' },
        at: '/capitalEvents',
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
