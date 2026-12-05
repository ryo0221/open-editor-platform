import { type RefObject } from 'react';
import { type GraphEdgeLabel } from './display';
import { type GraphDocument, type GraphEdge, type GraphNode, type Position } from './model';
import { type GraphProfile } from './profile';
import { type GraphRoute } from './routing';
import { graphShapeLabels } from './view-appearance';
import { useGraphLabels } from './labels';
import { graphNodeIconPath, resolveGraphNodeIcon, type GraphNodeIcon } from './icon';
import {
  graphLabelColor,
  graphShapeMetrics,
  graphShapePath,
  graphShapePolygon,
  type GraphNodeLook,
} from './shape';
import { type EndpointHandlers, type NodeDragHandlers } from './view-gestures';
import { GraphSectionFrames, type SectionDragHandlers } from './view-sections';
import {
  graphNodeClassName,
  graphSummaryTarget,
  isGraphEdgeDimmed,
  type GraphBox,
  type GraphCanvasExtent,
  type GraphEndpointGesture,
  type GraphHiddenTypeCaptions,
  type GraphScene,
} from './view-model';

interface GraphEdgeViewProps {
  edge: GraphEdge;
  route: GraphRoute;
  placement: GraphEdgeLabel;
  text: string;
  displayText: string;
  /** An unnamed connection whose type caption is hidden draws no label box. */
  bare?: boolean;
  selected: boolean;
  dimmed: boolean;
  editable: boolean;
  marker: string;
  label: (id: string) => string;
  choose: (id: string) => boolean;
  endpointHandlers: EndpointHandlers;
  style?: { color?: string; dash?: number[] };
}

function GraphEdgeEndpoints({
  edge,
  route,
  text,
  endpointHandlers,
}: Pick<GraphEdgeViewProps, 'edge' | 'route' | 'text' | 'endpointHandlers'>) {
  return (['from', 'to'] as const).map((side) => {
    const point = side === 'from' ? route.source : route.target;
    return (
      <circle
        key={side}
        cx={point.x}
        cy={point.y}
        r="9"
        className="ep-graph-endpoint"
        role="button"
        tabIndex={0}
        aria-label={`Drag connection ${side}: ${text}`}
        onPointerDown={(event) => endpointHandlers.start(event, edge.id, side, point)}
        onPointerMove={(event) => endpointHandlers.move(event)}
        onPointerUp={(event) => endpointHandlers.end(event, edge, side)}
        onPointerCancel={() => endpointHandlers.cancel()}
        onLostPointerCapture={() => endpointHandlers.cancel()}
      />
    );
  });
}

function GraphEdgeView(props: GraphEdgeViewProps) {
  const { edge, route, placement, text, displayText, selected, marker, label, choose, style } =
    props;
  return (
    <g
      data-edge-id={edge.id}
      className={`ep-graph-edge ${selected ? 'selected' : ''} ${props.dimmed ? 'dimmed' : ''}`}
    >
      <path
        d={route.path}
        fill="none"
        stroke={style?.color ?? (selected ? '#2563eb' : '#64748b')}
        strokeWidth={selected ? 3 : 2}
        strokeDasharray={style?.dash?.join(' ')}
        markerEnd={`url(#${marker})`}
      />
      <path
        d={route.path}
        className="ep-graph-edge-hit"
        fill="none"
        stroke="transparent"
        strokeWidth="18"
        tabIndex={0}
        role="button"
        aria-label={`Select connection ${text}: ${label(edge.from)} to ${label(edge.to)}`}
        aria-description={displayText}
        onClick={() => choose(edge.id)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            choose(edge.id);
          }
        }}
      >
        <title>
          {displayText}: {label(edge.from)} → {label(edge.to)}
        </title>
      </path>
      {route.path && !props.bare && (
        <g
          className={`ep-graph-edge-label ${placement.deferred ? 'deferred' : ''}`}
          pointerEvents="none"
        >
          <rect
            x={placement.bounds.x}
            y={placement.bounds.y}
            width={placement.bounds.width}
            height={placement.bounds.height}
            rx="5"
          />
          {/* Measure glyphs at a stable local origin. Fractional route positions otherwise
              make getBBox rounding alternate label sizes and trigger a render/layout loop. */}
          <text
            x={0}
            y={4}
            transform={`translate(${placement.point.x} ${placement.point.y})`}
            textAnchor="middle"
          >
            {displayText}
          </text>
        </g>
      )}
      {!route.path && <GraphRouteMissing route={route} text={displayText} />}
      {selected && props.editable && <GraphEdgeEndpoints {...props} />}
    </g>
  );
}

