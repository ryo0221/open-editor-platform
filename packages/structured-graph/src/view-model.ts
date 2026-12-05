import { canonicalJson } from '@editor-platform/artifact-core';
import { type Bounds } from '@editor-platform/editor-core';
import { type GraphAttributeDraft } from './attribute-draft';
import {
  fitGraphRoutesToShapes,
  routeGraphEdge,
  separateGraphRoutes,
  type GraphRoute,
  type GraphRouteEnds,
} from './routing';
import { graphShapeHeight, resolveGraphNodeLook, type GraphNodeLook } from './shape';
import {
  graphNodeSize,
  placeMeasuredGraphEdgeLabels,
  type GraphCamera,
  type GraphEdgeLabel,
  type GraphNodeSize,
} from './display';
import { graphElementLabel } from './diagnostics';
import {
  defaultGraphPosition,
  type GraphDocument,
  type GraphEdge,
  type GraphNode,
  type GraphSection,
  type Position,
} from './model';
import { type GraphProfile } from './profile';
import { graphCommand, type GraphIntent, type GraphSectionBounds } from './commands';
import { graphSectionAncestors, graphSectionSubtree } from './model';

export type GraphBox = Position & GraphNodeSize;
export type GraphScope = 'graph' | 'node' | 'edge' | 'section';
export type GraphApply = (intents: GraphIntent[], base?: string) => boolean;
export interface GraphDefinitionTarget {
  scope: GraphScope;
  type?: string;
}
export interface GraphDeletion {
  id: string;
  base: string;
}
export interface GraphDrag {
  id: string;
  pointer: number;
  start: Position;
  initial: Position;
  position: Position;
  base: string;
}
/** A Section frame gesture: a move takes its contents along, a resize changes the frame only. */
export interface GraphSectionDrag {
  id: string;
  mode: 'move' | 'resize';
  pointer: number;
  start: Position;
  initial: GraphSectionBounds;
  bounds: GraphSectionBounds;
  base: string;
}
export interface GraphEndpointGesture {
  id: string;
  side: 'from' | 'to';
  pointer: number;
  base: string;
  point: Position;
  target?: string;
  reason?: string;
}
export type GraphNodeSizeOption = GraphNodeSize | ((node: GraphNode) => GraphNodeSize);
export type GraphLabelSizes = Map<string, GraphNodeSize & { text: string }>;
export type GraphNodeHeights = Map<string, { key: string; height: number }>;

export const errorMessage = (error: unknown) =>
  String(error instanceof Error ? error.message : error);

export { defaultGraphPosition };

export const hasComposingDraft = (drafts: Map<string, GraphAttributeDraft>) =>
  [...drafts.values()].some((draft) => draft.composing);

export function resolveGraphSelection(
  graph: GraphDocument,
  profile: GraphProfile,
  selected: string,
) {
  const node = graph.nodes.find((n) => n.id === selected),
    edge = graph.edges.find((e) => e.id === selected),
    section = graph.sections.find((s) => s.id === selected);
  const type = node
    ? profile.nodes[node.type]
    : edge
      ? profile.edges[edge.type]
      : section
        ? (profile.sections[section.type] ?? { schema: {} })
        : profile.graph;
  const scope: GraphScope = node ? 'node' : edge ? 'edge' : section ? 'section' : 'graph',
    attributes = node?.attributes ?? edge?.attributes ?? section?.attributes ?? graph.attributes;
  const id = node?.id ?? edge?.id ?? section?.id ?? graph.id;
  return { node, edge, section, type, scope, attributes, id };
}

export function graphInspectorTitle(
  profile: GraphProfile,
  label: (id: string) => string,
  node: GraphNode | undefined,
  edge: GraphEdge | undefined,
  section?: GraphSection,
) {
  return node
    ? label(node.id)
    : edge
      ? (profile.edges[edge.type].ui?.label ?? edge.type)
      : section
        ? label(section.id)
        : undefined;
}

/**
 * A named connection shows its name alone; an unnamed one shows its relation type, or nothing
 * when that type's caption is hidden.
 */
