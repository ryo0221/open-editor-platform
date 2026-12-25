/**
 * R3e-4b: the analysed body in the CAD viewport (docs/cad/r3-analysis.md, Surface), with the
 * load and constraint faces drawn in their colours. While a load or constraint is being given its
 * faces, a click on a face reports that face's index on the body's topology table.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CadMesh } from '@editor-platform/cad-kernel-occt';
import { CadViewport } from '@editor-platform/cad/viewport';
import '@editor-platform/cad/style.css';
import { fromSharedView, sameSharedView, toSharedView, type SharedView } from './design-view';

export interface SimulationViewMark {
  /** Face index on the body's topology table (an edge index with `edge`). */
  face: number;
  color: string;
  /** CR5d (86A8): an edge of the table, drawn over everything as a line (a rim's outline). */
  edge?: boolean;
}

/** R3j-6a: another body of the analysed version, shown next to the source body. */
export interface SimulationViewBody {
  mesh: CadMesh;
  marks: SimulationViewMark[];
  /** Not analysed: drawn faint, and its faces are not picked. */
  faded: boolean;
  opacity?: number;
  /** CR0c: its colour in the CAD version (`#rrggbb`); the neutral grey without one. */
  color?: string;
  /** VS4c: one colour per vertex (a wind tunnel's streamlines or section) instead of `color`. */
  colors?: Float32Array;
}

/** The look of a body without a colour of its own, and of the analysed body under a result. */
export const simulationBodyColor = '#9aa4b1';

