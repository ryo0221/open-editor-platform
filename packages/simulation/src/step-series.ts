/**
 * A STEP shape solved on several meshes of its own, compared with the reference STEP and with
 * the node-moved sensitivity run (docs/cad-step-series.md). It only arranges the answers of
 * the STEP solver into a `StudyRun`; convergence, singularity, holds and safety factors are
 * decided by `evaluate` and `assess`, as for every other study.
 */
import {
  simulationInputHash,
  studyStatus,
  type RunCheck,
  type SimulationDocument,
  type SimulationStaticStudy,
} from '@editor-platform/simulation-core';
import { evaluate, type Allowables } from './independent';
import { errorMeasures, measureOf, type StepBoundary } from './step-errors';
import type { RunLevel, StudyRun } from './run';

/** One answer of scripts/fem-mesher/study-step.py. */
export interface StepRow {
  trials?: (StepRow & { shear: boolean; balanced?: boolean; error?: string })[];
  hash: string;
  mesh: string;
  original: string;
  limit: number;
  deviation: number;
  displacementOrder: number;
  nodes: number;
  quality: { bad: number; elements: number; jac: number; radius: number; angle: number };
  volume: number;
  baseVolume: number;
  cadVolume: number;
  residual: number;
  applied: number[];
  reaction: number[];
  mapping: { owner: string; faces: number[]; area: number }[];
  trace: number[];
  principalPoint: number[];
  displacementPoint: number[];
  vm: number;
  disp: number;
  solver: string;
  mesher: string;
}

/** The checks every STEP level passes, for the study and for the series alike. */
export function stepChecks(
  r: Pick<
    StepRow,
    'mapping' | 'applied' | 'reaction' | 'quality' | 'baseVolume' | 'cadVolume' | 'residual'
  >,
  hash: string,
  targets: number,
  tolerance: number,
): RunCheck[] {
  const imbalance = Math.hypot(...r.reaction.map((x, i) => x + r.applied[i]!));
  const q = r.quality;
  return [
    { name: 'mapping', pass: r.mapping.length === targets, detail: hash },
    {
      name: 'load',
      pass: r.applied.length === 3,
      detail: JSON.stringify({ resultant: r.applied, reaction: r.reaction }),
    },
    {
      name: 'quality',
      pass:
        q.bad === 0 &&
        q.jac >= 0.1 &&
        q.radius >= 0.05 &&
        q.angle >= 2 &&
        Math.abs(r.baseVolume / r.cadVolume - 1) < 0.001,
      detail: JSON.stringify(q),
    },
    { name: 'solver', pass: r.residual <= tolerance, detail: String(r.residual) },
    {
      name: 'equilibrium',
      pass: imbalance < 1e-6 * Math.max(1, Math.hypot(...r.applied)),
      detail: String(imbalance),
    },
  ];
}

/** Sizes in mm. The ratio of 1.25 keeps a step from passing only because the mesh barely changed. */
export const stepSeriesSizes = Object.freeze([2.5, 2, 1.6, 1.28]);
const minimumRatio = 0.6;
export const stepSeriesGrid = stepSeriesSizes.map((size) => ({
  size,
  minSize: Number((size * minimumRatio).toPrecision(12)),
}));
export const stepSeriesVariants = {
  shrink30: { label: '横収縮 0.3 mm', limitMm: 0.3, balanced: false },
  balanced: { label: '体積補償 0.3 mm', limitMm: 0.3, balanced: true },
} as const;
export type StepVariant = keyof typeof stepSeriesVariants;

export interface StepSeries {
  hash: string;
  rows: StepRow[];
}
export interface StepSeriesData {
  reference: StepSeries;
  variants: { variant: StepVariant; boundary: StepBoundary; series: StepSeries }[];
}

const solverTolerance = 1e-8;

function finite(r: StepRow) {
  return (
    [r.trace, r.principalPoint, r.displacementPoint, r.applied, r.reaction].every(
      (a) => Array.isArray(a) && a.length >= 3 && a.every(Number.isFinite),
    ) &&
    r.trace.length >= 6 &&
    [r.vm, r.disp, r.volume, r.baseVolume, r.cadVolume, r.residual].every(Number.isFinite) &&
    !!r.mesh &&
    !!r.original &&
    !!r.solver &&
    !!r.mesher
  );
}

