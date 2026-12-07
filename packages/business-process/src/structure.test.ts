import { expect, test } from 'vitest';
import {
  evaluateComparison,
  expenseProcessExample,
  prepareProcessEdit,
  type ProcessVariant,
} from '@editor-platform/business-process-core';
import {
  addParallelTask,
  checkedStructure,
  decisionBranchEdits,
  forkProcessVariant,
  insertTask,
  reconnectEdge,
  removeTask,
  laneActor,
  taskActor,
  withLane,
  withTaskActor,
  workloadAllocation,
} from './structure';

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

test('parallel processing, copy, and reconnect preserve valid routes and stable workload IDs', () => {
  const model = expenseProcessExample();
  const variant = model.variants[1];
  const task = variant.nodes.find((node) => node.kind === 'task')!;
  const comparison = model.comparisons[0];
  const parallel = addParallelTask(variant, task, 'parallel', '同時に照合');
  const parallelModel = prepareProcessEdit(model, checkedStructure(model, parallel)).apply(model);
  expect(parallelModel.retiredIds).toEqual(variant.edges.map(({ id }) => id));
  expect(parallelModel.comparisons[0]).toEqual(comparison);
  expect(evaluateComparison(parallelModel, comparison.id).candidate.humanMinutes.state).toBe(
    'unknown',
  );
  const forked = prepareProcessEdit(
    parallelModel,
    forkProcessVariant(parallel, comparison, 'fork', '別案'),
  ).apply(parallelModel);
  const fork = forked.variants.find((item) => item.id === 'fork')!;
  expect(fork.derivedFrom).toBe(variant.id);
  expect(fork.nodes.map((node) => node.lineageId)).toEqual(
    parallel.nodes.map((node) => node.lineageId),
  );
  expect(evaluateComparison(forked, 'fork-comparison').candidate).toEqual(
    evaluateComparison(parallelModel, comparison.id).candidate,
  );

  const redirected = reconnectEdge(
    variant,
    variant.edges[0].id,
    variant.nodes.at(-1)!.id,
    'shortcut',
  );
  const reconnected = prepareProcessEdit(model, checkedStructure(model, redirected)).apply(model);
  expect(reconnected.comparisons[0]).toEqual(comparison);
  expect(evaluateComparison(reconnected, comparison.id).candidate.humanMinutes).toMatchObject({
    decimal: '0',
  });
  expect(() =>
    checkedStructure(parallelModel, reconnectEdge(parallel, 'parallel-enter', task.id, 'broken')),
  ).toThrow('経路を再接続できません');
});

test('case allocations must add up and only replace the selected comparison side', () => {
  const comparison = expenseProcessExample().comparisons[0];
  expect(() =>
    workloadAllocation(comparison, 'candidate', [{ routeId: 'to-be-route', cases: 599 }]),
  ).toThrow('600 件');
  expect(() =>
    workloadAllocation(comparison, 'candidate', [{ routeId: 'to-be-route', cases: 600.1 }]),
  ).toThrow('整数');
  const counts = [
    { routeId: 'to-be-route', cases: 400 },
    { routeId: 'another-route', cases: 200 },
  ];
  expect(workloadAllocation(comparison, 'candidate', counts)).toEqual({
    type: 'putComparison',
    comparison: {
      ...comparison,
      inputs: { ...comparison.inputs, candidate: { ...comparison.inputs.candidate, counts } },
    },
  });
});

