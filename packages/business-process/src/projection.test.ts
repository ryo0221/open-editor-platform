import { expect, test } from 'vitest';
import { expenseProcessExample, type ProcessVariant } from '@editor-platform/business-process-core';
import { validateGraph } from '@editor-platform/structured-graph/model';
import {
  processDrawingHeight,
  processGraphProfile,
  processLayout,
  processOverlay,
  projectProcessVariant,
} from './projection';
import { addParallelTask, insertTask } from './structure';

/** To-Be with three lanes: the applicant sends, AI reads, accounting checks. */
function threeLanes(): ProcessVariant {
  const base = expenseProcessExample().variants[1];
  const [start, check, end] = base.nodes;
  const activity = check.activity!;
  return {
    ...base,
    lanes: [
      { id: 'applicant', title: '申請者' },
      { id: 'ai', title: 'AI' },
      { id: 'to-be-accounting', title: '経理' },
    ],
    nodes: [
      start,
      { ...check, id: 'send', lineageId: 'send', title: '領収書を撮って送る', laneId: 'applicant' },
      {
        ...check,
        id: 'read',
        lineageId: 'read',
        title: 'AI が領収書を読み取る',
        laneId: 'ai',
        activity: {
          ...activity,
          elapsedMinutes: { state: 'estimated', decimal: '1' },
          resources: [{ ...activity.resources[0], resourceId: 'reader', kind: 'ai' }],
        },
      },
      check,
      end,
    ],
    edges: [
      { id: 'e1', from: start.id, to: 'send', kind: 'normal' },
      { id: 'e2', from: 'send', to: 'read', kind: 'normal' },
      { id: 'e3', from: 'read', to: check.id, kind: 'normal' },
      { id: 'e4', from: check.id, to: end.id, kind: 'normal' },
    ],
  };
}

test('lays the flow out left to right in contiguous lanes with start and end inside them', () => {
  const variant = threeLanes();
  const graph = projectProcessVariant(variant);
  expect(validateGraph(graph, processGraphProfile).filter((d) => d.severity === 'error')).toEqual(
    [],
  );
  const at = (id: string) => graph.presentation.nodes[id];
  const lane = (id: string) => graph.presentation.sections[id];
  const order = ['to-be-start', 'send', 'read', 'to-be-check', 'to-be-end'];
  order.slice(1).forEach((id, index) => expect(at(id).x).toBeGreaterThan(at(order[index]).x));
  // Lanes touch, start the flow right of the name band and hold their own work.
  expect(lane('ai').y).toBe(lane('applicant').y + lane('applicant').height);
  expect(lane('to-be-accounting').y).toBe(lane('ai').y + lane('ai').height);
  expect(Math.min(...order.map((id) => at(id).x))).toBeGreaterThan(processLayout.band);
  const inside = (id: string, laneId: string) =>
    at(id).y > lane(laneId).y && at(id).y < lane(laneId).y + lane(laneId).height;
  expect(inside('to-be-start', 'applicant')).toBe(true);
  expect(inside('send', 'applicant')).toBe(true);
  expect(inside('read', 'ai')).toBe(true);
  expect(inside('to-be-check', 'to-be-accounting')).toBe(true);
  expect(inside('to-be-end', 'to-be-accounting')).toBe(true);
  // The drawing's lane membership follows the placement, so collapsing a lane hides them too.
  expect(graph.nodes.find((node) => node.id === 'to-be-start')?.sectionId).toBe('applicant');
  expect(graph.nodes.find((node) => node.id === 'to-be-end')?.sectionId).toBe('to-be-accounting');
  expect(variant.nodes.find((node) => node.id === 'to-be-start')?.laneId).toBeUndefined();
  expect(processDrawingHeight(graph)).toBe(
    lane('to-be-accounting').y + lane('to-be-accounting').height,
  );
});

test('shows who does each task and its elapsed and person minutes', () => {
  const overlay = processOverlay(threeLanes());
  expect(overlay['send']).toBe('人 ・ 経過 7分\n人の作業 7分');
  expect(overlay['read']).toBe('AI ・ 経過 1分\n人の作業 0分');
  expect(overlay['to-be-start']).toBeUndefined();
});

test('stacks parallel and inserted work of one lane and column in rows', () => {
  const base = expenseProcessExample().variants[1];
  const task = base.nodes.find((node) => node.kind === 'task')!;
  const parallel = addParallelTask(base, task, 'pay', '支払いを予約');
  const graph = projectProcessVariant(parallel);
  const [first, second] = [graph.presentation.nodes[task.id], graph.presentation.nodes.pay];
  expect(second.x).toBe(first.x);
  expect(second.y).toBeGreaterThan(first.y);
  const frame = graph.presentation.sections['to-be-accounting'];
  expect(second.y).toBeLessThan(frame.y + frame.height);
  const inserted = projectProcessVariant(insertTask(base, 'to-be-enter', 'sort', '分類'));
  expect(inserted.presentation.nodes.sort.x).toBeLessThan(inserted.presentation.nodes[task.id].x);
});
