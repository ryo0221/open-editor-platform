/**
 * Two generations of a design record in 3D, side by side (docs/autonomous-design/
 * comparison-history-design.md, 2世代の3D比較): what the Host is asked for, which answers are
 * still wanted, and the one camera both panes show. Pure: the panes themselves are in
 * `design-compare-3d.tsx`.
 */
import type { CadMesh } from '@editor-platform/cad-kernel-occt';
import type { CadViewportView } from '@editor-platform/cad/viewport';
import { autoDeformationScale, scalarRange, type ResultSource } from './results';

type Vec3 = [number, number, number];

export interface GenerationShapeRef {
  recordId: string;
  generationId: string;
}
export interface GenerationFieldsRef extends GenerationShapeRef {
  /** Fields belong to one evaluation: a re-evaluation has another id, and other fields. */
  evaluationId: string;
}
/** Why there is nothing to show, in a word the view turns into a sentence. */
export interface GenerationMissing {
  missing: string;
}
/**
 * Where the 3D material comes from. The record holds neither shapes nor fields, so the Host
 * gives them: a shape made again from the base version and the generation's values (and checked
 * against the generation's content hash), fields kept from the solve of that evaluation (and
 * checked against its input hash).
 */
export interface GenerationViewSource {
  shape(ref: GenerationShapeRef): Promise<CadMesh | GenerationMissing>;
  fields(ref: GenerationFieldsRef): Promise<ResultSource | GenerationMissing>;
  /**
   * #374: the generation's parent with one dimension alone set as the generation has it, made
   * from the same CAD definition. Compared with the parent's shape it shows the faces that
   * dimension moves. A display aid: it is no generation of the record and is never adopted.
   */
  variant?(ref: GenerationShapeRef & { parameterId: string }): Promise<CadMesh | GenerationMissing>;
  /** The material is made by hand, not solved: said on every pane. */
  synthetic?: boolean;
}

/** One side's request, as it was when it was sent. */
export interface PaneRequest {
  /**
   * The source the answer is asked of, by identity. Another source is another store of shapes
   * and fields: its answers never complete or replace this one's, whatever the ids say.
   */
  source: object;
  recordId: string;
  /** The record's version: an answer for an older version of the record is dropped. */
  recordVersion: string;
  generationId: string;
  evaluationId: string | undefined;
}
/** An answer is shown only when the pane still asks for exactly what it answers. */
export const sameRequest = (a: PaneRequest | undefined, b: PaneRequest | undefined) =>
  !!a &&
  !!b &&
  a.source === b.source &&
  a.recordId === b.recordId &&
  a.recordVersion === b.recordVersion &&
  a.generationId === b.generationId &&
  a.evaluationId === b.evaluationId;

/** What a pane holds: the answers to one request. */
export interface PaneAnswers<S, F> {
  request: PaneRequest;
  shape?: S;
  fields?: F;
}
/**
 * An answer arriving for `asked`, against what the pane wants now and what it holds. A late
 * answer for an earlier choice changes nothing; the first answer for a new choice replaces what
 * was held for the old one, so the two never mix.
 */
export function keepAnswer<S, F>(
  wanted: PaneRequest,
  held: PaneAnswers<S, F> | undefined,
  asked: PaneRequest,
  part: { shape?: S; fields?: F },
): PaneAnswers<S, F> | undefined {
  if (!sameRequest(wanted, asked)) return held;
  return { ...(held && sameRequest(held.request, asked) ? held : {}), ...part, request: asked };
}

/**
 * The camera both panes show, in model coordinates, with the scale as px per mm: the same length
 * takes the same number of pixels in both panes whatever their sizes.
 */