/**
 * A connection without an orthogonal route: a red dashed straight line still shows which nodes it
 * joins, and a red mark at its middle explains why on hover, focus or tap instead of covering nodes
 * with the sentence.
 */
function GraphRouteMissing({ route, text }: { route: GraphRoute; text: string }) {
  const t = useGraphLabels();
  const mid = {
    x: (route.source.x + route.target.x) / 2,
    y: (route.source.y + route.target.y) / 2,
  };
  return (
    <>
      <path
        className="ep-graph-route-missing-line"
        d={`M${route.source.x},${route.source.y} L${route.target.x},${route.target.y}`}
        fill="none"
        stroke="#dc2626"
        strokeWidth="2"
        strokeDasharray="4 4"
        pointerEvents="none"
      />
      <g
        className="ep-graph-route-missing"
        transform={`translate(${mid.x} ${mid.y})`}
        tabIndex={0}
        role="img"
        aria-label={`No route: ${text}`}
        aria-description={t.routeMissing}
      >
        <title>{t.routeMissing}</title>
        <circle r="10" fill="#dc2626" />
        <text
          className="ep-graph-route-missing-mark"
          x={0}
          y={5}
          textAnchor="middle"
          fill="#ffffff"
        >
          !
        </text>
        <text className="ep-graph-route-missing-text" x={16} y={5}>
          {t.routeMissing}
        </text>
      </g>
    </>
  );
}

function GraphEndpointPreview({
  endpoint,
  route,
}: {
  endpoint: GraphEndpointGesture;
  route: GraphRoute;
}) {
  const fixed = endpoint.side === 'from' ? route.target : route.source;
  return (
    <path
      className="ep-graph-endpoint-preview"
      d={`M${fixed.x},${fixed.y} L${endpoint.point.x},${endpoint.point.y}`}
      fill="none"
      stroke={endpoint.target && !endpoint.reason ? '#16a34a' : '#d97706'}
      strokeWidth="3"
      strokeDasharray="6 4"
      pointerEvents="none"
    />
  );
}

interface GraphNodeViewProps {
  node: GraphNode;
  box: GraphBox;
  look: GraphNodeLook;
  className: string;
  text: string;
  typeLabel: string;
  icon?: GraphNodeIcon;
  overlayText?: string;
  autoSizeKey?: string;
  readOnly: boolean;
  nodeReadOnly: boolean;
  choose: (id: string) => boolean;
  nodeDrag: NodeDragHandlers;
}

/** Inline paint for a node: CSS variables so selection and target states can still override. */
function nodePaint(look: GraphNodeLook, box: GraphBox) {
  const { style, shape } = look,
    outline = shape !== 'rectangle';
  const local = { x: 0, y: 0, width: box.width, height: box.height };
  return {
    style: {
      ...(style.fill
        ? { '--ep-graph-node-fill': style.fill, color: graphLabelColor(style.fill) }
        : {}),
      ...(style.stroke ? { '--ep-graph-node-stroke': style.stroke } : {}),
      ...(style.strokeWidth ? { '--ep-graph-node-stroke-width': `${style.strokeWidth}px` } : {}),
      ...(style.dash?.length ? { '--ep-graph-node-border-style': 'dashed' } : {}),
    } as Record<string, string>,
    // The select button is clipped to the outline so the bounding box corners do not hit.
    clip: outline
      ? `polygon(${graphShapePolygon(shape, local)
          .map(
            (p) =>
              `${((p.x / box.width) * 100).toFixed(2)}% ${((p.y / box.height) * 100).toFixed(2)}%`,
          )
          .join(',')})`
      : undefined,
    inset: outline ? `${(graphShapeMetrics(shape).insetX * box.width).toFixed(1)}px` : undefined,
    path: outline ? graphShapePath(shape, local) : undefined,
  };
}

