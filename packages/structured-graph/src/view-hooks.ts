import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { type Bounds } from '@editor-platform/editor-core';
import { fitGraphView, type GraphCamera, type GraphNodeSize } from './display';
import { formatGraphDiagnostic, type GraphLocale } from './diagnostics';
import { type GraphDocument } from './model';
import { GraphValidationError, type GraphProfile } from './profile';
import { graphCommand, type GraphIntent } from './commands';
import {
  graphCanvasExtent,
  graphFitMaxZoom,
  initialGraphCamera,
  wheelGraphCamera,
  type GraphInitialView,
} from './view-model';

export interface GraphLatest {
  graph: GraphDocument;
  profile: GraphProfile;
  stamp: string;
  readOnly: boolean;
  onEdit: (intents: GraphIntent[], base: string) => void | boolean;
}

/** Validates and submits intents against the latest rendered projection. */
/** An edit refusal in the Surface's words: a blocking diagnostic is formatted for the locale. */
export const graphEditErrorMessage = (e: unknown, profile: GraphProfile, locale: GraphLocale) =>
  e instanceof GraphValidationError
    ? formatGraphDiagnostic(e.diagnostic, e.graph, profile, locale)
    : (e as Error).message;

export function useGraphApply(
  current: GraphLatest & {
    locale: GraphLocale;
    onError?: (message: string) => void;
    setError: (message: string) => void;
  },
) {
  const { graph, profile, stamp, readOnly, onEdit, locale, onError, setError } = current;
  const latest = useRef<GraphLatest>({ graph, profile, stamp, readOnly, onEdit });
  latest.current = { graph, profile, stamp, readOnly, onEdit };
  function apply(intents: GraphIntent[], base = stamp): boolean {
    try {
      const current = latest.current;
      if (current.readOnly) throw new Error('Graph is read only');
      if (base !== current.stamp) throw new Error('Stale Graph projection; reload current values');
      graphCommand(current.profile, intents).apply(current.graph);
      if (current.onEdit(intents, base) === false) return false;
      setError('');
      return true;
    } catch (e) {
      const message = graphEditErrorMessage(e, profile, locale);
      setError(message);
      onError?.(message);
      return false;
    }
  }
  return { latest, apply };
}

export function useClearGesturesWhenReadOnly(readOnly: boolean, clear: () => void) {
  useEffect(() => {
    if (readOnly) clear();
  }, [readOnly]);
}

export function useSelectionFallback(
  graph: GraphDocument,
  selected: string,
  setLocalSelection: (id: string) => void,
  select: (id: string) => void,
) {
  useEffect(() => {
    if (
      selected !== graph.id &&
      !graph.nodes.some((n) => n.id === selected) &&
      !graph.edges.some((e) => e.id === selected) &&
      !graph.sections.some((s) => s.id === selected)
    ) {
      setLocalSelection(graph.id);
      select(graph.id);
    }
  }, [graph.id, graph.nodes, graph.edges, graph.sections, selected, select]);
}

export function useGraphNodeType(profile: GraphProfile) {
  const [nodeType, setNodeType] = useState(Object.keys(profile.nodes)[0] ?? '');
  useEffect(() => {
    if (!Object.hasOwn(profile.nodes, nodeType)) setNodeType(Object.keys(profile.nodes)[0] ?? '');
  }, [profile, nodeType]);
  return [nodeType, setNodeType] as const;
}

/** The type chosen for Add section, kept to a type the current Profile still declares. */
export function useGraphSectionType(profile: GraphProfile) {
  const [sectionType, setSectionType] = useState(Object.keys(profile.sections)[0] ?? '');
  useEffect(() => {
    if (!Object.hasOwn(profile.sections, sectionType))
      setSectionType(Object.keys(profile.sections)[0] ?? '');
  }, [profile, sectionType]);
  return [sectionType, setSectionType] as const;
}

export interface GraphCameraInput {
  graphId: string;
  canvas: RefObject<HTMLDivElement | null>;
  viewport: GraphNodeSize;
  drawingBounds: Bounds[];
  /** The world the plane draws, before zoom (the scene's `worldWidth` and `worldHeight`). */
  world: GraphNodeSize;
  /** The selected node and its neighbours, for `initialView: 'selection'`. */
  selectionBounds: Bounds[];
  initialView: GraphInitialView;
  fitOnFilterChange: boolean;
  /** The smallest zoom an automatic Fit opens with. Fit All ignores it. */
  fitMinZoom?: number;
  filterKey: string;
  visibleCount: number;
  labelsMeasured: boolean;
  nodesMeasured: boolean;
}

interface CameraSetup {
  graphId: string;
  initialized: boolean;
  filter: string;
}

function deferAutomaticFit(setup: CameraSetup, input: GraphCameraInput) {
  const { labelsMeasured, nodesMeasured, initialView, filterKey, fitOnFilterChange } = input;
  return (
    (!labelsMeasured || !nodesMeasured) &&
    ((!setup.initialized && (initialView === 'fit' || initialView === 'selection')) ||
      (setup.initialized && setup.filter !== filterKey && fitOnFilterChange))
  );
}

/**
 * Zoom and pan state with the one-time initial view and optional refit on filter changes.
 * `extent` is the canvas's scrollable area for the camera (#111): the camera, the native scroll
 * position and the drawn origin are kept as one view, so every edge of the drawing stays
 * reachable by scrolling at any zoom.
 */