export interface SharedView {
  position: Vec3;
  target: Vec3;
  up: Vec3;
  pxPerMm: number;
}
const add = (a: Vec3, b: Vec3, sign: 1 | -1): Vec3 => [
  a[0] + sign * b[0],
  a[1] + sign * b[1],
  a[2] + sign * b[2],
];
/** The view of one pane as the shared view. `offset`: where the pane's mesh origin is in model mm. */
export function toSharedView(
  view: CadViewportView,
  heightPx: number,
  offset: Vec3 = [0, 0, 0],
): SharedView | undefined {
  if (!(heightPx > 0)) return undefined;
  const { position, target, up } = view.camera;
  const distance = Math.hypot(
    position[0] - target[0],
    position[1] - target[1],
    position[2] - target[2],
  );
  // A perspective view has no one scale: taken at the target's depth, where the eye is looking.
  const spanMm =
    view.projection.type === 'orthographic'
      ? view.projection.spanMm
      : 2 * distance * Math.tan(view.projection.fovRad / 2);
  if (!(spanMm > 0)) return undefined;
  return {
    position: add(position as Vec3, offset, 1),
    target: add(target as Vec3, offset, 1),
    up: [...up] as Vec3,
    pxPerMm: heightPx / spanMm,
  };
}
/** The shared view as one pane shows it: parallel projection, its span from the pane's height. */
export function fromSharedView(
  shared: SharedView,
  heightPx: number,
  offset: Vec3 = [0, 0, 0],
): CadViewportView | undefined {
  if (!(heightPx > 0) || !(shared.pxPerMm > 0)) return undefined;
  return {
    camera: {
      position: add(shared.position, offset, -1),
      target: add(shared.target, offset, -1),
      up: [...shared.up] as Vec3,
    },
    projection: { type: 'orthographic', spanMm: heightPx / shared.pxPerMm },
  };
}
const close = (a: number, b: number) =>
  Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));
export const sameSharedView = (a: SharedView | undefined, b: SharedView | undefined) =>
  !!a &&
  !!b &&
  close(a.pxPerMm, b.pxPerMm) &&
  ([0, 1, 2] as const).every(
    (k) =>
      close(a.position[k], b.position[k]) &&
      close(a.target[k], b.target[k]) &&
      close(a.up[k], b.up[k]),
  );

/** The bounds of a display mesh in model mm. */
export function meshBounds(
  mesh: Pick<CadMesh, 'origin' | 'positions'>,
): { lo: Vec3; hi: Vec3 } | undefined {
  const lo: Vec3 = [Infinity, Infinity, Infinity];
  const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 2 < mesh.positions.length; i += 3)
    for (const k of [0, 1, 2] as const) {
      const v = mesh.positions[i + k] + mesh.origin[k];
      if (v < lo[k]) lo[k] = v;
      if (v > hi[k]) hi[k] = v;
    }
  return lo[0] <= hi[0] ? { lo, hi } : undefined;
}
/**
 * The first view of a comparison: both shapes inside the smaller pane, seen from the usual
 * corner. It is taken once; choosing other generations keeps the view the user has.
 *
 * The shapes are what is looked at (#432), so the box around them is fitted as it is seen from
 * that corner, to the pane's width and height with a margin for a deformed shape. A view that
 * will be turned to another direction by its caller asks for `around: 'sphere'`: the sphere
 * about the box fits the pane's shorter side from wherever it is seen.
 */
export function fitSharedView(
  bounds: readonly ({ lo: Vec3; hi: Vec3 } | undefined)[],
  panes: readonly { widthPx: number; heightPx: number }[],
  around: 'box' | 'sphere' = 'box',
): SharedView | undefined {
  const known = bounds.filter((b) => !!b);
  const sizes = panes.filter((p) => p.widthPx > 0 && p.heightPx > 0);
  if (!known.length || !sizes.length) return undefined;
  const lo = [0, 1, 2].map((k) => Math.min(...known.map((b) => b.lo[k]))) as Vec3;
  const hi = [0, 1, 2].map((k) => Math.max(...known.map((b) => b.hi[k]))) as Vec3;
  const target = [0, 1, 2].map((k) => (lo[k] + hi[k]) / 2) as Vec3;
  const radius = Math.max(Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2, 1e-6);
  const direction: Vec3 = [1, -1, 0.8];
  const length = Math.hypot(...direction);
  const distance = radius * 4;
  const up: Vec3 = [0, 0, 1];
  let pxPerMm: number;
  if (around === 'sphere') {
    const side = Math.min(...sizes.map((p) => Math.min(p.widthPx, p.heightPx)));
    pxPerMm = side / (radius * 2.2);
  } else {
    // The box as the camera sees it: its half extents across and up the screen.
    const forward = direction.map((d) => -d / length) as Vec3;
    const right = unit(cross(forward, up));
    const top = cross(right, forward);
    const half = [0, 1, 2].map((k) => (hi[k] - lo[k]) / 2);
    const extent = (axis: Vec3) =>
      Math.max(
        half[0] * Math.abs(axis[0]) + half[1] * Math.abs(axis[1]) + half[2] * Math.abs(axis[2]),
        1e-6,
      );
    const [across, upward] = [extent(right), extent(top)];
    pxPerMm =
      Math.min(...sizes.map((p) => Math.min(p.widthPx / (across * 2), p.heightPx / (upward * 2)))) /
      fitMargin;
  }
  return {
    position: add(target, direction.map((d) => (d / length) * distance) as Vec3, 1),
    target,
    up,
    pxPerMm,
  };
}
/** The room left around the fitted shapes: a deformed shape and its marks stay inside. */
export const fitMargin = 1.2;

