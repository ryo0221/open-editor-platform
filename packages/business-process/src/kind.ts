import { defineKind } from '@editor-platform/artifact-kinds';
import { processOperations } from './kind-operations';
import {
  assertProcessContent,
  expenseProcessExample,
  type ProcessContent,
} from '@editor-platform/business-process-core';

export const businessProcessKind = defineKind<ProcessContent>({
  kind: 'business-process',
  area: 'office',
  label: '業務プロセス',
  icon: '↳',
  description: '経費精算のサンプルを使って現状と改善案を比較',
  creatable: true,
  create: (count) => ({ name: `経費精算の業務改善 ${count}`, content: expenseProcessExample() }),
  operations: processOperations,
  validate(content): content is ProcessContent {
    try {
      assertProcessContent(content);
      return true;
    } catch {
      return false;
    }
  },
});