export function graphEdgeText(profile: GraphProfile, edge: GraphEdge, typeHidden = false) {
  const ui = profile.edges[edge.type]?.ui;
  const text = typeHidden ? '' : (ui?.label ?? edge.type);
  const value = ui?.labelField ? edge.attributes[ui.labelField] : undefined;
  return typeof value === 'string' && value.trim()
    ? value
    : typeof value === 'number' || typeof value === 'boolean'
      ? String(value)
      : text;
}

export function graphNeighbors(
  graph: GraphDocument,
  node: GraphNode | undefined,
  adjacent: boolean,
) {
  const neighbors = new Set(node ? [node.id] : []);
  if (node && adjacent)
    for (const edge of graph.edges) {
      if (edge.from === node.id) neighbors.add(edge.to);
      if (edge.to === node.id) neighbors.add(edge.from);
    }
  return neighbors;
}

export interface GraphSceneInput {
  graph: GraphDocument;
  profile: GraphProfile;
  drag?: GraphDrag;
  sectionDrag?: GraphSectionDrag;
  /** Private view state: collapsed Sections draw as one box. Content never changes. */
  collapsed?: ReadonlySet<string>;
  visibleNodeIds?: string[];
  visibleEdgeTypes?: string[];
  nodeSize?: GraphNodeSizeOption;
  nodeHeights: GraphNodeHeights;
  labelSizes: GraphLabelSizes;
  overlay?: Record<string, string>;
  readOnly: boolean;
  hiddenTypeCaptions?: GraphHiddenTypeCaptions;
}

/** Type names whose canvas caption is left out (GraphSurface `hiddenTypeCaptions`). */
export interface GraphHiddenTypeCaptions {
  nodes?: readonly string[];
  edges?: readonly string[];
  sections?: readonly string[];
}

/** Only the coordinates: shape and style must not reach drag comparisons or move commands. */
function graphNodePosition(graph: GraphDocument, id: string, index: number): Position {
  const saved = graph.presentation.nodes[id];
  return saved ? { x: saved.x, y: saved.y } : defaultGraphPosition(index);
}

function graphNodePositions(graph: GraphDocument, drag: GraphDrag | undefined) {
  return Object.fromEntries(
    graph.nodes.map((n, i) => [
      n.id,
      drag?.id === n.id ? drag.position : graphNodePosition(graph, n.id, i),
    ]),
  );
}

function graphNodeSizing(
  input: GraphSceneInput,
  label: (id: string) => string,
  looks: Record<string, GraphNodeLook>,
) {
  const { graph, profile, overlay, readOnly, nodeSize, nodeHeights } = input;
  const nodeSizeKey = (node: GraphNode) =>
    canonicalJson([
      graph.id,
      label(node.id),
      profile.nodes[node.type].ui?.label ?? node.type,
      overlay?.[node.id] ?? null,
      readOnly,
      looks[node.id].shape,
    ]);
  const sizeOf = (node: GraphNode): GraphNodeSize => {
    if (nodeSize !== undefined)
      return graphNodeSize(typeof nodeSize === 'function' ? nodeSize(node) : nodeSize);
    const measured = nodeHeights.get(node.id);
    // The measured label height grows to the height the node's shape needs to hold it.
    return {
      width: 200,
      height:
        measured?.key === nodeSizeKey(node)
          ? graphShapeHeight(looks[node.id].shape, measured.height)
          : 70,
    };
  };
  return { nodeSizeKey, sizeOf };
}

/**
 * Routes and labels of the drawn connections. `boxes` are the drawn nodes and collapsed Sections,
 * which routes avoid; `frames` are the open Section frames a connection may end at (#594), which
 * routes may cross like the frames of every other Section.
 */