export function SimulationViewport({
  mesh,
  marks,
  others,
  picking,
  onPickFace,
  note,
  colors,
  color,
  fitKey,
  onPoint,
  opacity = 1,
  outline = true,
  shared,
  onShared,
  annotation,
  label,
}: {
  /** The analysed body's display mesh, or undefined while it is evaluated or when it failed. */
  mesh: CadMesh | undefined;
  marks: SimulationViewMark[];
  /** R3j-6a: the version's other bodies (none while a result is shown). */
  others?: readonly SimulationViewBody[];
  /** Faces can be picked (a load or constraint is being given its faces). */
  picking: boolean;
  /** A picked face: its index on the topology table of the body `bodyId`. */
  onPickFace(face: number, bodyId: string): void;
  /** Why no shape is shown (not kept, evaluation failed); "evaluating" when absent without a mesh. */
  note?: string;
  /** R3e-4c: one colour per node of `mesh` (a result's colour map) instead of the body colour. */
  colors?: Float32Array;
  /** CR0c: the analysed body's colour in the CAD version (its paint) when no result is shown. */
  color?: string;
  /** The camera fits again when this changes (another shape is shown); by default, the mesh. */
  fitKey?: string;
  /** R3e-4d: with it, a click on the shown shape gives the point under it (mm), e.g. to read a value. */
  onPoint?(point: [number, number, number], triangle?: number, bodyId?: string): void;
  /** The shown body's edge lines; a shower's water is drawn without them, so its colours show. */
  outline?: boolean;
  opacity?: number;
  /**
   * The camera of a comparison, shared with another viewport: shown in parallel projection at
   * its px per mm whatever this viewport's size, in place of the automatic fit.
   */
  shared?: SharedView;
  /** With `shared`: the camera after the user moved it here, for the other viewport. */
  onShared?(view: SharedView): void;
  annotation?: {
    direction?: readonly number[];
    point: readonly number[];
    ref: { readonly current: HTMLDivElement | null };
  };
  /** Names the view for assistive technology when a page shows more than one. */
  label?: string;
}) {
  const [expanded, expand] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<CadViewport | null>(null);
  const [lost, setLost] = useState(false);
  // The viewport drops its objects when the WebGL context is lost: show them again on restore.
  const [restored, setRestored] = useState(0);
  const fitted = useRef<unknown>(undefined);
  const pick = useRef(onPickFace);
  pick.current = onPickFace;
  const point = useRef(onPoint);
  point.current = onPoint;
  const shown = useRef({ mesh, others });
  shown.current = { mesh, others };
  // OrbitControls uses canvas.getRootNode() for both adding and removing
  // document key listeners. Dispose before React detaches the canvas.
  useLayoutEffect(() => {
    if (!host.current) return;
    try {
      view.current = new CadViewport(host.current, {
        onPick: () => {},
        onContextLost: () => setLost(true),
        onMeasure: (m) =>
          point.current?.(m.point as [number, number, number], m.triangle, m.bodyId),
        onContextRestored: () => {
          setLost(false);
          setRestored((n) => n + 1);
        },
        onPickTopology: (p) => {
          const { mesh: m, others: o } = shown.current;
          if (p?.kind !== 'face' || !m) return;
          // Pick ids are the shown mesh's: its faces start after `faceBase`. A faint body's are not
          // picked.
          const hit =
            p.bodyId === m.bodyId
              ? m
              : o?.find((b) => !b.faded && b.mesh.bodyId === p.bodyId)?.mesh;
          if (hit) pick.current(p.id - 1 - hit.faceBase, hit.bodyId);
        },
      });
    } catch {
      setLost(true);
    }
    return () => {
      view.current?.dispose();
      view.current = null;
    };
  }, []);
  const sharing = useRef({ shared, onShared });
  sharing.current = { shared, onShared };
  const marker = useRef(annotation);
  marker.current = annotation;
  // What this viewport really shows, read back from its camera: checked against the other pane.
  const stamp = () => {
    const el = host.current;
    const now = view.current && el && toSharedView(view.current.currentView(), el.clientHeight);
    if (el?.parentElement && now) {
      el.parentElement.dataset.viewUp = now.up.join(' ');
      const tag = marker.current?.ref.current;
      if (tag && marker.current && view.current) {
        const { left, top, occluded } = view.current.projectAnnotation(marker.current.point);
        const direction = marker.current.direction;
        if (direction) {
          const end = view.current.projectAnnotation(
            marker.current.point.map((x, i) => x + direction[i]!),
          );
          const dx = (end.left - left) * el.clientWidth,
            dy = (end.top - top) * el.clientHeight;
          tag.style.setProperty('--direction', Math.atan2(dy, dx) + 'rad');
          tag.dataset.axial = String(Math.hypot(dx, dy) < 1e-5);
        }
        tag.style.left = 100 * left + '%';
        tag.style.top = 100 * top + '%';
        tag.dataset.occluded = String(occluded);
        tag.dataset.right = String(left > 0.5);
        tag.dataset.bottom = String(top > 0.5);
      }
      el.parentElement.dataset.pxPerMm = now.pxPerMm.toFixed(6);
      el.parentElement.dataset.viewTarget = now.target.map((x) => x.toFixed(3)).join(' ');
      el.parentElement.dataset.viewPosition = now.position.map((x) => x.toFixed(3)).join(' ');
    }
  };
  // The shared camera is applied when it changes and when this viewport changes size: the span
  // follows the height, so the scale in px per mm stays the other viewport's.
  const applyShared = () => {
    const v = view.current;
    const el = host.current;
    const wanted = sharing.current.shared;
    if (!v || !el || !wanted) return;
    if (!sameSharedView(toSharedView(v.currentView(), el.clientHeight), wanted)) {
      const next = fromSharedView(wanted, el.clientHeight);
      if (next) v.setView(next);
    }
    stamp();
  };
  useEffect(applyShared, [shared, restored, annotation?.point, annotation?.direction]);
  const isShared = !!shared;
  useEffect(() => {
    const el = host.current;
    if (!el || !isShared) return;
    const resized = new ResizeObserver(applyShared);
    resized.observe(el);
    // The user's own moves (drag, wheel, keys) are read after the controls applied them.
    let frame = 0;
    let trailing: ReturnType<typeof setTimeout> | undefined;
    const report = () => {
      const v = view.current;
      const moved = v && toSharedView(v.currentView(), el.clientHeight);
      if (moved && !sameSharedView(moved, sharing.current.shared))
        sharing.current.onShared?.(moved);
      stamp();
    };
    const moved = (e: Event) => {
      if (e instanceof PointerEvent && e.type === 'pointermove' && !e.buttons) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(report);
      clearTimeout(trailing);
      trailing = setTimeout(report, 150);
    };
    const events = ['pointermove', 'pointerup', 'wheel', 'keyup'] as const;
    for (const type of events) el.addEventListener(type, moved, { passive: true });
    return () => {
      resized.disconnect();
      cancelAnimationFrame(frame);
      clearTimeout(trailing);
      for (const type of events) el.removeEventListener(type, moved);
    };
    // Attached once per mode: the handlers read the current camera through `sharing`.
  }, [isShared]);
  useEffect(() => view.current?.setTopologyTool(picking ? 'face' : undefined), [picking]);
  const measuring = !!onPoint;
  useEffect(() => view.current?.setMeasureTool(measuring), [measuring]);
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    const shownBody = (
      m: CadMesh,
      ms: SimulationViewMark[],
      opacity: number,
      look: string = simulationBodyColor,
    ) => ({
      mesh: m,
      color: look,
      opacity,
      selected: false,
      marks: ms.map((k) => ({
        pick: k.edge
          ? { bodyId: m.bodyId, kind: 'edge' as const, id: m.edgeBase + k.face + 1 }
          : { bodyId: m.bodyId, kind: 'face' as const, id: m.faceBase + k.face + 1 },
        color: k.color,
      })),
    });
    v.show(
      mesh
        ? [
            {
              ...shownBody(mesh, marks, opacity, color),
              ...(colors ? { colors } : {}),
              ...(outline ? {} : { outline: false }),
            },
            // A faint body lets the face picks through to the analysed bodies behind it.
            ...(others ?? []).map((b) => ({
              ...shownBody(b.mesh, b.marks, b.opacity ?? (b.faded ? 0.25 : 1), b.color),
              ...(b.faded ? { topologyTransparent: true } : {}),
              ...(b.colors ? { colors: b.colors } : {}),
            })),
          ]
        : [],
      true,
    );
    // The camera fits a newly shown shape once; later marks keep the user's view.
    const key = fitKey ?? mesh;
    if (sharing.current.shared) applyShared();
    else if (mesh && fitted.current !== key) {
      fitted.current = key;
      v.fit({ reset: true });
    }
  }, [mesh, marks, others, colors, color, fitKey, restored, outline, opacity]);
  useEffect(() => {
    if (!expanded) return;
    const button = toggle.current;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        expand(false);
      }
    };
    document.addEventListener('keydown', onKey);
    const previous = view.current?.currentView();
    // Fit after CadViewport has received the new aspect ratio, including portrait screens.
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => view.current?.fit());
    });
    observer.observe(host.current!);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      if (previous) view.current?.setView(previous);
      document.removeEventListener('keydown', onKey);
      button?.focus({ preventScroll: true });
    };
  }, [expanded]);
  return (
    <div
      data-expanded={expanded || undefined}
      className="cad-viewport simulation-viewport"
      {...(label ? { role: 'group', 'aria-label': label } : {})}
    >
      <div ref={host} className="cad-canvas-host" />
      {!shared && mesh && (
        <button
          type="button"
          className="simulation-expand"
          ref={toggle}
          aria-pressed={expanded}
          onClick={() => expand(!expanded)}
        >
          {expanded ? '元の表示' : '全画面'}
        </button>
      )}
      {lost && <p className="cad-viewport-note">The 3D view is not available (WebGL).</p>}
      {!mesh && !lost && (
        <p className="cad-viewport-note">{note ?? 'Evaluating the analysed part…'}</p>
      )}
    </div>
  );
}