/** One colour range for both panes: a colour means the same value on the left and the right. */
export function sharedRange(
  sources: readonly (ResultSource | undefined)[],
  scalarId: string,
): [number, number] | undefined {
  let lo = Infinity;
  let hi = -Infinity;
  for (const source of sources) {
    const scalar = source?.scalars.find((s) => s.id === scalarId);
    if (!source || !scalar) continue;
    const [a, b] = scalar.range ?? scalarRange(source, scalar.values);
    lo = Math.min(lo, a);
    hi = Math.max(hi, b);
  }
  return lo <= hi ? [lo, hi] : undefined;
}
/**
 * One deformation scale for both panes, so a larger shown movement is a larger movement: the
 * automatic scale of the side that moves most.
 */
export function sharedDeformationScale(sources: readonly (ResultSource | undefined)[]): number {
  const scales = sources.flatMap((s) => {
    const scale = s ? autoDeformationScale(s) : 0;
    return scale > 0 ? [scale] : [];
  });
  return scales.length ? Math.min(...scales) : 0;
}
/** The scalars both sides have, in the first side's order: only those can share a legend. */
export function sharedScalars(sources: readonly (ResultSource | undefined)[]) {
  const [first, ...rest] = sources.filter((s) => !!s);
  if (!first) return [];
  return first.scalars
    .filter((s) => rest.every((r) => r.scalars.some((x) => x.id === s.id && x.unit === s.unit)))
    .map(({ id, label, unit }) => ({
      id,
      label,
      unit,
      canDeform:
        id === 'displacement' &&
        unit === 'mm' &&
        [first, ...rest].every((r) => {
          const u = r.scalars.find((x) => x.id === id)?.displacement ?? r.displacement;
          return !!u && u.length > 0 && u.length === r.nodes.length && u.every(Number.isFinite);
        }),
    }));
}

export interface CompareMode {
  id: string;
  label: string;
  /** The field the panes are coloured by; none for the shape. */
  scalar?: { id: string; label: string; unit: string };
  /** The shape is moved by the displacement (a length field); a stress is drawn where it is. */
  deforms: boolean;
}
/** Units alone do not imply displacement. A gap or wall thickness is a length too. */
export function compareModes(
  scalars: readonly { id: string; label: string; unit: string; canDeform?: boolean }[],
): CompareMode[] {
  return [
    { id: 'shape', label: '形状', deforms: false },
    ...scalars.map((scalar) => {
      const deforms =
        scalar.id === 'displacement' && scalar.unit === 'mm' && scalar.canDeform === true;
      const label = deforms
        ? '変形'
        : scalar.unit === 'MPa'
          ? `応力（${scalar.label}）`
          : scalar.label;
      return { id: scalar.id, label, scalar, deforms };
    }),
  ];
}

/** What one pane draws, and what it says when it draws less than was asked for. */
export interface PaneDisplay {
  kind: 'fields' | 'shape' | 'none';
  /** A code for the missing shape, or for the missing result; said in words by the view. */
  missingShape?: string;
  missingFields?: string;
}
/**
 * One pane under the shared mode. In shape mode both sides are their CAD shapes. A side whose
 * result is missing shows its shape alone and always says why, in every mode: without the reason
 * an evaluated generation with only a shape would look as if there were nothing more to see.
 */
