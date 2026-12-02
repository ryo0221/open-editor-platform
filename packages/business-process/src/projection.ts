import type { ProcessVariant } from '@editor-platform/business-process-core';
import {
  graphSchemaVersion,
  type GraphDocument,
  type GraphNodeType,
  type GraphProfile,
} from '@editor-platform/structured-graph/model';

const titled = { schema: { title: { type: 'string' as const } }, ui: { labelField: 'title' } };
const titleKind = (
  label: string,
  shape: NonNullable<GraphNodeType['ui']>['shape'],
): GraphNodeType => ({ ...titled, ui: { ...titled.ui, label, shape } });
export const processGraphProfile: GraphProfile = {
  schemaVersion: 3,
  id: 'business-process',
  version: 1,
  graph: { schema: {} },
  nodes: {
    start: titleKind('開始', 'ellipse'),
    end: titleKind('終了', 'ellipse'),
    task: titleKind('作業', 'rounded-rectangle'),
    xorSplit: titleKind('判断', 'diamond'),
    xorJoin: titleKind('合流', 'diamond'),
    andSplit: titleKind('並列開始', 'diamond'),
    andJoin: titleKind('並列終了', 'diamond'),
  },
  edges: {
    normal: { schema: {} },
    exception: { schema: {}, ui: { edgeStyle: { color: '#b45309', dash: [7, 4] } } },
    rework: { schema: {}, ui: { edgeStyle: { color: '#2563eb', dash: [5, 4] } } },
  },
  sections: { lane: titled },
};

export function projectProcessVariant(variant: ProcessVariant): GraphDocument {
  const gaps = 228;
  const lanes = new Map(variant.lanes.map((lane, index) => [lane.id, index]));
  const nodes = variant.nodes.map((node) => ({
    id: node.id,
    type: node.kind,
    attributes: { title: node.title },
    ...(node.laneId ? { sectionId: node.laneId } : {}),
  }));
  const width = Math.max(250, variant.nodes.length * gaps);
  return {
    schemaVersion: graphSchemaVersion,
    id: variant.id,
    profile: { id: processGraphProfile.id, version: processGraphProfile.version },
    attributes: {},
    sections: variant.lanes.map((lane) => ({
      id: lane.id,
      type: 'lane',
      attributes: { title: lane.title },
    })),
    nodes,
    edges: variant.edges.map((edge) => ({
      id: edge.id,
      from: edge.from,
      to: edge.to,
      type: edge.kind,
      attributes: {},
    })),
    presentation: {
      nodes: Object.fromEntries(
        variant.nodes.map((node, index) => [
          node.id,
          { x: 16 + index * gaps, y: 47 + 155 * (lanes.get(node.laneId ?? '') ?? lanes.size) },
        ]),
      ),
      sections: Object.fromEntries(
        variant.lanes.map((lane, index) => [lane.id, { x: 0, y: index * 155, width, height: 145 }]),
      ),
    },
  };
}