function GraphNodeView({
  node: n,
  box,
  look,
  className,
  text,
  typeLabel,
  icon,
  overlayText,
  autoSizeKey,
  readOnly,
  nodeReadOnly,
  choose,
  nodeDrag,
}: GraphNodeViewProps) {
  const paint = nodePaint(look, box);
  return (
    <div
      className={`${className} ${paint.style.color === '#ffffff' ? 'dark' : ''}`}
      style={{
        left: box.x,
        top: box.y,
        width: box.width,
        height: box.height,
        ...paint.style,
      }}
      data-node-id={n.id}
      data-auto-size-key={autoSizeKey}
      data-shape={look.shape}
      data-icon={icon}
    >
      {paint.path && (
        <svg
          className="ep-graph-node-shape"
          aria-hidden="true"
          width={box.width}
          height={box.height}
        >
          <path d={paint.path} strokeDasharray={look.style.dash?.join(' ')} />
        </svg>
      )}
      {icon && (
        <svg className="ep-graph-node-icon" aria-hidden="true" viewBox="0 0 24 24">
          <path d={graphNodeIconPath(icon)} />
        </svg>
      )}
      <button
        className="ep-graph-node-select"
        aria-label={`Select node ${text}`}
        aria-description={look.shape === 'rectangle' ? undefined : graphShapeLabels[look.shape]}
        title={text}
        style={{
          color: paint.style.color,
          ...(paint.clip
            ? { clipPath: paint.clip, paddingLeft: paint.inset, paddingRight: paint.inset }
            : {}),
        }}
        onClick={() => choose(n.id)}
        onPointerDown={(event) => nodeDrag.start(event, n)}
        onPointerMove={(event) => nodeDrag.move(event)}
        onPointerUp={(event) => nodeDrag.move(event, true)}
        onPointerCancel={() => nodeDrag.cancel()}
        onLostPointerCapture={() => nodeDrag.cancel()}
      >
        <span className="ep-graph-node-content">
          {text}
          {typeLabel && <small>{typeLabel}</small>}
          {overlayText && <span>{overlayText}</span>}
        </span>
      </button>
      {!readOnly && (
        <button
          className="ep-graph-drag"
          aria-label={`Move node ${text}`}
          disabled={readOnly || nodeReadOnly}
          onPointerDown={(event) => nodeDrag.start(event, n)}
          onPointerMove={(event) => nodeDrag.move(event)}
          onPointerUp={(event) => nodeDrag.move(event, true)}
          onPointerCancel={() => nodeDrag.cancel()}
          onLostPointerCapture={() => nodeDrag.cancel()}
        >
          ↔
        </button>
      )}
    </div>
  );
}

export interface GraphCanvasProps {
  canvasRef: RefObject<HTMLDivElement | null>;
  scene: GraphScene;
  zoom: number;
  pan: Position;
  /** The scrollable area and the origin the plane is drawn from (#111). */
  extent: GraphCanvasExtent;
  marker: string;
  profile: GraphProfile;
  selected: string;
  node?: GraphNode;
  edge?: GraphEdge;
  neighbors: Set<string>;
  highlightAdjacent: boolean;
  readOnly: boolean;
  autoSize: boolean;
  overlay?: Record<string, string>;
  endpoint?: GraphEndpointGesture;
  choose: (id: string) => boolean;
  nodeDrag: NodeDragHandlers;
  endpointHandlers: EndpointHandlers;
  graph: GraphDocument;
  collapsed: ReadonlySet<string>;
  toggleSection: (id: string) => void;
  sectionHandlers: SectionDragHandlers;
  /** True when Sections cannot be edited here; they still draw and collapse. */
  sectionsReadOnly: boolean;
  hiddenTypeCaptions?: GraphHiddenTypeCaptions;
  sectionHeader?: 'top' | 'side';
}