export function useGraphCamera(input: GraphCameraInput) {
  const { graphId, canvas, viewport, drawingBounds, selectionBounds, initialView } = input;
  const { fitOnFilterChange, fitMinZoom, world } = input;
  const { filterKey, visibleCount, labelsMeasured, nodesMeasured } = input;
  const [zoom, setZoom] = useState(1),
    [pan, setPan] = useState({ x: 0, y: 0 });
  const cameraSetup = useRef<CameraSetup>({ graphId: '', initialized: false, filter: '' });
  const scroll = useGraphScrollState(canvas);
  const extent = graphCanvasExtent({
    camera: { ...pan, zoom },
    drawingBounds,
    world,
    viewport,
    shown: scroll.pending.current ? undefined : scroll.shown.current,
  });
  useGraphScrollOrigin(canvas, scroll, extent.origin);
  /** Shows the camera from the canvas's top left (camera pixel 0), as Fit and wheel zoom do. */
  const show = (view: GraphCamera) => {
    scroll.pending.current = view;
    setZoom(view.zoom);
    setPan({ x: view.x, y: view.y });
  };
  /** The whole drawing, or only the given boxes (such as one Section's frame). */
  function fit(boxes: Bounds[] = drawingBounds, maxZoom?: number, minZoom?: number) {
    show(fitGraphView(boxes, viewport, maxZoom, minZoom));
  }
  useEffect(() => {
    if (!viewport.width || !viewport.height) return;
    const setup = cameraSetup.current;
    if (setup.graphId !== graphId) {
      setup.graphId = graphId;
      setup.initialized = false;
    }
    // A retained Surface already has a viewport when new labels first render.
    // Defer only a pending automatic Fit until their actual glyph bounds arrive.
    if (deferAutomaticFit(setup, input)) return;
    if (!setup.initialized) {
      const fits = initialView === 'fit' || initialView === 'selection';
      if (fits && !visibleCount) return;
      setup.initialized = true;
      // #589: Fit opens on the whole drawing without magnifying it; a selection is only
      // emphasized. Only `selection` opens on the selected node and its neighbours.
      if (initialView === 'selection' && selectionBounds.length) fit(selectionBounds);
      else if (fits) fit(drawingBounds, graphFitMaxZoom, fitMinZoom);
      else show(initialGraphCamera(initialView));
    } else if (setup.filter !== filterKey && fitOnFilterChange)
      fit(drawingBounds, graphFitMaxZoom, fitMinZoom);
    setup.filter = filterKey;
  }, [
    graphId,
    filterKey,
    fitOnFilterChange,
    fitMinZoom,
    initialView,
    viewport.width,
    viewport.height,
    visibleCount,
    labelsMeasured,
    nodesMeasured,
  ]);
  useGraphWheelZoom(canvas, { x: pan.x, y: pan.y, zoom }, extent.origin, scroll.pending, show);
  return { zoom, setZoom, pan, setPan, fit, extent };
}

/** Where the canvas is scrolled to, in camera pixels, and the camera `show` is applying (#111). */
function useGraphScrollState(canvas: RefObject<HTMLDivElement | null>) {
  /** The camera `show` is applying: the next layout scrolls to its camera pixel 0. */
  const pending = useRef<GraphCamera | null>(null);
  /** The origin the DOM is drawn with, and the camera pixel at the canvas's top left. */
  const applied = useRef({ x: 0, y: 0 });
  const shown = useRef({ x: 0, y: 0 });
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const scrolled = () => {
      shown.current = {
        x: element.scrollLeft - applied.current.x,
        y: element.scrollTop - applied.current.y,
      };
    };
    element.addEventListener('scroll', scrolled, { passive: true });
    return () => element.removeEventListener('scroll', scrolled);
  }, [canvas]);
  return { pending, applied, shown };
}

/**
 * Keeps the native scroll position in step with the drawn origin (#111). After `show` the
 * canvas is scrolled to camera pixel 0; otherwise a change of origin (zoom or pan buttons, a
 * drag past the drawing's edge, a filter change) moves the scroll position by the same amount,
 * so what is on screen does not jump.
 */
function useGraphScrollOrigin(
  canvas: RefObject<HTMLDivElement | null>,
  state: ReturnType<typeof useGraphScrollState>,
  origin: { x: number; y: number },
) {
  const { pending, applied, shown } = state;
  useLayoutEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const previous = applied.current;
    // Set from the camera pixel shown before, not from the DOM: a shrinking extent may already
    // have clamped the DOM scroll position before this effect runs.
    if (pending.current) {
      element.scrollLeft = origin.x;
      element.scrollTop = origin.y;
    } else if (previous.x !== origin.x || previous.y !== origin.y) {
      element.scrollLeft = origin.x + shown.current.x;
      element.scrollTop = origin.y + shown.current.y;
    }
    pending.current = null;
    applied.current = { x: origin.x, y: origin.y };
    shown.current = { x: element.scrollLeft - origin.x, y: element.scrollTop - origin.y };
  });
}

/** ctrl/⌘ + wheel (and a trackpad pinch) zooms at the cursor; a plain wheel scrolls (#589). */
function useGraphWheelZoom(
  canvas: RefObject<HTMLDivElement | null>,
  camera: GraphCamera,
  origin: { x: number; y: number },
  pending: RefObject<GraphCamera | null>,
  show: (view: GraphCamera) => void,
) {
  const latest = useRef({ camera, origin, show });
  latest.current = { camera, origin, show };
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const rect = element.getBoundingClientRect();
      const lines = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? rect.height : 1;
      // Camera pixels scrolled past: a step not yet drawn starts from its own camera at 0.
      const { camera, origin, show } = latest.current;
      const shown = pending.current;
      show(
        wheelGraphCamera(
          shown ?? camera,
          { x: e.clientX - rect.left, y: e.clientY - rect.top },
          shown
            ? { x: 0, y: 0 }
            : { x: element.scrollLeft - origin.x, y: element.scrollTop - origin.y },
          e.deltaY * lines,
        ),
      );
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [canvas]);
}