function toRun(
  doc: SimulationDocument,
  study: SimulationStaticStudy,
  hash: string,
  rows: readonly StepRow[],
  boundary?: { limit: number; deviation?: number },
): StudyRun {
  const levels = rows.map((r, i): RunLevel => {
    if (r.hash !== hash || r.displacementOrder !== 3 || !finite(r))
      throw Error('独立STEPの解析応答が不正です');
    const limit = boundary?.limit ?? 0;
    return {
      settings: { ...doc.mesh, ...stepSeriesGrid[i]!, facetToleranceMm: limit },
      nodes: r.nodes,
      elements: r.quality.elements,
      trace: r.trace,
      boundaryAudit: {
        limit,
        deviation: boundary ? (boundary.deviation ?? r.deviation) : 0,
        originalMesh: r.original,
        referenceHash: r.mesh,
        volume: r.volume,
        radius: r.quality.radius,
        angle: r.quality.angle,
        principalPoint: r.principalPoint,
        displacementPoint: r.displacementPoint,
        targets: r.mapping,
      },
      metrics: {
        'reaction-force': Math.hypot(...r.reaction),
        'max-von-mises': r.vm,
        'max-displacement': r.disp,
      },
      checks: stepChecks(
        r,
        hash,
        study.loadIds.length + study.constraintIds.length,
        solverTolerance,
      ),
    };
  });
  const first = rows[0];
  if (rows.some((r) => r.solver !== first?.solver || r.mesher !== first.mesher))
    throw Error('段ごとに解析器の版が異なります');
  return {
    studyId: study.id,
    levels,
    builds: {
      kernel: 'STEP ' + hash,
      solver: 'NGSolve ' + first?.solver,
      mesher: 'Gmsh ' + first?.mesher + ' · 二次形状・三次変位',
    },
    mapping: [],
    status: studyStatus({
      study,
      checks: levels.flatMap((l) => l.checks),
      levels: levels.map((l) => l.metrics),
    }),
  };
}

/** The document the series is judged by: the same inputs, with the series' own meshes. */
function seriesDocument(doc: SimulationDocument, id: string) {
  const copy = structuredClone(doc);
  Object.assign(copy.mesh, stepSeriesGrid[0]);
  const study = copy.studies.find((s) => s.id === id);
  if (study?.kind !== 'linear-static') throw Error('線形静解析が必要です');
  const c = study.convergence;
  c.levels = stepSeriesGrid.length;
  c.tolerance = Math.min(0.02, c.tolerance);
  c.metrics = [...new Set([...c.metrics, 'max-von-mises' as const, 'max-displacement' as const])];
  return { copy, study };
}

const summary = (assessment: ReturnType<typeof evaluate>) => ({
  levels: assessment.levels.map((l) => ({
    size: l.settings.size,
    elements: l.elements,
    mesh: l.boundaryAudit!.referenceHash!,
    volume: l.boundaryAudit!.volume,
    ...(Object.fromEntries(errorMeasures.map((m) => [m, measureOf(l, m)])) as Record<
      (typeof errorMeasures)[number],
      number | null
    >),
    vonMisesPoint: l.trace!.slice(0, 3),
    principalPoint: l.boundaryAudit!.principalPoint!,
    displacementPoint: l.boundaryAudit!.displacementPoint!,
    checks: l.checks,
  })),
  status: assessment.status,
  peaks: assessment.growth,
  holds: assessment.holds,
  yield: assessment.yield,
  brittle: assessment.brittle,
});
export type SeriesSummary = ReturnType<typeof summary>;

