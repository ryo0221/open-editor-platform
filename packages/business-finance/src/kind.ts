import { defineKind } from '@editor-platform/artifact-kinds';
import { financeOperations } from './kind-operations';
import {
  assertFinanceContent,
  subscriptionFinanceExample,
  type FinanceContent,
} from '@editor-platform/business-finance-core';

export const businessFinanceKind = defineKind<FinanceContent>({
  kind: 'business-finance',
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
