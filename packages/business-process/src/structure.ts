import {
  assertProcessRoutes,
  evaluateComparison,
  prepareProcessEdit,
  type ProcessContent,
  type ProcessEdge,
  type ProcessEdit,
  type ProcessNode,
  type ProcessVariant,
  type RouteStep,
  type Workload,
  type Comparison,
  type Activity,
} from '@editor-platform/business-process-core';

/** Rewrite connected edges inside each sequence, including sequences in parallel branches. */
function rewriteRoute(
  steps: RouteStep[],
  rewrite: (steps: RouteStep[]) => RouteStep[],
): RouteStep[] {
  return rewrite(steps).map((step) =>
    'edgeId' in step
      ? step
      : { ...step, branches: step.branches.map((branch) => rewriteRoute(branch, rewrite)) },
  );
}

export function workloadAllocation(
  comparison: Comparison,
  side: 'baseline' | 'candidate',
  counts: Workload['counts'],
): ProcessEdit {
  const workload = comparison.inputs[side];
  if (counts.some(({ cases }) => !Number.isSafeInteger(cases) || cases < 0))
    throw new Error('各経路の件数を0以上の整数で入力してください。');
  if (counts.reduce((sum, { cases }) => sum + cases, 0) !== workload.totalCases)
    throw new Error(`経路の件数を合計 ${workload.totalCases} 件にしてください。`);
  return {
    type: 'putComparison',
    comparison: {
      ...comparison,
      inputs: { ...comparison.inputs, [side]: { ...workload, counts } },
    },
  };
}

export function forkProcessVariant(
  variant: ProcessVariant,
  comparison: Comparison,
  id: string,
  title: string,
): ProcessEdit[] {
  const elements = [...variant.lanes, ...variant.nodes, ...variant.edges, ...variant.routes];
  const ids = new Map(elements.map((element, i) => [element.id, `${id}-${i + 1}`]));
  const remap = (key: string) => ids.get(key)!;
  function steps(sequence: RouteStep[]): RouteStep[] {
    return sequence.map((step) =>
      'edgeId' in step
        ? { edgeId: remap(step.edgeId) }
        : {
            joinId: remap(step.joinId),
            branches: step.branches.map(steps),
          },
    );
  }
  const source =
    variant.id === comparison.baselineVariantId
      ? comparison.inputs.baseline
      : comparison.inputs.candidate;
  return [
    {
      type: 'putVariant',
      variant: {
        id,
        title,
        derivedFrom: variant.id,
        lanes: variant.lanes.map((lane) => ({ ...lane, id: remap(lane.id) })),
        nodes: variant.nodes.map((node) => ({
          ...node,
          id: remap(node.id),
          ...(node.laneId ? { laneId: remap(node.laneId) } : {}),
        })),
        edges: variant.edges.map((edge) => ({
          ...edge,
          id: remap(edge.id),
          from: remap(edge.from),
          to: remap(edge.to),
        })),
        routes: variant.routes.map((route) => ({ id: remap(route.id), steps: steps(route.steps) })),
      },
    },
    {
      type: 'putComparison',
      comparison: {
        ...comparison,
        id: `${id}-comparison`,
        candidateVariantId: id,
        inputs: {
          ...comparison.inputs,
          candidate: {
            ...source,
            counts: source.counts.map((count) => ({ ...count, routeId: remap(count.routeId) })),
          },
        },
      },
    },
  ];
}

export function checkedStructure(content: ProcessContent, variant: ProcessVariant): ProcessEdit[] {
  const edits: ProcessEdit[] = [{ type: 'putVariant', variant }];
  const next = prepareProcessEdit(content, edits).apply(content);
  assertProcessRoutes(variant);
  for (const comparison of next.comparisons) {
    if ([comparison.baselineVariantId, comparison.candidateVariantId].includes(variant.id))
      evaluateComparison(next, comparison.id);
  }
  return edits;
}

/** Who does a task, as chosen in the editor. Equipment-only or empty tasks read as 'other'. */
export type TaskActor = 'human' | 'ai' | 'mixed';
export function taskActor(activity: Activity | undefined): TaskActor | 'other' {
  const kinds = new Set(activity?.resources.map((resource) => resource.kind) ?? []);
  if (kinds.has('human') && kinds.has('ai')) return 'mixed';
  if (kinds.has('ai')) return 'ai';
  if (kinds.has('human')) return 'human';
  return 'other';
}