function graphEdgeLayout(
  input: GraphSceneInput,
  edges: GraphEdge[],
  boxes: Record<string, GraphBox>,
  frames: Record<string, GraphBox>,
  looks: Record<string, GraphNodeLook>,
  edgeText: (edge: GraphEdge) => string,
) {
  const { visibleEdgeTypes, labelSizes } = input;
  const end = (id: string) => (Object.hasOwn(boxes, id) ? boxes[id] : frames[id]);
  const visibleEdges = edges.filter(
    (edge) =>
      end(edge.from) && end(edge.to) && (!visibleEdgeTypes || visibleEdgeTypes.includes(edge.type)),
  );
  const ends = new Map<string, GraphRouteEnds>(
    visibleEdges.map((edge) => [
      edge.id,
      {
        source: end(edge.from),
        target: end(edge.to),
        sourceShape: looks[edge.from]?.shape ?? 'rectangle',
        targetShape: looks[edge.to]?.shape ?? 'rectangle',
      },
    ]),
  );
  const separated = separateGraphRoutes(
    new Map(
      visibleEdges.map((edge) => [
        edge.id,
        routeGraphEdge(end(edge.from), end(edge.to), Object.values(boxes), edge.from === edge.to),
      ]),
    ),
    ends,
    Object.values(boxes),
  );
  const routes = fitGraphRoutesToShapes(separated, ends);
  const edgeLabels = placeMeasuredGraphEdgeLabels(
    visibleEdges.map((edge) => ({
      id: edge.id,
      route: routes.get(edge.id)!,
      text: edgeText(edge),
      size: labelSizes.get(edge.id)?.text === edgeText(edge) ? labelSizes.get(edge.id) : undefined,
    })),
    Object.values(boxes),
  );
  return { visibleEdges, routes, edgeLabels };
}

const collapsedSize = { width: 240, height: 56 };
/** The ID of a summary line that stands for the connections into a collapsed Section. */
/** The collapsed Section a summary line stands for, whether the line leaves or enters it. */
export const graphSummaryTarget = (
  edge: Pick<GraphEdge, 'from' | 'to'>,
  collapsedBoxes: Record<string, unknown>,
) => (Object.hasOwn(collapsedBoxes, edge.from) ? edge.from : edge.to);
export const graphSummaryEdgeId = (from: string, to: string, type: string) =>
  `section-summary:${canonicalJson([from, to, type])}`;
/**
 * Section frames (with a move or resize preview), what collapsed Sections hide, and the
 * connections redrawn to them: one summary line per other end, direction and type.
 */
function graphSectionLayout(input: GraphSceneInput, positions: Record<string, Position>) {
  const { graph, sectionDrag, collapsed = new Set<string>(), visibleNodeIds } = input;
  const shown = visibleNodeIds && new Set(visibleNodeIds);
  const frames: Record<string, GraphSectionBounds> = {};
  for (const s of graph.sections) {
    const { x, y, width, height } = graph.presentation.sections[s.id];
    frames[s.id] = { x, y, width, height };
  }
  if (sectionDrag && frames[sectionDrag.id]) {
    if (sectionDrag.mode === 'resize') frames[sectionDrag.id] = sectionDrag.bounds;
    else {
      const dx = sectionDrag.bounds.x - sectionDrag.initial.x,
        dy = sectionDrag.bounds.y - sectionDrag.initial.y,
        subtree = graphSectionSubtree(graph.sections, sectionDrag.id);
      for (const id of subtree)
        frames[id] = { ...frames[id], x: frames[id].x + dx, y: frames[id].y + dy };
      for (const n of graph.nodes)
        if (n.sectionId !== undefined && subtree.has(n.sectionId))
          positions[n.id] = { x: positions[n.id].x + dx, y: positions[n.id].y + dy };
    }
  }
  // The outermost collapsed Section that holds each Section (itself included).
  const holder = (sectionId: string) =>
    [...(graphSectionAncestors(graph.sections, sectionId) ?? []).reverse(), sectionId].find((id) =>
      collapsed.has(id),
    );
  const hiddenSections = new Set(
    graph.sections.filter((s) => s.parentId !== undefined && holder(s.parentId)).map((s) => s.id),
  );
  // Hidden nodes and Sections stand for their outermost collapsed Section, which is also where
  // connections that end at them (#594) are redrawn.
  const representative = new Map<string, string>();
  for (const n of graph.nodes) {
    const h = n.sectionId === undefined ? undefined : holder(n.sectionId);
    if (h) representative.set(n.id, h);
  }
  for (const s of hiddenSections) representative.set(s, holder(s)!);
  const collapsedBoxes: Record<string, GraphBox> = {};
  for (const id of collapsed)
    if (frames[id] && !hiddenSections.has(id))
      collapsedBoxes[id] = {
        x: frames[id].x,
        y: frames[id].y,
        width: Math.min(frames[id].width, collapsedSize.width),
        height: collapsedSize.height,
      };
  const summaries = new Map<string, { edge: GraphEdge; count: number }>(),
    edges: GraphEdge[] = [],
    edgeIds = new Set(graph.edges.map((e) => e.id));
  for (const edge of graph.edges) {
    // The Host filter applies to the real node ends, before members are replaced by their
    // Section. Sections are not filtered, so a Section end always passes.
    if (shown && ![edge.from, edge.to].every((id) => shown.has(id) || Object.hasOwn(frames, id)))
      continue;
    const from = representative.get(edge.from) ?? edge.from,
      to = representative.get(edge.to) ?? edge.to;
    if (from === edge.from && to === edge.to) {
      edges.push(edge);
      continue;
    }
    // Both ends inside the same collapsed Section: nothing crosses its edge.
    if (from === to) continue;
    const key = graphSummaryEdgeId(from, to, edge.type),
      summary = summaries.get(key);
    if (summary) summary.count++;
    else {
      // A saved edge may carry any valid ID, so a summary never reuses one.
      let id = key;
      while (edgeIds.has(id)) id += '~';
      edgeIds.add(id);
      const line = { id, type: edge.type, from, to, attributes: {} };
      summaries.set(key, { edge: line, count: 1 });
      edges.push(line);
    }
  }
  const depth = (id: string) => graphSectionAncestors(graph.sections, id)?.length ?? 0;
  const order = [...graph.sections]
    .filter((s) => !hiddenSections.has(s.id))
    .sort((a, b) => depth(a.id) - depth(b.id));
  return {
    frames,
    order,
    representative,
    collapsedBoxes,
    edges,
    // Keyed by the drawn line's ID, which differs from the grouping key after a collision.
    summaries: new Map([...summaries.values()].map((s) => [s.edge.id, s])),
  };
}