/** The one form of the three series: the screen, the graph and the saved file all read it. */
export function compareStepSeries(
  doc: SimulationDocument,
  id: string,
  data: StepSeriesData,
  values: Allowables,
) {
  const { copy, study } = seriesDocument(doc, id);
  const reference = toRun(copy, study, data.reference.hash, data.reference.rows);
  const base = evaluate(copy, study, reference, values, undefined, {});
  const referenceHolds = base.solutionHolds;
  return {
    schema: 'independent-step-series@1' as const,
    input: simulationInputHash(doc),
    tolerance: study.convergence.tolerance,
    displacementOrder: 3,
    grid: stepSeriesGrid,
    strength: values,
    builds: reference.builds,
    reference: {
      hash: data.reference.hash,
      ...summary(base),
    },
    variants: data.variants.map(({ variant, boundary, series }) => {
      const { limitMm, balanced, label } = stepSeriesVariants[variant];
      const trials = data.reference.rows.flatMap((r) =>
        (r.trials ?? []).filter(
          (t) => !t.error && t.limit === limitMm && !t.shear && !!t.balanced === balanced,
        ),
      );
      // The sensitivity series stands only with one run on every reference mesh.
      const moved =
        trials.length === data.reference.rows.length
          ? toRun(copy, study, data.reference.hash, trials, { limit: limitMm })
          : undefined;
      const changed = toRun(copy, study, series.hash, series.rows, {
        limit: limitMm,
        deviation: boundary.upperMm,
      });
      const independent = evaluate(copy, study, changed, values, reference, {
        step: boundary,
        moved,
        referenceHolds,
      });
      return {
        variant,
        label,
        boundary,
        errors: independent.errors!,
        independent: summary(independent),
        sensitivity:
          moved && summary(evaluate(copy, study, moved, values, reference, { referenceHolds })),
      };
    }),
  };
}
export type StepSeriesComparison = ReturnType<typeof compareStepSeries>;

type Post = (path: 'variant' | 'audit', data: unknown, signal: AbortSignal) => Promise<unknown>;

/** Makes each STEP, then meshes and solves it on every size. Rows are judged later, not here. */
export async function solveStepSeries(
  post: Post,
  editor: {
    builds: { kernel?: string };
    material: unknown;
    loads: unknown;
    constraints: unknown;
    levels: { settings: unknown }[];
  },
  actions: unknown,
  signal: AbortSignal,
  progress: (text: string) => void,
): Promise<StepSeriesData> {
  const input = {
    builds: editor.builds,
    material: editor.material,
    loads: editor.loads,
    constraints: editor.constraints,
    levels: editor.levels.map(({ settings }) => ({ settings })),
  };
  const solve = async (variant: 'reference' | StepVariant, label: string) => {
    progress(label + ' · STEP生成');
    const made = (await post('variant', { editor: input, variant }, signal)) as {
      hash: string;
      bytes: string;
      boundMm: number;
      correspondence: { within: boolean; upperMm: number; correspondenceLowerMm: number };
    };
    const rows: StepRow[] = [];
    for (const [i, grid] of stepSeriesGrid.entries()) {
      signal.throwIfAborted();
      progress(label + ' · ' + grid.size + ' mm · ' + (i + 1) + ' / ' + stepSeriesGrid.length);
      rows.push(
        (await post(
          'audit',
          {
            bytes: made.bytes,
            hash: made.hash,
            material: editor.material,
            ...grid,
            displacementOrder: 3,
            tolerance: 1e-9,
            iterations: 10000,
            compare: variant === 'reference',
            compareCases: '0.3-pair',
            actions,
          },
          signal,
        )) as StepRow,
      );
    }
    return { made, rows };
  };
  const reference = await solve('reference', '基準');
  const variants: StepSeriesData['variants'] = [];
  for (const variant of Object.keys(stepSeriesVariants) as StepVariant[]) {
    const { made, rows } = await solve(variant, stepSeriesVariants[variant].label);
    variants.push({
      variant,
      series: { hash: made.hash, rows },
      boundary: {
        hash: made.hash,
        referenceHash: reference.made.hash,
        upperMm: made.correspondence.upperMm,
        lowerMm: made.correspondence.correspondenceLowerMm,
        limitMm: made.boundMm,
        within: made.correspondence.within === true,
      },
    });
  }
  return { reference: { hash: reference.made.hash, rows: reference.rows }, variants };
}
