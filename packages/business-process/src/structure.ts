import type {
  ProcessEdge,
  ProcessNode,
  ProcessVariant,
  RouteStep,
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

export function insertTask(variant: ProcessVariant, edgeId: string, id: string, title: string) {
  const edge = variant.edges.find((item) => item.id === edgeId && item.kind === 'normal');
  if (!edge) throw new Error('通常の接続を選んでください。');
  const target = variant.nodes.findIndex((item) => item.id === edge.to);
  const laneId = variant.nodes[target]?.laneId;
  const task: ProcessNode = {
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
