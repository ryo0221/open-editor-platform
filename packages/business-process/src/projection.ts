import type { Amount, ProcessNode, ProcessVariant } from '@editor-platform/business-process-core';
import {
  graphSchemaVersion,
  type GraphDocument,
  type GraphNodeStyle,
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
    exception: { schema: {}, ui: { label: '例外', edgeStyle: { color: '#b45309', dash: [7, 4] } } },
    rework: {
      schema: {},
      ui: { label: '差し戻し', edgeStyle: { color: '#2563eb', dash: [5, 4] } },
    },
  },
  sections: { lane: { ...titled, ui: { ...titled.ui, label: 'レーン' } } },
};

/**
 * Captions a swimlane diagram does not draw: the shape already says what a node is, an ordinary
 * flow needs no word on its arrow, and a lane band needs no "lane" after its name. Exceptions
 * and rework keep their captions.
 */
export const processHiddenTypeCaptions = {
  nodes: Object.keys(processGraphProfile.nodes),
  edges: ['normal'],
  sections: ['lane'],
};

/** Swimlane geometry, in drawing pixels. The band matches `--ep-graph-section-side-width`. */
export const processLayout = {
  band: 112,
  column: 210,
  row: 112,
  inset: 28,
} as const;

const sizes: Record<ProcessNode['kind'], { width: number; height: number }> = {
  start: { width: 96, height: 56 },
  end: { width: 96, height: 56 },
  task: { width: 172, height: 100 },
  xorSplit: { width: 150, height: 96 },
  xorJoin: { width: 96, height: 72 },
  andSplit: { width: 96, height: 72 },
  andJoin: { width: 96, height: 72 },
};

export function processNodeSize(kind: string) {
  return sizes[kind as ProcessNode['kind']] ?? sizes.task;
}

type Actor = 'human' | 'ai' | 'mixed' | 'equipment' | 'none';
function actorOf(node: ProcessNode): Actor {
  const kinds = new Set(node.activity?.resources.map((resource) => resource.kind) ?? []);
  if (kinds.has('ai') && kinds.has('human')) return 'mixed';
  if (kinds.has('ai')) return 'ai';
  if (kinds.has('human')) return 'human';
  if (kinds.has('equipment')) return 'equipment';
  return 'none';
}

const actorText: Record<Actor, string> = {
  human: '人',
  ai: 'AI',
  mixed: '人＋AI',
  equipment: '設備',
  none: '',
};

const minutes = (amount: Amount) => (amount.state === 'unknown' ? '未入力' : `${amount.decimal}分`);

/** The person-minutes of a task: each human resource's active minutes times its head count. */
function humanMinutes(node: ProcessNode) {
  const people = node.activity?.resources.filter((resource) => resource.kind === 'human') ?? [];
  if (!people.length) return '0分';
  if (people.some((person) => person.activeMinutes.state === 'unknown')) return '未入力';
  const total = people.reduce(
    (sum, person) =>
      sum + Number((person.activeMinutes as { decimal: string }).decimal) * person.count,
    0,
  );
  return Number.isFinite(total) ? `${Math.round(total * 100) / 100}分` : '未入力';
}

/**
 * The line under a task's name: who does it, how long it takes from start to finish and how many
 * of those minutes are people's own work.
 */
export function processTaskCaption(node: ProcessNode) {
  if (node.kind !== 'task' || !node.activity) return undefined;
  const who = actorText[actorOf(node)];
  const elapsed = node.activity.elapsedMinutes;
  const time = elapsed.state === 'unknown' ? '時間 未入力' : `経過 ${minutes(elapsed)}`;
  return `${who ? `${who} ・ ` : ''}${time}\n人の作業 ${humanMinutes(node)}`;
}

export function processOverlay(variant: ProcessVariant): Record<string, string> {
  return Object.fromEntries(
    variant.nodes.flatMap((node) => {
      const caption = processTaskCaption(node);
      return caption ? [[node.id, caption]] : [];
    }),
  );
}

const paint: Record<string, GraphNodeStyle> = {
  start: { fill: '#dcfce7', stroke: '#15803d', strokeWidth: 2 },
  end: { fill: '#fee2e2', stroke: '#b91c1c', strokeWidth: 3 },
  gateway: { fill: '#fef9c3', stroke: '#a16207', strokeWidth: 2 },
  human: { fill: '#ffffff', stroke: '#2563eb', strokeWidth: 2 },
  ai: { fill: '#f3e8ff', stroke: '#7e22ce', strokeWidth: 2 },
  mixed: { fill: '#e0f2fe', stroke: '#0369a1', strokeWidth: 2 },
  equipment: { fill: '#f1f5f9', stroke: '#475569', strokeWidth: 2 },
  none: { fill: '#ffffff', stroke: '#64748b', strokeWidth: 2 },
};
function styleOf(node: ProcessNode) {
  if (node.kind === 'start' || node.kind === 'end') return paint[node.kind];
  if (node.kind === 'task') return paint[actorOf(node)];
  return paint.gateway;
}