export function paneDisplay(
  mode: Pick<CompareMode, 'scalar'>,
  shape: unknown | GenerationMissing | undefined,
  fields: unknown | GenerationMissing | undefined,
  coloured: boolean,
): PaneDisplay {
  const missing = (x: unknown) =>
    !!x && typeof x === 'object' && 'missing' in x
      ? String((x as GenerationMissing).missing)
      : undefined;
  const missingShape = missing(shape);
  const missingFields = missing(fields);
  const hasShape = shape !== undefined && missingShape === undefined;
  const hasFields = fields !== undefined && missingFields === undefined;
  const kind = mode.scalar && hasFields && coloured ? 'fields' : hasShape ? 'shape' : 'none';
  return {
    kind,
    ...(missingShape ? { missingShape } : {}),
    // A missing shape already explains the pane; "not evaluated" is said by the verdict beside it.
    ...(missingFields && !missingShape ? { missingFields } : {}),
  };
}

const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (v: Vec3) => v.map((x) => x / Math.hypot(...v)) as Vec3;
function fitProjector(view: SharedView) {
  const z = unit(view.position.map((v, i) => v - view.target[i]) as Vec3);
  const x = unit(cross(view.up, z)),
    y = cross(z, x);
  return (p: readonly number[]) =>
    [x, y].map(
      (axis) => axis.reduce((s, a, i) => s + a * (p[i] - view.target[i]), 0) * view.pxPerMm,
    );
}
export const sharedViews: Record<string, Vec3> = {
  等角: [0.6, -1, 0.64],
  正面: [0, -1, 0],
  背面: [0, 1, 0],
  上面: [0, 0, 1],
  側面: [1, 0, 0],
};
export function fitSharedSources(
  sources: ResultSource[],
  width: number,
  height: number,
  key: string,
) {
  const v = fitSharedView(
    sources.map((s) => meshBounds({ positions: Float32Array.from(s.nodes), origin: [0, 0, 0] })),
    [{ widthPx: width, heightPx: height }],
    'sphere',
  );
  if (!v) return;
  const dir = unit(sharedViews[key]);
  const distance = Math.hypot(...v.position.map((p, i) => p - v.target[i]));
  v.position = v.target.map((p, i) => p + dir[i] * distance) as Vec3;
  v.up = key === '上面' ? [0, 1, 0] : [0, 0, 1];
  const [x, y] = projectedHalfSize(v, sources);
  if (x + y > 0) v.pxPerMm = 0.42 * Math.min(width / x, height / y);
  return v;
}

// A tall viewport can be width-limited while the same view in landscape is
// height-limited. Keep the user's magnification relative to the projected fit.
export function resizeSharedView(
  view: SharedView,
  sources: ResultSource[],
  before: [number, number],
  after: [number, number],
) {
  const [x, y] = projectedHalfSize(view, sources);
  if (!(x + y > 0)) return view;
  const span = ([w, h]: [number, number]) => Math.min(w / x, h / y);
  return { ...view, pxPerMm: (view.pxPerMm * span(after)) / span(before) };
}

function projectedHalfSize(v: SharedView, sources: ResultSource[]) {
  const project = fitProjector({ ...v, pxPerMm: 1 });
  let x = 0,
    y = 0;
  for (const s of sources)
    for (let i = 0; i < s.nodes.length; i += 3) {
      const [a, b] = project([s.nodes[i], s.nodes[i + 1], s.nodes[i + 2]]);
      x = Math.max(x, Math.abs(a));
      y = Math.max(y, Math.abs(b));
    }
  return [x, y];
}

/** The P2 run samples vertices and edge midpoints. The exported skin contains
 * every exterior P2 point. Never infer depth from the colour at the cursor. */
export function sampleLocation(source: ResultSource, point: readonly number[]) {
  if (
    source.sampling?.location !== 'element-side-p2' ||
    point.length !== 3 ||
    !point.every(Number.isFinite)
  )
    return '位置未確認';
  const nodes = source.nodes;
  for (let i = 0; i < nodes.length; i += 3) {
    if (point.every((v, k) => Math.abs(nodes[i + k] - v) <= 1e-7)) return '表面';
  }
  return '内部';
}