function graphDrawingBounds(
  boxes: Record<string, GraphBox>,
  routes: Map<string, GraphRoute>,
  edgeLabels: Map<string, GraphEdgeLabel>,
): Bounds[] {
  return [
    ...Object.values(boxes),
    ...[...routes.values()].flatMap((route) =>
      route.points.map((point) => ({ ...point, width: 1, height: 1 })),
    ),
    ...[...edgeLabels.values()].filter((label) => !label.deferred).map((label) => label.bounds),
  ];
}

export function computeGraphScene(input: GraphSceneInput) {
  const { graph, profile, visibleNodeIds, nodeSize, nodeHeights, labelSizes } = input;
  const positions = graphNodePositions(graph, input.drag);
  const sections = graphSectionLayout(input, positions);
  const visible = graph.nodes.filter(
    (n) => !sections.representative.has(n.id) && (!visibleNodeIds || visibleNodeIds.includes(n.id)),
  );
  const label = (id: string) => graphElementLabel(graph, profile, id);
  const looks: Record<string, GraphNodeLook> = Object.fromEntries([
    ...graph.nodes.map((node) => [node.id, resolveGraphNodeLook(graph, profile, node)]),
    ...Object.keys(sections.collapsedBoxes).map((id) => [id, { shape: 'rectangle', style: {} }]),
  ]);
  const { nodeSizeKey, sizeOf } = graphNodeSizing(input, label, looks);
  const boxes: Record<string, GraphBox> = {
    ...Object.fromEntries(
      visible.map((node) => [
        node.id,
        {
          ...positions[node.id],
          ...sizeOf(node),
        },
      ]),
    ),
    ...sections.collapsedBoxes,
  };
  const edgeText = (edge: GraphEdge) => {
    const summary = sections.summaries.get(edge.id);
    return summary
      ? `${profile.edges[edge.type]?.ui?.label ?? edge.type} ×${summary.count}`
      : graphEdgeText(profile, edge, !!input.hiddenTypeCaptions?.edges?.includes(edge.type));
  };
  // Open, drawn Section frames that connections may end at (#594).
  const frameEnds: Record<string, GraphBox> = Object.fromEntries(
    sections.order
      .filter((s) => !Object.hasOwn(sections.collapsedBoxes, s.id))
      .map((s) => [s.id, sections.frames[s.id]]),
  );
  const { visibleEdges, routes, edgeLabels } = graphEdgeLayout(
    input,
    sections.edges,
    boxes,
    frameEnds,
    looks,
    edgeText,
  );
  const drawingBounds = [
    ...graphDrawingBounds(boxes, routes, edgeLabels),
    ...sections.order
      .filter((s) => !sections.collapsedBoxes[s.id])
      .map((s) => sections.frames[s.id]),
  ];
  const filterKey = canonicalJson(visibleNodeIds ? [...new Set(visibleNodeIds)].sort() : null);
  const labelsMeasured = visibleEdges.every(
    // Refused routes retain their diagnostic, but mount no edge label to measure.
    (edge) =>
      !routes.get(edge.id)!.path ||
      !edgeText(edge) ||
      labelSizes.get(edge.id)?.text === edgeText(edge),
  );
  const nodesMeasured =
    nodeSize !== undefined ||
    visible.every((node) => nodeHeights.get(node.id)?.key === nodeSizeKey(node));
  const worldWidth = Math.max(900, ...drawingBounds.map((box) => box.x + box.width + 60)),
    worldHeight = Math.max(500, ...drawingBounds.map((box) => box.y + box.height + 70));
  return {
    positions,
    sections,
    visible,
    label,
    nodeSizeKey,
    /** Size of any node, drawn or hidden by a filter or a collapsed Section. */
    sizeOf,
    boxes,
    looks,
    visibleEdges,
    routes,
    edgeText,
    edgeLabels,
    drawingBounds,
    filterKey,
    labelsMeasured,
    nodesMeasured,
    worldWidth,
    worldHeight,
  };
}
export type GraphScene = ReturnType<typeof computeGraphScene>;