const zero = { state: 'estimated', decimal: '0' } as const;
/** A resource ID not taken by any resource kept on the task (duplicate IDs are invalid content). */
function freeId(base: string, taken: readonly Activity['resources'][number][]) {
  const ids = new Set(taken.map((resource) => resource.resourceId));
  let id = base;
  for (let n = 2; ids.has(id); n++) id = `${base}-${n}`;
  return id;
}
const unassignedPerson = (resourceId = 'unassigned'): Activity['resources'][number] => ({
  kind: 'human',
  resourceId,
  activeMinutes: { state: 'unknown' },
  hourlyRate: { state: 'unknown' },
  count: 1,
});
/**
 * The AI added when a task is handed to AI. Its own minutes and rate are 0 so the comparison stays
 * calculable: what AI costs is entered as the task's variable cost or the operating cost.
 */
const assistant = (resourceId = 'ai'): Activity['resources'][number] => ({
  kind: 'ai',
  resourceId,
  activeMinutes: { ...zero },
  hourlyRate: { ...zero },
  count: 1,
});

/**
 * Change who does a task. People already on the task keep their minutes when they stay; equipment
 * is left as it is. Handing a task to AI alone takes the people off it.
 */
export function withTaskActor(activity: Activity, actor: TaskActor): Activity {
  const people = activity.resources.filter((resource) => resource.kind === 'human');
  const ai = activity.resources.filter((resource) => resource.kind === 'ai');
  const others = activity.resources.filter((resource) => resource.kind === 'equipment');
  const keepPeople = people.length
    ? people
    : [unassignedPerson(freeId('unassigned', [...ai, ...others]))];
  const keepAi = ai.length ? ai : [assistant(freeId('ai', [...people, ...others]))];
  const resources =
    actor === 'human'
      ? [...keepPeople, ...others]
      : actor === 'ai'
        ? [...keepAi, ...others]
        : [...keepPeople, ...keepAi, ...others];
  return { ...activity, resources };
}

/** A task as added and not yet given anyone: one unassigned person with no minutes or rate. */
function untouched(activity: Activity | undefined) {
  const only = activity?.resources.length === 1 ? activity.resources[0] : undefined;
  return (
    only?.kind === 'human' &&
    only.resourceId.startsWith('unassigned') &&
    only.activeMinutes.state === 'unknown' &&
    only.hourlyRate.state === 'unknown'
  );
}

/**
 * Who a lane's tasks are done by, read from the lane: the one actor every other task in it has, or,
 * for a lane with no other task, AI when the lane is named for AI. Undecided otherwise.
 */
export function laneActor(
  variant: ProcessVariant,
  laneId: string,
  except?: string,
): TaskActor | undefined {
  const actors = new Set(
    variant.nodes
      .filter(
        (node) =>
          node.kind === 'task' &&
          node.laneId === laneId &&
          node.id !== except &&
          !untouched(node.activity),
      )
      .map((node) => taskActor(node.activity)),
  );
  if (actors.size === 1) {
    const [only] = actors;
    return only === 'other' ? undefined : only;
  }
  if (actors.size > 1) return undefined;
  const title = variant.lanes.find((lane) => lane.id === laneId)?.title ?? '';
  return /(^|[^A-Za-z])AI([^A-Za-z]|$)/.test(title.normalize('NFKC')) ? 'ai' : undefined;
}

/**
 * Put a task in a lane. A task nobody has been given yet takes the lane's actor, so a task moved to
 * the AI lane reads as AI without a second choice; a task someone was already given keeps them.
 */
export function withLane(variant: ProcessVariant, node: ProcessNode, laneId: string): ProcessNode {
  const moved: ProcessNode = { ...node };
  if (laneId) moved.laneId = laneId;
  else delete moved.laneId;
  if (moved.kind !== 'task' || !laneId || !untouched(moved.activity)) return moved;
  const actor = laneActor(variant, laneId, node.id);
  return actor && actor !== 'human'
    ? { ...moved, activity: withTaskActor(moved.activity!, actor) }
    : moved;
}

function newTask(id: string, title: string, laneId?: string): ProcessNode {
  return {
    id,
    lineageId: id,
    title,
    ...(laneId ? { laneId } : {}),
    kind: 'task',
    activity: {
      elapsedMinutes: { state: 'unknown' },
      waitMinutes: { state: 'unknown' },
      variableCost: { state: 'unknown' },
      resources: [
        {
          kind: 'human',
          resourceId: 'unassigned',
          activeMinutes: { state: 'unknown' },
          hourlyRate: { state: 'unknown' },
          count: 1,
        },
      ],
    },
  };
}

