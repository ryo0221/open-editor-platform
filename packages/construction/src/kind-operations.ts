import {
  editBatchRequest,
  replaceOnly,
  typedEditOperations,
  type KindOperations,
} from '@editor-platform/artifact-kinds/operations';
import {
  applyConstructionOperation,
  f87OfficeCranes,
  type ConstructionDocument,
  type ConstructionOperation,
} from '@editor-platform/construction-core';

/**
 * Construction schedule operations (docs/agent-operations-design.md K3, O4): the model's typed
 * operations (`applyConstructionOperation`, validated after each) as one batch, limited to what
 * exists: task names, durations and links, the calendar and hours, and replacing or removing
 * site items (earthworks, temporary works, cranes, lifts, loads, routes, zones) by an existing
 * ID. New tasks, task imports, the source Building and the surveyed ground stay with people.
 */
const CONSTRUCTION_EDITS = 'construction.edits';
export const CONSTRUCTION_AGENT_TYPES: readonly ConstructionOperation['type'][] = [
  'renameDocument',
  'setStartDate',
  'setCalendar',
  'setTaskNameAndDuration',
  'updateTask',
  'removeTask',
  'putEarthwork',
  'removeEarthwork',
  'putTemporary',
  'removeTemporary',
  'putCrane',
  'removeCrane',
  'putLift',
  'removeLift',
  'putSiteLoad',
  'removeSiteLoad',
  'putRoute',
  'removeRoute',
  'putZone',
  'removeZone',
  'setSiteHours',
];
const site = (c: ConstructionDocument) => c.site;

/** Lengthen the selected (or first) task by one working day. */
function example(content: ConstructionDocument, selected: readonly string[]) {
  const task = content.tasks.find((t) => selected.includes(t.id)) ?? content.tasks[0];
  if (!task) return undefined;
  const op: ConstructionOperation = {
    type: 'setTaskNameAndDuration',
    id: task.id,
    name: task.name,
    durationDays: task.durationDays + 1,
  };
  return {
    summary: `${task.name}を 1 日延ばす`,
    operations: [editBatchRequest(CONSTRUCTION_EDITS, [op])],
  };
}

export const constructionOperations: KindOperations<ConstructionDocument> = {
  ...typedEditOperations<ConstructionDocument, ConstructionOperation>({
    id: CONSTRUCTION_EDITS,
    title: "Change the schedule and existing site items (the model's typed operations as JSON)",
    label: 'Agent schedule edit',
    types: CONSTRUCTION_AGENT_TYPES,
    apply: applyConstructionOperation,
    check: replaceOnly<ConstructionDocument>({
      putEarthwork: ['earthwork', (c) => site(c)?.earthworks],
      putTemporary: ['temporary', (c) => site(c)?.temporaries],
      putCrane: ['crane', (c) => site(c)?.cranes],
      putLift: ['lift', (c) => site(c)?.lifts],
      putSiteLoad: ['load', (c) => site(c)?.loads],
      putRoute: ['route', (c) => site(c)?.routes],
      putZone: ['zone', (c) => site(c)?.zones],
    }),
  }),
  conformance: {
    content: () => f87OfficeCranes(),
    operationsFor: (content) => example(content, [])?.operations ?? [],
    // A task is added only by people (they choose its elements of the Building).
    outside: [
      editBatchRequest(CONSTRUCTION_EDITS, [
        {
          type: 'addTask',
          task: {
            id: 'agent-task',
            name: 'Agent task',
            durationDays: 1,
            predecessors: [],
            action: 'construct',
            elementIds: [],
          },
        },
      ]),
    ],
    example,
  },
};
