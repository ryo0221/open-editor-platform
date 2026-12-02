import type { KpiContent } from '@editor-platform/kpi-tree-core';
import {
  arrangeGraph,
  graphSchemaVersion,
  type GraphDocument,
  type GraphProfile,
} from '@editor-platform/structured-graph/model';

export const kpiGraphProfile: GraphProfile = {
  schemaVersion: 3,
  id: 'kpi-tree',
  version: 1,
  graph: { schema: {} },
  nodes: Object.fromEntries(
    [
      ['kgi', '経営目標'],
      ['kpi', 'KPI'],
      ['activity', '活動指標'],
    ].map(([role, label]) => [
      role,
      {
        schema: { title: { type: 'string' } },
        ui: { label, labelField: 'title', shape: 'rounded-rectangle' },
      },
    ]),
  ),
  edges: { hierarchy: { schema: {}, ui: { label: '上下関係' } } },
  sections: {},
};

export function projectKpiGraph(doc: KpiContent, collapsed: ReadonlySet<string>): GraphDocument {
  const childEdges = new Map<string, string[]>();
  const pendingParents = new Map(doc.metrics.map(({ id }) => [id, 0]));
  for (const edge of [...doc.displayLinks].sort((a, b) => a.order - b.order)) {
    pendingParents.set(edge.childId, pendingParents.get(edge.childId)! + 1);
    const children = childEdges.get(edge.parentId) ?? [];
    children.push(edge.childId);
    childEdges.set(edge.parentId, children);
  }
  const roots = doc.metrics.filter(({ id }) => pendingParents.get(id) === 0).map(({ id }) => id);
  const visible = new Set<string>();
  const queue = [...roots];
  for (const id of queue) {
    if (visible.has(id)) continue;
    visible.add(id);
    if (!collapsed.has(id)) queue.push(...(childEdges.get(id) ?? []));
  }
  const graph: GraphDocument = {
    schemaVersion: graphSchemaVersion,
    id: 'kpi-tree-projection',
    profile: { id: kpiGraphProfile.id, version: kpiGraphProfile.version },
    attributes: {},
    sections: [],
    nodes: doc.metrics
      .filter(({ id }) => visible.has(id))
      .map(({ id, name, role }) => ({
        id,
        type: role,
        attributes: { title: name },
      })),
    edges: doc.displayLinks
      .filter(
        ({ parentId, childId }) =>
          visible.has(parentId) && visible.has(childId) && !collapsed.has(parentId),
      )
      .map(({ id, parentId, childId }) => ({
        id,
        from: parentId,
        to: childId,
        type: 'hierarchy',
        attributes: {},
      })),
    presentation: { nodes: {}, sections: {} },
  };
  graph.presentation.nodes = Object.fromEntries(
    arrangeGraph(graph).flatMap((intent) =>
      intent.type === 'move-node' ? [[intent.id, intent.position]] : [],
    ),
  );
  return graph;
}