/**
 * The Section a point lands in: the innermost drawn, open frame that holds it. Among frames of
 * the same depth the one drawn last wins. `null` means outside every frame.
 */
export function graphDropSection(
  graph: GraphDocument,
  sections: Pick<GraphScene['sections'], 'frames' | 'order' | 'collapsedBoxes'>,
  point: Position,
): string | null {
  let found: string | null = null,
    foundDepth = -1;
  for (const s of sections.order) {
    const frame = sections.frames[s.id];
    if (!frame || Object.hasOwn(sections.collapsedBoxes, s.id)) continue;
    const { x, y } = point;
    if (x < frame.x || y < frame.y || x > frame.x + frame.width || y > frame.y + frame.height)
      continue;
    const depth = graphSectionAncestors(graph.sections, s.id)?.length ?? 0;
    if (depth >= foundDepth) [found, foundDepth] = [s.id, depth];
  }
  return found;
}

/**
 * A node drop as one edit: the move, plus the membership of the frame its centre lands in. Outside
 * every frame the membership is cleared, or kept with `outside: 'keep'`; with `mode: 'move-only'`
 * the membership never changes. A membership the Profile
 * or a read-only Section refuses leaves the node in its Section and only moves it; `refused` says
 * why.
 */
export function graphNodeDropIntents(input: {
  graph: GraphDocument;
  profile: GraphProfile;
  sections: Pick<GraphScene['sections'], 'frames' | 'order' | 'collapsedBoxes'>;
  id: string;
  position: Position;
  /** The node's drawn size; its centre decides the frame. */
  size: GraphNodeSize;
  outside?: 'clear' | 'keep';
  /**
   * `'move-only'` never changes the membership: the drop is only the move, and `moveOnly` says that
   * the membership would otherwise have changed. Default `'membership'`.
   */
  mode?: 'membership' | 'move-only';
}): { intents: GraphIntent[]; target: string | null; refused?: unknown; moveOnly?: true } {
  const { graph, profile, sections, id, position, size, outside = 'clear' } = input;
  const move: GraphIntent = { type: 'move-node', id, position };
  const node = graph.nodes.find((n) => n.id === id);
  const target = graphDropSection(graph, sections, {
    x: position.x + size.width / 2,
    y: position.y + size.height / 2,
  });
  if (!node || target === (node.sectionId ?? null) || (target === null && outside === 'keep'))
    return { intents: [move], target };
  if (input.mode === 'move-only') return { intents: [move], target, moveOnly: true };
  const intents: GraphIntent[] = [move, { type: 'set-node-section', id, sectionId: target }];
  try {
    graphCommand(profile, intents).apply(graph);
    return { intents, target };
  } catch (refused) {
    return { intents: [move], target, refused };
  }
}