export function insertTask(variant: ProcessVariant, edgeId: string, id: string, title: string) {
  const edge = variant.edges.find((item) => item.id === edgeId && item.kind === 'normal');
  if (!edge) throw new Error('通常の接続を選んでください。');
  const target = variant.nodes.findIndex((item) => item.id === edge.to);
  const laneId = variant.nodes[target]?.laneId;
  const task = laneId ? withLane(variant, newTask(id, title), laneId) : newTask(id, title);
  const from: ProcessEdge = { ...edge, id: `${id}-in`, to: id };
  const to: ProcessEdge = { ...edge, id: `${id}-out`, from: id };
  return {
    ...variant,
    nodes: [...variant.nodes.slice(0, target), task, ...variant.nodes.slice(target)],
    edges: variant.edges.flatMap((item) => (item.id === edgeId ? [from, to] : [item])),
    routes: variant.routes.map((route) => ({
      ...route,
      steps: rewriteRoute(route.steps, (steps) =>
        steps.flatMap((step) =>
          'edgeId' in step && step.edgeId === edgeId
            ? [{ edgeId: from.id }, { edgeId: to.id }]
            : [step],
        ),
      ),
    })),
  };
}

function edgeOccurrences(steps: RouteStep[], edgeId: string): number {
  return steps.reduce(
    (count, step) =>
      count +
      ('edgeId' in step
        ? Number(step.edgeId === edgeId)
        : step.branches.reduce((sum, branch) => sum + edgeOccurrences(branch, edgeId), 0)),
    0,
  );
}

export function routeLabels(variant: ProcessVariant) {
  const names = new Map(variant.nodes.map((node) => [node.id, node]));
  const edges = new Map(variant.edges.map(({ id, to }) => [id, to]));
  function labels(steps: RouteStep[]): string[] {
    return steps.flatMap((step) => {
      if ('edgeId' in step) {
        const node = names.get(edges.get(step.edgeId) ?? '');
        return node?.kind === 'task' ? [node.title] : [];
      }
      return [
        `並列（${step.branches.map((branch) => labels(branch).join(' → ') || '通過').join(' ／ ')}）`,
      ];
    });
  }
  return new Map(
    variant.routes.map(({ id, steps }) => [id, labels(steps).join(' → ') || '作業なし']),
  );
}

export function decisionRoutes(variant: ProcessVariant, workload: Workload, edgeId: string) {
  const eligible = new Set(
    variant.routes
      .filter((route) => edgeOccurrences(route.steps, edgeId) === 1)
      .map((route) => route.id),
  );
  return workload.counts.filter((item) => item.cases > 0 && eligible.has(item.routeId));
}

