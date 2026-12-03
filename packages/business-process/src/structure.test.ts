import { expect, test } from 'vitest';
import {
  evaluateComparison,
  expenseProcessExample,
  prepareProcessEdit,
  type ProcessVariant,
} from '@editor-platform/business-process-core';
import { decisionBranchEdits, insertTask, removeTask } from './structure';

test('rewrites a parallel branch while retaining the comparison and retiring replaced IDs', () => {
  const original = expenseProcessExample();
  const [start, task, end] = original.variants[1].nodes;
  const edges = [
    ['enter', start.id, 'split'],
    ['branch', 'split', task.id],
    ['finish', task.id, 'join'],
    ['bypass', 'split', 'join'],
    ['leave', 'join', end.id],
  ];
  const variant: ProcessVariant = {
    ...original.variants[1],
    nodes: [
      start,
      { id: 'split', lineageId: 'split', title: '並列開始', kind: 'andSplit' },
      task,
      { id: 'join', lineageId: 'join', title: '並列終了', kind: 'andJoin' },
      end,
    ],
    edges: edges.map(([id, from, to]) => ({ id, from, to, kind: 'normal' })),
    routes: [
      {
        id: 'to-be-route',
        steps: [
          { edgeId: 'enter' },
          {
            joinId: 'join',
            branches: [[{ edgeId: 'branch' }, { edgeId: 'finish' }], [{ edgeId: 'bypass' }]],
          },
          { edgeId: 'leave' },
        ],
      },
    ],
  };
  const model = { ...original, variants: [original.variants[0], variant] };
  const baseline = evaluateComparison(model, 'expense-comparison');
  const inserted = insertTask(variant, 'branch', 'inserted', '手順の確認');
  const edited = prepareProcessEdit(model, [{ type: 'putVariant', variant: inserted }]).apply(
    model,
  );
  expect(edited.retiredIds).toContain('branch');
  expect(evaluateComparison(edited, 'expense-comparison').candidate.humanMinutes.state).toBe(
    'unknown',
  );
  const removed = removeTask(
    inserted,
    inserted.nodes.find((node) => node.id === 'inserted')!,
    'joined',
  );
  const restored = prepareProcessEdit(edited, [{ type: 'putVariant', variant: removed }]).apply(
    edited,
  );
  expect(restored.retiredIds).toEqual(['branch', 'inserted', 'inserted-in', 'inserted-out']);
  expect(restored.comparisons).toEqual(original.comparisons);
  expect(evaluateComparison(restored, 'expense-comparison')).toEqual(baseline);

  const other = { ...model.comparisons[0], id: 'other-comparison' };
  const shared = { ...model, comparisons: [...model.comparisons, other] };
  const request = {
    edgeId: 'branch',
    routeId: 'to-be-route',
    id: 'decision',
    title: '例外確認',
    cases: 150,
  };
  expect(() =>
    decisionBranchEdits(shared, 'expense-comparison', 'to-be', {
      ...request,
      cases: 601,
    }),
  ).toThrow('分岐元の件数以内');
  const edits = decisionBranchEdits(shared, 'expense-comparison', 'to-be', request);
  const branched = prepareProcessEdit(shared, edits).apply(shared);
  expect(branched.retiredIds).toContain('branch');
  expect(branched.comparisons[0].inputs.candidate).toMatchObject({
    totalCases: 600,
    counts: [
      { routeId: 'to-be-route', cases: 450 },
      { routeId: 'decision-route', cases: 150 },
    ],
  });
  expect(branched.comparisons[1]).toEqual(other);
  expect(evaluateComparison(branched, 'other-comparison')).toEqual(baseline);
  expect(evaluateComparison(branched, 'expense-comparison').candidate.humanMinutes.state).toBe(
    'unknown',
  );
});