test('changes who does a task between people, AI and both, keeping the comparison calculable', () => {
  const content = expenseProcessExample();
  const variant = content.variants[1];
  const task = variant.nodes.find((node) => node.kind === 'task' && node.activity)!;
  const person = task.activity!.resources.find((resource) => resource.kind === 'human')!;
  const ai = withTaskActor(task.activity!, 'ai');
  expect([taskActor(task.activity), taskActor(ai)]).toEqual(['human', 'ai']);
  expect(ai.resources.filter((resource) => resource.kind === 'human')).toEqual([]);
  expect(ai.resources.find((resource) => resource.kind === 'ai')).toMatchObject({
    activeMinutes: { decimal: '0' },
    hourlyRate: { decimal: '0' },
  });
  const both = withTaskActor(task.activity!, 'mixed');
  expect(taskActor(both)).toBe('mixed');
  // People who stay keep their minutes
  expect(both.resources.find((resource) => resource.kind === 'human')).toEqual(person);
  expect(taskActor(withTaskActor(ai, 'human'))).toBe('human');
  const next = prepareProcessEdit(content, [
    {
      type: 'putVariant',
      variant: {
        ...variant,
        nodes: variant.nodes.map((node) =>
          node.id === task.id ? { ...node, activity: ai } : node,
        ),
      },
    },
  ]).apply(content);
  expect(() => evaluateComparison(next, next.comparisons[0].id)).not.toThrow();
});

test('adds the other actor under a resource ID not already on the task', () => {
  const content = expenseProcessExample();
  const task = content.variants[1].nodes.find((node) => node.kind === 'task' && node.activity)!;
  const person = {
    ...task.activity!.resources.find((resource) => resource.kind === 'human')!,
    resourceId: 'ai',
  };
  const both = withTaskActor({ ...task.activity!, resources: [person] }, 'mixed');
  expect(both.resources.map((resource) => [resource.kind, resource.resourceId])).toEqual([
    ['human', 'ai'],
    ['ai', 'ai-2'],
  ]);
  const machine = { ...person, kind: 'equipment' as const, resourceId: 'unassigned' };
  const human = withTaskActor({ ...task.activity!, resources: [machine] }, 'human');
  expect(human.resources.map((resource) => resource.resourceId)).toEqual([
    'unassigned-2',
    'unassigned',
  ]);
});

test('a task nobody was given yet takes the actor of the lane it is put in; a chosen one keeps it', () => {
  const content = expenseProcessExample();
  const base = content.variants[1];
  const lanes = [...base.lanes, { id: 'ai-lane', title: 'AI' }, { id: 'staff', title: '申請者' }];
  const variant: ProcessVariant = { ...base, lanes };
  const inserted = insertTask(variant, variant.edges[0].id, 'read', 'AI が読み取る');
  const task = inserted.nodes.find((node) => node.id === 'read')!;
  // A lane named for AI with no other task reads as AI; the applicant lane decides nothing
  expect(laneActor(inserted, 'ai-lane', 'read')).toBe('ai');
  expect(laneActor(inserted, 'staff', 'read')).toBeUndefined();
  const moved = withLane(inserted, task, 'ai-lane');
  expect(moved.laneId).toBe('ai-lane');
  expect(taskActor(moved.activity)).toBe('ai');
  // Once a task is in the lane, the lane's tasks decide, whatever its name
  const withAi = {
    ...inserted,
    nodes: inserted.nodes.map((node) => (node.id === 'read' ? moved : node)),
  };
  expect(
    laneActor(
      {
        ...withAi,
        lanes: lanes.map((l) => (l.id === 'ai-lane' ? { ...l, title: '読み取り' } : l)),
      },
      'ai-lane',
    ),
  ).toBe('ai');
  // The existing accounting lane's task is a person's, so a new task there stays a person's
  expect(taskActor(withLane(inserted, task, base.lanes[0].id).activity)).toBe('human');
  // A task whose minutes were entered keeps its people when moved
  const given = {
    ...task,
    activity: {
      ...task.activity!,
      resources: task.activity!.resources.map((r) => ({
        ...r,
        activeMinutes: { state: 'estimated' as const, decimal: '3' },
      })),
    },
  };
  expect(taskActor(withLane(inserted, given, 'ai-lane').activity)).toBe('human');
  // Inserting straight into a lane named for AI starts as AI
  const intoAi = {
    ...withAi,
    nodes: withAi.nodes.map((node) => (node.id === 'read' ? { ...node, laneId: 'ai-lane' } : node)),
  };
  const after = insertTask(
    intoAi,
    intoAi.edges.find((edge) => edge.to === 'read')!.id,
    'next',
    '次の作業',
  );
  expect(taskActor(after.nodes.find((node) => node.id === 'next')!.activity)).toBe('ai');
});
