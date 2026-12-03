import {
  evaluateComparison,
  prepareProcessEdit,
  type ProcessContent,
  type ProcessEdge,
  type ProcessEdit,
  type ProcessNode,
  type ProcessVariant,
  type RouteStep,
  type Workload,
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
  const task = newTask(id, title, variant.nodes[target]?.laneId);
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