export function initialGraphCamera(initialView: GraphInitialView): GraphCamera {
  const view =
    typeof initialView === 'object' &&
    [initialView.x, initialView.y, initialView.zoom].every(Number.isFinite) &&
    initialView.zoom > 0
      ? initialView
      : { x: 0, y: 0, zoom: 1 };
  return { x: view.x, y: view.y, zoom: Math.max(0.001, Math.min(2, view.zoom)) };
}

/**
 * The camera a Surface opens with (#589): `fit` shows the whole drawing and never magnifies
 * it (a selection is only emphasized); `selection` opens on the selected node and its
 * neighbours, as `fit` without one.
 */
export type GraphInitialView = 'origin' | 'fit' | 'selection' | GraphCamera;
/** The largest zoom an automatic Fit of the whole drawing opens with: it never magnifies. */
export const graphFitMaxZoom = 1;
/**
 * The camera after a ctrl/⌘ wheel step (or a pinch) at `cursor` in canvas pixels: the point
 * under the cursor stays under it, as in drawing tools (#589). `scroll` is folded into the pan.
 */
export function wheelGraphCamera(
  camera: GraphCamera,
  cursor: { x: number; y: number },
  scroll: { x: number; y: number },
  deltaY: number,
): GraphCamera {
  const zoom = Math.max(0.001, Math.min(2, camera.zoom * Math.exp(-deltaY * 0.002)));
  const world = {
    x: (cursor.x + scroll.x - camera.x) / camera.zoom,
    y: (cursor.y + scroll.y - camera.y) / camera.zoom,
  };
  return { x: cursor.x - world.x * zoom, y: cursor.y - world.y * zoom, zoom };
}

/** Screen pixels kept free beyond the drawing's left and top edges when they are scrolled to. */
export const graphScrollMargin = 20;

/**
 * The scrollable area of the canvas for a camera (#111). The camera draws a world point `p` at
 * `pan + p * zoom` in camera pixels. Native scrolling cannot go below 0, so when the drawing (or
 * a negative coordinate such as an empty Section above it) is drawn left of or above camera 0,
 * the whole area is shifted by `origin`: the plane is offset by `origin` and camera pixel
 * `c` sits at scroll position `c + origin`. `width` and `height` reach the drawing's right and
 * bottom edges, and at least one viewport past `origin` so camera 0 can always be scrolled to.
 * Only the view changes; stored node and Section positions are never adjusted.
 */
export function graphCanvasExtent(input: {
  camera: GraphCamera;
  drawingBounds: Bounds[];
  world: GraphNodeSize;
  viewport: GraphNodeSize;
  /**
   * The camera pixel at the canvas's top left now (scroll minus the drawn origin). The area the
   * viewport already shows keeps its room on every side, so a pan or a drag that shrinks the
   * drawing's overhang still moves the drawing instead of being clamped at either scroll end.
   * Omit it (camera pixel 0) when the canvas is about to be shown from camera 0.
   */
  shown?: { x: number; y: number };
}) {
  const { camera, drawingBounds, world, viewport, shown = { x: 0, y: 0 } } = input;
  const minX = Math.min(0, ...drawingBounds.map((box) => box.x)),
    minY = Math.min(0, ...drawingBounds.map((box) => box.y));
  // Shift only what is actually drawn before camera 0, and then keep the margin beyond it.
  const shift = (hidden: number) => (hidden > 0 ? Math.ceil(hidden + graphScrollMargin) : 0);
  const origin = {
    x: Math.max(shift(-(camera.x + minX * camera.zoom)), Math.ceil(-shown.x)),
    y: Math.max(shift(-(camera.y + minY * camera.zoom)), Math.ceil(-shown.y)),
  };
  // The far edges reach the drawing, one viewport past a shifted origin, and the viewport
  // already shown when scrolled right or down (so a pan there is not clamped at the end).
  const reach = (shift: number, at: number, size: number, drawn: number) =>
    shift + Math.max(shift ? size : 0, at > 0 ? at + size : 0, drawn);
  return {
    origin,
    width: reach(origin.x, shown.x, viewport.width, camera.x + world.width * camera.zoom),
    height: reach(origin.y, shown.y, viewport.height, camera.y + world.height * camera.zoom),
  };
}
export type GraphCanvasExtent = ReturnType<typeof graphCanvasExtent>;