/** Split an explicit workload route into a bypass and a route that visits the new task. */
export function decisionBranchEdits(
  content: ProcessContent,
  comparisonId: string,
  variantId: string,
  branch: { edgeId: string; routeId: string; id: string; title: string; cases: number },
): ProcessEdit[] {
  const comparison = content.comparisons.find((item) => item.id === comparisonId);
  const variant = content.variants.find((item) => item.id === variantId);
  const edge = variant?.edges.find((item) => item.id === branch.edgeId && item.kind === 'normal');
  const side =
    comparison?.baselineVariantId === variantId
      ? 'baseline'
      : comparison?.candidateVariantId === variantId
        ? 'candidate'
        : undefined;
  if (!variant || !comparison || !edge || !side)
    throw new Error('比較に含まれる案の通常の接続を選んでください。');
  const workload = comparison.inputs[side];
  const source = decisionRoutes(variant, workload, edge.id).find(
    (item) => item.routeId === branch.routeId,
  );
  if (
    !source ||
    !Number.isSafeInteger(branch.cases) ||
    branch.cases < 1 ||
    branch.cases > source.cases
  )
    throw new Error('追加経路の件数を、分岐元の件数以内の正の整数で入力してください。');

  const split = `${branch.id}-split`;
  const join = `${branch.id}-join`;
  const routeId = `${branch.id}-route`;
  const target = variant.nodes.findIndex((node) => node.id === edge.to);
  const laneId = variant.nodes[target]?.laneId;
  const splitNode: ProcessNode = {
    id: split,
    lineageId: split,
    kind: 'xorSplit',
    title: '追加作業が必要か',
    ...(laneId ? { laneId } : {}),
  };
  const joinNode: ProcessNode = {
    id: join,
    lineageId: join,
    kind: 'xorJoin',
    title: '合流',
    ...(laneId ? { laneId } : {}),
  };
  const links: ProcessEdge[] = [
    { id: `${branch.id}-enter`, from: edge.from, to: split, kind: 'normal' },
    { id: `${branch.id}-skip`, from: split, to: join, kind: 'normal' },
    { id: `${branch.id}-work`, from: split, to: branch.id, kind: 'normal' },
    { id: `${branch.id}-finish`, from: branch.id, to: join, kind: 'normal' },
    { id: `${branch.id}-leave`, from: join, to: edge.to, kind: 'normal' },
  ];
  const withPath = (steps: RouteStep[], path: ProcessEdge[]) =>
    rewriteRoute(steps, (sequence) =>
      sequence.flatMap((step) =>
        'edgeId' in step && step.edgeId === edge.id
          ? path.map(({ id }) => ({ edgeId: id }))
          : [step],
      ),
    );
  const [enter, skip, work, finish, leave] = links;
  const sourceRoute = variant.routes.find((route) => route.id === source.routeId)!;
  const edits: ProcessEdit[] = [
    {
      type: 'putVariant',
      variant: {
        ...variant,
        nodes: [
          ...variant.nodes.slice(0, target),
          splitNode,
          newTask(branch.id, branch.title, laneId),
          joinNode,
          ...variant.nodes.slice(target),
        ],
        edges: variant.edges.flatMap((item) => (item.id === edge.id ? links : [item])),
        routes: [
          ...variant.routes.map((route) => ({
            ...route,
            steps: withPath(route.steps, [enter, skip, leave]),
          })),
          { id: routeId, steps: withPath(sourceRoute.steps, [enter, work, finish, leave]) },
        ],
      },
    },
    {
      type: 'putComparison',
      comparison: {
        ...comparison,
        inputs: {
          ...comparison.inputs,
          [side]: {
            ...workload,
            counts: [
              ...workload.counts.map((item) =>
                item.routeId === source.routeId
                  ? { ...item, cases: item.cases - branch.cases }
                  : item,
              ),
              { routeId, cases: branch.cases },
            ],
          },
        },
      },
    },
  ];
  const proposed = prepareProcessEdit(content, edits).apply(content);
  for (const item of proposed.comparisons) {
    if (item.baselineVariantId === variantId || item.candidateVariantId === variantId)
      evaluateComparison(proposed, item.id);
  }
  return edits;
}

export function taskLinks(variant: ProcessVariant, task: ProcessNode) {
  if (task.kind !== 'task') return undefined;
  const incoming = variant.edges.filter((edge) => edge.to === task.id);
  const outgoing = variant.edges.filter((edge) => edge.from === task.id);
  const [from] = incoming;
  const [to] = outgoing;
  if (
    incoming.length !== 1 ||
    outgoing.length !== 1 ||
    from.kind !== 'normal' ||
    to.kind !== 'normal' ||
    from.from === to.to ||
    from.from === task.id ||
    to.to === task.id
  )
    return undefined;
  return { from, to };
}

export function addParallelTask(
  variant: ProcessVariant,
  task: ProcessNode,
  id: string,
  title: string,
): ProcessVariant {
  const adjacent = taskLinks(variant, task);
  if (!adjacent) throw new Error('前後に通常の接続が1本ずつある作業を選んでください。');
  const { from, to } = adjacent;
  const split = `${id}-split`;
  const join = `${id}-join`;
  const gateway = (id: string, kind: 'andSplit' | 'andJoin', title: string): ProcessNode => ({
    id,
    lineageId: id,
    title,
    kind,
    ...(task.laneId ? { laneId: task.laneId } : {}),
  });
  const link = (suffix: string, from: string, to: string): ProcessEdge => ({
    id: `${id}-${suffix}`,
    from,
    to,
    kind: 'normal',
  });
  const enter = link('enter', from.from, split);
  const previous = link('original', split, task.id);
  const previousEnd = link('original-end', task.id, join);
  const added = link('new', split, id);
  const addedEnd = link('new-end', id, join);
  const leave = link('leave', join, to.to);
  const step = (edge: ProcessEdge) => ({ edgeId: edge.id });
  return {
    ...variant,
    nodes: variant.nodes.flatMap((node) =>
      node.id === task.id
        ? [
            gateway(split, 'andSplit', '並列開始'),
            node,
            newTask(id, title, task.laneId),
            gateway(join, 'andJoin', '並列終了'),
          ]
        : [node],
    ),
    edges: [
      ...variant.edges.filter((edge) => edge !== from && edge !== to),
      enter,
      previous,
      previousEnd,
      added,
      addedEnd,
      leave,
    ],
    routes: variant.routes.map((route) => ({
      ...route,
      steps: rewriteRoute(route.steps, (sequence) => {
        const updated: RouteStep[] = [];
        for (let i = 0; i < sequence.length; i++) {
          const current = sequence[i];
          if (!('edgeId' in current) || current.edgeId !== from.id) {
            if ('edgeId' in current && current.edgeId === to.id)
              throw new Error('作業の前後が連続する経路を選んでください。');
            updated.push(current);
            continue;
          }
          const following = sequence[i + 1];
          if (!following || !('edgeId' in following) || following.edgeId !== to.id)
            throw new Error('作業の前後が連続する経路を選んでください。');
          updated.push(
            step(enter),
            {
              joinId: join,
              branches: [
                [step(previous), step(previousEnd)],
                [step(added), step(addedEnd)],
              ],
            },
            step(leave),
          );
          i++;
        }
        return updated;
      }),
    })),
  };
}

