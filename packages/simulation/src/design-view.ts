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
 */
export function fitSharedView(
  bounds: readonly ({ lo: Vec3; hi: Vec3 } | undefined)[],
  panes: readonly { widthPx: number; heightPx: number }[],
): SharedView | undefined {
  const known = bounds.filter((b) => !!b);
  const sizes = panes.filter((p) => p.widthPx > 0 && p.heightPx > 0);
  if (!known.length || !sizes.length) return undefined;
  const lo = [0, 1, 2].map((k) => Math.min(...known.map((b) => b.lo[k]))) as Vec3;
  const hi = [0, 1, 2].map((k) => Math.max(...known.map((b) => b.hi[k]))) as Vec3;
  const target = [0, 1, 2].map((k) => (lo[k] + hi[k]) / 2) as Vec3;
  const radius = Math.max(Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2, 1e-6);
  // The sphere around both shapes fits the shorter side of the smallest pane, with a margin.
  const side = Math.min(...sizes.map((p) => Math.min(p.widthPx, p.heightPx)));
  const direction: Vec3 = [1, -1, 0.8];
  const length = Math.hypot(...direction);
  const distance = radius * 4;
  return {
    position: add(target, direction.map((d) => (d / length) * distance) as Vec3, 1),
    target,
    up: [0, 0, 1],
    pxPerMm: side / (radius * 2.2),
  };
}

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
    .map(({ id, label, unit }) => ({ id, label, unit }));
}

export interface CompareMode {
  id: string;
  label: string;
  /** The field the panes are coloured by; none for the shape. */
  scalar?: { id: string; label: string; unit: string };
  /** The shape is moved by the displacement (a length field); a stress is drawn where it is. */
  deforms: boolean;
}
/**
 * What both panes can show: always the shape, then one mode per field both sides have. A field
 * in mm is the deformation; any other is coloured on the shape as it stands. Fields that would
 * get the same name (a real run has several stresses) are told apart by their own names.
 */
export function compareModes(
  scalars: readonly { id: string; label: string; unit: string }[],
): CompareMode[] {
  const kind = (scalar: { label: string; unit: string }) =>
    scalar.unit === 'mm' ? '変形' : scalar.unit === 'MPa' ? '応力' : scalar.label;
  const count = new Map<string, number>();
  for (const s of scalars) count.set(kind(s), (count.get(kind(s)) ?? 0) + 1);
  return [
    { id: 'shape', label: '形状', deforms: false },
    ...scalars.map((scalar) => {
      const name = kind(scalar);
      const label =
        count.get(name)! > 1 && name !== scalar.label ? `${name}（${scalar.label}）` : name;
      return { id: scalar.id, label, scalar, deforms: scalar.unit === 'mm' };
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