function GraphEdges(props: GraphCanvasProps) {
  const { scene, profile, selected, node, highlightAdjacent, readOnly } = props;
  return (
    [...scene.visibleEdges]
      // Keep selected handles above other connections' hit strokes.
      .sort((a, b) => Number(a.id === selected) - Number(b.id === selected))
      .map((edge) => {
        const edgeType = profile.edges[edge.type],
          // A summary line selects its collapsed Section, whichever end it is, not a connection.
          summary = scene.sections.summaries.has(edge.id);
        return (
          <GraphEdgeView
            key={edge.id}
            edge={edge}
            route={scene.routes.get(edge.id)!}
            placement={scene.edgeLabels.get(edge.id)!}
            text={edgeType?.ui?.label ?? edge.type}
            displayText={scene.edgeText(edge)}
            bare={!scene.edgeText(edge) && !!props.hiddenTypeCaptions?.edges?.includes(edge.type)}
            selected={selected === edge.id}
            dimmed={isGraphEdgeDimmed(edge, node, highlightAdjacent)}
            editable={!readOnly && !edgeType?.readOnly && !summary}
            marker={props.marker}
            label={scene.label}
            choose={
              summary
                ? () => props.choose(graphSummaryTarget(edge, scene.sections.collapsedBoxes))
                : props.choose
            }
            endpointHandlers={props.endpointHandlers}
            style={edgeType?.ui?.edgeStyle}
          />
        );
      })
  );
}

function GraphNodes(props: GraphCanvasProps) {
  const { scene, profile, overlay, readOnly } = props;
  return scene.visible.map((n) => (
    <GraphNodeView
      key={n.id}
      node={n}
      box={scene.boxes[n.id]}
      look={scene.looks[n.id]}
      className={graphNodeClassName(n.id, props)}
      text={scene.label(n.id)}
      typeLabel={
        props.hiddenTypeCaptions?.nodes?.includes(n.type)
          ? ''
          : (profile.nodes[n.type].ui?.label ?? n.type)
      }
      icon={resolveGraphNodeIcon(profile, n)}
      overlayText={overlay?.[n.id]}
      autoSizeKey={props.autoSize ? scene.nodeSizeKey(n) : undefined}
      readOnly={readOnly}
      nodeReadOnly={!!profile.nodes[n.type].readOnly}
      choose={props.choose}
      nodeDrag={props.nodeDrag}
    />
  ));
}

export function GraphCanvas(props: GraphCanvasProps) {
  const { canvasRef, scene, zoom, pan, extent, marker, endpoint } = props;
  const { worldWidth, worldHeight, routes, label } = scene;
  const { origin } = extent;
  const t = useGraphLabels();
  return (
    <div
      className="ep-graph-canvas"
      ref={canvasRef}
      aria-label="Graph canvas"
      role="group"
      tabIndex={0}
    >
      <div className="ep-graph-world" style={{ width: extent.width, height: extent.height }}>
        <div
          className="ep-graph-plane"
          style={{
            width: worldWidth,
            height: worldHeight,
            left: origin.x,
            top: origin.y,
            transform: `translate(${pan.x}px,${pan.y}px) scale(${zoom})`,
          }}
        >
          <GraphSectionFrames
            graph={props.graph}
            profile={props.profile}
            scene={scene}
            selected={props.selected}
            readOnly={props.readOnly || props.sectionsReadOnly}
            collapsed={props.collapsed}
            toggle={props.toggleSection}
            choose={props.choose}
            handlers={props.sectionHandlers}
            edge={props.edge}
            endpoint={endpoint}
            hiddenTypes={props.hiddenTypeCaptions?.sections}
            header={props.sectionHeader}
          />
          <svg width={worldWidth} height={worldHeight} aria-label="Graph connections">
            <defs>
              <marker
                id={marker}
                markerWidth="10"
                markerHeight="10"
                refX="9"
                refY="3"
                orient="auto"
                markerUnits="strokeWidth"
              >
                <path d="M0,0 L0,6 L9,3 z" fill="context-stroke" />
              </marker>
            </defs>
            <GraphEdges {...props} />
            {endpoint && routes.has(endpoint.id) && (
              <GraphEndpointPreview endpoint={endpoint} route={routes.get(endpoint.id)!} />
            )}
          </svg>
          <GraphNodes {...props} />
        </div>
      </div>
      {endpoint && (
        <p className="ep-graph-gesture-status" role="status">
          {endpoint.target && !endpoint.reason
            ? `${label(endpoint.target)}へ接続します`
            : (endpoint.reason ?? '接続先のノードかまとまりへ端点を移動してください。')}
        </p>
      )}
      {!scene.visible.length && !scene.sections.order.length && (
        <p className="ep-graph-empty">{t.noVisibleNodes}</p>
      )}
    </div>
  );
}