/** Move the destination, preserving each route's continuation or rejecting the edit. */
export function reconnectEdge(
  variant: ProcessVariant,
  edgeId: string,
  destination: string,
  replacementId: string,
): ProcessVariant {
  const edge = variant.edges.find((item) => item.id === edgeId);
  if (
    !edge ||
    edge.from === destination ||
    edge.to === destination ||
    !variant.nodes.some((node) => node.id === destination && node.kind !== 'start')
  )
    throw new Error('現在と異なる接続先を選んでください。');
  const byId = new Map(variant.edges.map((item) => [item.id, item]));
  const bridges = variant.edges.filter(
    (item) => item.from === destination && item.to === edge.to && item.kind === 'normal',
  );
  return {
    ...variant,
    edges: variant.edges.map((item) =>
      item === edge ? { ...edge, id: replacementId, to: destination } : item,
    ),
    routes: variant.routes.map((route) => ({
      ...route,
      steps: rewriteRoute(route.steps, (sequence) => {
        const updated: RouteStep[] = [];
        for (let i = 0; i < sequence.length; i++) {
          const current = sequence[i];
          if (!('edgeId' in current) || current.edgeId !== edgeId) {
            updated.push(current);
            continue;
          }
          updated.push({ edgeId: replacementId });
          let continuation = -1;
          for (let j = i + 1; j < sequence.length; j++) {
            const following = sequence[j];
            if (!('edgeId' in following) || following.edgeId === edgeId) break;
            if (byId.get(following.edgeId)?.to === destination) {
              continuation = j;
              break;
            }
          }
          if (continuation >= 0) i = continuation;
          else if (bridges.length === 1) updated.push({ edgeId: bridges[0].id });
          else
            throw new Error(
              '経路を再接続できません。後続の作業か、元の接続先に一意につながる作業を選んでください。',
            );
        }
        return updated;
      }),
    })),
  };
}

export function removeTask(variant: ProcessVariant, task: ProcessNode, linkId: string) {
  const links = taskLinks(variant, task);
  if (!links) throw new Error('前後に通常の接続が1本ずつある作業を選んでください。');
  const { from, to } = links;
  const link: ProcessEdge = { id: linkId, from: from.from, to: to.to, kind: 'normal' };
  return {
    ...variant,
    nodes: variant.nodes.filter((node) => node.id !== task.id),
    edges: variant.edges.filter((edge) => edge !== from && edge !== to).concat(link),
    routes: variant.routes.map((route) => ({
      ...route,
      steps: rewriteRoute(route.steps, (steps) => {
        const updated: RouteStep[] = [];
        for (let index = 0; index < steps.length; index++) {
          const step = steps[index];
          if ('edgeId' in step && step.edgeId === from.id) {
            const next = steps[index + 1];
            if (!next || !('edgeId' in next) || next.edgeId !== to.id)
              throw new Error('経路で前後の接続が連続している作業を選んでください。');
            updated.push({ edgeId: link.id });
            index++;
          } else if ('edgeId' in step && step.edgeId === to.id) {
            throw new Error('経路で前後の接続が連続している作業を選んでください。');
          } else updated.push(step);
        }
        return updated;
      }),
    })),
  };
}