export const zoomOutStep = (z: number) =>
  Math.max(0.001, z > 0.25 ? Math.max(0.25, z - 0.25) : z / 2);
export const zoomInStep = (z: number) => Math.min(2, z + 0.25);

export const graphArrowKeys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'];
export const nudgedGraphPosition = (key: string, p: Position): Position => ({
  x: p.x + (key === 'ArrowRight' ? 10 : key === 'ArrowLeft' ? -10 : 0),
  y: p.y + (key === 'ArrowDown' ? 10 : key === 'ArrowUp' ? -10 : 0),
});

/**
 * What a dragged connection end lands on: a drawn node (within 14px of it), else a collapsed
 * Section's box, else the innermost open Section frame holding the point (#594). Whether the
 * edge type may end there is checked separately.
 */
export function findEndpointTarget(
  point: Position,
  visible: GraphNode[],
  boxes: Record<string, GraphBox>,
  sections?: {
    graph: GraphDocument;
    layout: Pick<GraphScene['sections'], 'frames' | 'order' | 'collapsedBoxes'>;
  },
) {
  const near = (box: GraphBox, pad: number) =>
    point.x >= box.x - pad &&
    point.x <= box.x + box.width + pad &&
    point.y >= box.y - pad &&
    point.y <= box.y + box.height + pad;
  const node = [...visible].reverse().find((node) => near(boxes[node.id], 14))?.id;
  if (node || !sections) return node;
  const collapsed = Object.entries(sections.layout.collapsedBoxes)
    .reverse()
    .find(([, box]) => near(box, 0))?.[0];
  return collapsed ?? graphDropSection(sections.graph, sections.layout, point) ?? undefined;
}

export function retainedDeletedDrafts(
  drafts: Map<string, GraphAttributeDraft>,
  graph: GraphDocument,
) {
  return [...drafts].filter(([id, draft]) =>
    draft.scope === 'graph' ? id !== graph.id : !graphDraftElement(draft, id, graph),
  );
}

function graphDraftElement(draft: GraphAttributeDraft, id: string, graph: GraphDocument) {
  const list =
    draft.scope === 'node'
      ? graph.nodes
      : draft.scope === 'edge'
        ? graph.edges
        : draft.scope === 'section'
          ? graph.sections
          : [];
  return list.find((element: { id: string }) => element.id === id);
}

/** The draft's current element attributes and type, or undefined when the element is gone. */
export function graphDraftTarget(
  draft: GraphAttributeDraft,
  id: string,
  graph: GraphDocument,
  profile: GraphProfile,
) {
  if (draft.scope === 'graph')
    return id === graph.id ? { type: profile.graph, attributes: graph.attributes } : undefined;
  const element = graphDraftElement(draft, id, graph);
  if (!element) return undefined;
  const type =
    draft.scope === 'node'
      ? profile.nodes[element.type]
      : draft.scope === 'edge'
        ? profile.edges[element.type]
        : profile.sections[element.type];
  return type && { type, attributes: element.attributes };
}

export function isGraphEdgeDimmed(
  edge: GraphEdge,
  node: GraphNode | undefined,
  highlightAdjacent: boolean,
) {
  return !!(highlightAdjacent && node && edge.from !== node.id && edge.to !== node.id);
}

export function graphNodeClassName(
  id: string,
  state: {
    selected: string;
    highlightAdjacent: boolean;
    node?: GraphNode;
    edge?: GraphEdge;
    neighbors: Set<string>;
    endpoint?: GraphEndpointGesture;
  },
) {
  const { selected, highlightAdjacent, node, edge, neighbors, endpoint } = state;
  return `ep-graph-node ${selected === id ? 'selected' : ''} ${highlightAdjacent && node && !neighbors.has(id) ? 'dimmed' : ''} ${edge && (edge.from === id || edge.to === id) ? 'connected' : ''} ${endpoint?.target === id ? (endpoint.reason ? 'invalid-target' : 'valid-target') : ''}`;
}
