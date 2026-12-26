/**
 * Bounds of the mean displacement or the mean rotation of the loaded face, for every load case
 * (docs/work-bounds.md). They hold for the body of straight tetrahedra that was meshed, not for
 * the curved STEP, and say nothing about the largest displacement, a stress or a safety factor.
 * No judgement reads them.
 */
import { canonicalJson } from '@editor-platform/artifact-core';
import { stepControlInput, type independentAssessment } from './independent';
import { stepLoadCases, type LoadCase } from './load-cases';
import {
  makeStep,
  seriesShapes,
  stageRequest,
  stepSeriesGrid,
  stepSeriesVariants,
  type SeriesShape,
  type SeriesStages,
  type StepSeriesPost,
} from './step-series';

/** The stage of the series whose mesh sizes are used: 2.0 mm. */
export const workBoundsStage = 1;
/** What the solver has to say of its own answer. Any other claim is not one this code knows. */
export const workBoundsScope = {
  geometry: 'straight-tetrahedra',
  quantities: ['work', 'mean-displacement', 'mean-rotation'],
  bounded: ['discretization', 'solver-residual'],
  measured: ['rounding'],
  excluded: ['shape', 'maximum-displacement', 'maximum-stress', 'safety-factor'],
} as const;

type Range = readonly [number, number];
export interface CaseBounds {
  id: string;
  /** N·mm */
  work: Range;
  /** The component along the load: mm, or rad. None where force and moment act together. */
  mean: { kind: 'displacement' | 'rotation'; bounds: Range } | null;
  /** Relative residual of the iteration, what closing it added to the upper bound, rounding. */
  residual: number;
  closure: number;
  rounding: number;
}
/** One answer of scripts/fem-mesher/work_bounds.py. */
export interface WorkBoundsAnswer {
  hash: string;
  mesh: string;
  original: string;
  cadVolume: number;
  size: number;
  minSize: number;
  solver: string;
  mesher: string;
  workBounds: {
    scope: typeof workBoundsScope;
    volume: number;
    elements: number;
    unknowns: number;
    iterations: number;
    guard: number;
    cases: CaseBounds[];
  };
}

const ordered = (r: Range) =>
  Array.isArray(r) && r.length === 2 && r.every(Number.isFinite) && 0 < r[0] && r[0] <= r[1];

/** Whether an answer is the one asked for: this STEP, this mesh, these loads and this scope. */
export function soundWorkBounds(
  answer: WorkBoundsAnswer,
  hash: string,
  mesh: { size: number; minSize: number },
  loads: readonly LoadCase[] = stepLoadCases,
): boolean {
  const b = answer?.workBounds;
  return (
    !!b &&
    answer.hash === hash &&
    answer.size === mesh.size &&
    answer.minSize === mesh.minSize &&
    [answer.mesh, answer.original, answer.solver, answer.mesher].every(Boolean) &&
    canonicalJson(b.scope) === canonicalJson(workBoundsScope) &&
    [answer.cadVolume, b.volume, b.elements, b.guard].every((v) => Number.isFinite(v) && v > 0) &&
    Array.isArray(b.cases) &&
    b.cases.length === loads.length &&
    b.cases.every((c, i) => {
      const { id, force, moment } = loads[i]!;
      const [f, m] = [Math.hypot(...force), Math.hypot(...moment)];
      return (
        c.id === id &&
        ordered(c.work) &&
        [c.residual, c.closure, c.rounding].every((v) => Number.isFinite(v) && v >= 0) &&
        // The guard covers the rounding that was measured ten times over.
        c.rounding < b.guard / 10 &&
        (f && m
          ? c.mean === null
          : c.mean?.kind === (f ? 'displacement' : 'rotation') &&
            ordered(c.mean.bounds) &&
            c.mean.bounds.every((v, k) => Math.abs((v * (f || m)) / c.work[k]! - 1) < 1e-12))
      );
    })
  );
}

/** Bounds of each shape on one mesh of its own. Those that `stages` holds are not solved again. */
export async function solveWorkBounds(
  post: StepSeriesPost,
  editor: ReturnType<typeof independentAssessment>,
  signal: AbortSignal,
  progress: (text: string) => void,
  stages?: Pick<SeriesStages, 'step' | 'keepStep' | 'bounds' | 'keepBounds'>,
) {
  const input = stepControlInput(editor);
  const mesh = stepSeriesGrid[workBoundsStage]!;
  const solved: { shape: SeriesShape; answer: WorkBoundsAnswer }[] = [];
  for (const [i, shape] of seriesShapes.entries()) {
    const label = shapeLabel(shape);
    const made = await makeStep(post, input, shape, signal, progress, stages);
    let answer = stages?.bounds(shape);
    if (!answer || !soundWorkBounds(answer, made.hash, mesh)) {
      signal.throwIfAborted();
      progress(`${label} · 上下限 ${mesh.size} mm · ${i + 1} / ${seriesShapes.length}`);
      const { hash, bytes } = made;
      const request = { bytes, hash, ...stageRequest(input, workBoundsStage), workBounds: true };
      answer = (await post('audit', request, signal)) as WorkBoundsAnswer;
      signal.throwIfAborted();
      if (!soundWorkBounds(answer, hash, mesh)) throw Error('上下限の応答を確認できません');
      await stages?.keepBounds(shape, answer);
    }
    solved.push({ shape, answer });
  }
  return workBoundsReport(solved);
}
const shapeLabel = (shape: SeriesShape) =>
  shape === 'reference' ? '基準形状' : stepSeriesVariants[shape].label;

/** The one form the screen and the saved file read. */
export function workBoundsReport(solved: { shape: SeriesShape; answer: WorkBoundsAnswer }[]) {
  return {
    schema: 'step-work-bounds@1' as const,
    scope: workBoundsScope,
    usedInJudgement: false as const,
    units: { work: 'N·mm', 'mean-displacement': 'mm', 'mean-rotation': 'rad' },
    loads: stepLoadCases,
    shapes: solved.map(({ shape, answer: { workBounds, ...from } }) => {
      const { scope: _scope, ...bounds } = workBounds;
      return { shape, label: shapeLabel(shape), ...from, ...bounds };
    }),
  };
}
export type WorkBoundsReport = ReturnType<typeof workBoundsReport>;

/** Six digits, the lower bound cut down and the upper one up: a shown range never shrinks. */
export function outward([low, high]: Range, digits = 6) {
  const exponent = Math.floor(Math.log10(high)) - digits + 1;
  // Below one the step is a whole power of ten the other way, which is exact.
  const scale = (v: number) => (exponent < 0 ? v * 10 ** -exponent : v / 10 ** exponent);
  const text = (n: number) => Number(`${n}e${exponent}`).toPrecision(digits);
  return [text(Math.floor(scale(low))), text(Math.ceil(scale(high)))] as const;
}
/** The width as a part of the lower bound, in percent, rounded up. */
export const widthPercent = ([low, high]: Range) =>
  (Math.ceil((high / low - 1) * 1e5) / 1e3).toFixed(3);