/** Columns from left to right: each node one past the furthest of its ordinary predecessors. */
function processRanks(variant: ProcessVariant) {
  const ids = variant.nodes.map((node) => node.id);
  const known = new Set(ids);
  const flow = variant.edges.filter(
    (edge) =>
      edge.kind === 'normal' && known.has(edge.from) && known.has(edge.to) && edge.from !== edge.to,
  );
  const incoming = new Map(ids.map((id) => [id, 0]));
  for (const edge of flow) incoming.set(edge.to, incoming.get(edge.to)! + 1);
  const rank = new Map<string, number>();
  const queue = ids.filter((id) => incoming.get(id) === 0);
  for (const id of queue) rank.set(id, 0);
  while (queue.length) {
    const id = queue.shift()!;
    for (const edge of flow.filter((e) => e.from === id)) {
      rank.set(edge.to, Math.max(rank.get(edge.to) ?? 0, rank.get(id)! + 1));
      incoming.set(edge.to, incoming.get(edge.to)! - 1);
      if (incoming.get(edge.to) === 0) queue.push(edge.to);
    }
  }
  // A cycle of ordinary flows is not a valid process, but it still draws: what is left goes on.
  let next = Math.max(-1, ...rank.values()) + 1;
  for (const id of ids) if (!rank.has(id)) rank.set(id, next++);
  return rank;
}

/** Start, end and gateways without a lane sit in the lane of the work they lead to or follow. */
function processLanes(variant: ProcessVariant) {
  const lanes = new Set(variant.lanes.map((lane) => lane.id));
  const own = new Map(
    variant.nodes.map((node) => [
      node.id,
      node.laneId && lanes.has(node.laneId) ? node.laneId : undefined,
    ]),
  );
  const resolved = new Map(own);
  const flow = variant.edges.filter((edge) => edge.kind === 'normal');
  for (let pass = 0; pass < variant.nodes.length; pass++) {
    let changed = false;
    for (const node of variant.nodes) {
      if (resolved.get(node.id)) continue;
      const before = node.kind === 'start' ? [] : flow.filter((edge) => edge.to === node.id);
      const after = flow.filter((edge) => edge.from === node.id);
      const lane =
        before.map((edge) => resolved.get(edge.from)).find(Boolean) ??
        after.map((edge) => resolved.get(edge.to)).find(Boolean);
      if (lane) {
        resolved.set(node.id, lane);
        changed = true;
      }
    }
    if (!changed) break;
  }
  const first = variant.lanes[0]?.id;
  return new Map(variant.nodes.map((node) => [node.id, resolved.get(node.id) ?? first]));
}

export function projectProcessVariant(variant: ProcessVariant): GraphDocument {
  const { band, column, row, inset } = processLayout;
  const rank = processRanks(variant);
  const laneOf = processLanes(variant);
  const laneIds = variant.lanes.length ? variant.lanes.map((lane) => lane.id) : [undefined];
  // Nodes that share a lane and a column stack in rows, in the order the variant lists them.
  const cells = new Map<string, string[]>();
  for (const node of variant.nodes) {
    const key = `${laneOf.get(node.id) ?? ''}\u0000${rank.get(node.id)}`;
    cells.set(key, [...(cells.get(key) ?? []), node.id]);
  }
  const rowOf = new Map<string, number>();
  const rowsIn = new Map<string | undefined, number>();
  for (const [key, ids] of cells) {
    const lane = key.split('\u0000')[0] || undefined;
    ids.forEach((id, index) => rowOf.set(id, index));
    rowsIn.set(lane, Math.max(rowsIn.get(lane) ?? 1, ids.length));
  }
  const laneTop = new Map<string | undefined, number>();
  let y = 0;
  for (const lane of laneIds) {
    laneTop.set(lane, y);
    y += (rowsIn.get(lane) ?? 1) * row + 16;
  }
  const columns = Math.max(1, ...[...rank.values()].map((value) => value + 1));
  const left = variant.lanes.length ? band + inset : inset;
  const width = left + columns * column;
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
    // The drawing places start, end and lane-less gateways in a lane, so they also belong to it
    // here: a collapsed lane then hides them with its work. The process content is unchanged.
    nodes: variant.nodes.map((node) => {
      const lane = variant.lanes.length ? laneOf.get(node.id) : undefined;
      return {
        id: node.id,
        type: node.kind,
        attributes: { title: node.title },
        ...(lane ? { sectionId: lane } : {}),
      };
    }),
    edges: variant.edges.map((edge) => ({
      id: edge.id,
      from: edge.from,
      to: edge.to,
      type: edge.kind,
      attributes: {},
    })),
    presentation: {
      nodes: Object.fromEntries(
        variant.nodes.map((node) => {
          const size = processNodeSize(node.kind);
          const lane = laneOf.get(node.id);
          return [
            node.id,
            {
              x: left + rank.get(node.id)! * column + (column - 38 - size.width) / 2,
              y: laneTop.get(lane)! + 8 + rowOf.get(node.id)! * row + (row - size.height) / 2,
              style: styleOf(node),
            },
          ];
        }),
      ),
      sections: Object.fromEntries(
        variant.lanes.map((lane, index) => [
          lane.id,
          {
            x: 0,
            y: laneTop.get(lane.id)!,
            width,
            height: (rowsIn.get(lane.id) ?? 1) * row + 16,
            style: { fill: index % 2 ? '#f8fafc' : '#ffffff', stroke: '#64748b' },
          },
        ]),
      ),
    },
  };
}

/** The height of a projected drawing: its lanes, or its nodes when it has none. */
export function processDrawingHeight(graph: GraphDocument) {
  return Math.max(
    0,
    ...Object.values(graph.presentation.sections).map((frame) => frame.y + frame.height),
    ...graph.nodes.map(
      (node) => (graph.presentation.nodes[node.id]?.y ?? 0) + processNodeSize(node.type).height,
    ),
  );
}
