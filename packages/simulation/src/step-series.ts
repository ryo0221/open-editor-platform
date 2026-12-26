/**
 * A STEP shape solved on several meshes of its own, compared with the reference STEP and with
 * the node-moved sensitivity run (docs/cad-step-series.md). It only arranges the answers of
 * the STEP solver into a `StudyRun`; convergence, singularity, holds and safety factors are
 * decided by `evaluate` and `assess`, as for every other study.
 */
import {
  currentConvergenceJudgement,
  simulationInputHash,
  studyStatus,
  type RunCheck,
  type SimulationDocument,
  type SimulationStaticStudy,
} from '@editor-platform/simulation-core';
import {
  evaluate,
  stepControlInput,
  type Allowables,
  type independentAssessment,
} from './independent';
import {
  appliedAsAsked,
  caseRows,
  casesAction,
  loadText,
  stepLoadCases,
  type LoadCase,
} from './load-cases';
import { errorMeasures, measureOf, separateErrors, type StepBoundary } from './step-errors';
import type { ResultSource } from './results';
import type { RunLevel, StudyRun } from './run';
import { studyFrame } from './study-frame';
import type { StudyFrame } from './result-workspace';
import type { WorkBoundsAnswer } from './work-bounds';

type Moved<T> = T & { shear: boolean; balanced?: boolean; error?: string };
/** Where stress may have no finite limit: a fold into the solid, or the rim of the clamped face. */
interface SingularEdge {
  angleDeg: number;
  distanceMm: number;
  kind: 're-entrant' | 'clamp';
}
/** What one load case answers, on the mesh it shares with the others. */
interface CaseValues {
  reactionMoment?: number[];
  residual: number;
  applied: number[];
  appliedMoment: number[];
  reaction: number[];
  /** x, y, z of the peak, longest edge of the elements that share it, principals, displacement. */
  trace: number[];
  principalPoint: number[];
  displacementPoint: number[];
  /** The singular edge nearest to each peak; null on a shape without any. */
  edges: { mises: SingularEdge | null; principal: SingularEdge | null };
  vm: number;
  disp: number;
}
/** What the mesh and the STEP of one solve are, whatever the load. */
interface MeshValues {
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
  mapping: { owner: string; faces: number[]; area: number; centroid?: number[] }[];
  solver: string;
  mesher: string;
  /** The sampled skin of the finest level. It is kept apart from the row (step-series-store.ts). */
  skin?: unknown;
}
/** One answer of scripts/fem-mesher/study-step.py: one mesh, every load case. */
export interface StepAnswer extends MeshValues {
  trials?: Moved<StepAnswer>[];
  cases: (CaseValues & { id: string })[];
}
/** The answer to one load case. This is what is judged. */
export interface StepRow extends MeshValues, CaseValues {
  trials?: Moved<StepRow>[];
  /** Whether the solver applied the force and the moment that were asked for. */
  asked: boolean;
}

/** The checks every STEP level passes, for the study and for the series alike. */
export function stepChecks(
  r: Pick<
    StepRow,
    'mapping' | 'applied' | 'reaction' | 'quality' | 'baseVolume' | 'cadVolume' | 'residual'
  > & { asked?: boolean },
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
      pass: r.applied.length === 3 && r.asked !== false,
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

interface Series<Row> {
  hash: string;
  rows: Row[];
}
interface SeriesData<Row> {
  reference: Series<Row>;
  variants: { variant: StepVariant; boundary: StepBoundary; series: Series<Row> }[];
}
/** Three series as they were solved, every load case at once. */
export type StepSeriesAnswers = SeriesData<StepAnswer>;
/** The same three series read for one load case. */
export type StepSeriesData = SeriesData<StepRow>;

/** The answers to one load case, each with the mesh it was solved on. */
export function forLoadCase(solved: StepSeriesAnswers, load: LoadCase): StepSeriesData {
  const one = ({ trials, ...answer }: StepAnswer): StepRow => {
    const rows = caseRows<StepAnswer['cases'][number], typeof answer>(answer, stepLoadCases);
    const { id: _id, ...row } = rows.find((r) => r.id === load.id)!;
    const centroid = answer.mapping.find((m) => m.centroid)?.centroid ?? [];
    return {
      ...row,
      asked: appliedAsAsked(load, row, centroid),
      ...(trials && {
        trials: trials.map((t) => {
          const { shear, balanced, error } = t;
          // A trial that failed has no answer to any load.
          return error ? (t as unknown as Moved<StepRow>) : { ...one(t), shear, balanced };
        }),
      }),
    };
  };
  const series = ({ hash, rows }: Series<StepAnswer>) => ({ hash, rows: rows.map(one) });
  return {
    reference: series(solved.reference),
    variants: solved.variants.map((v) => ({ ...v, series: series(v.series) })),
  };
}

const solverTolerance = 1e-8;

/** Every number a row is judged by is there and finite. */
const finiteCase = (r: CaseValues) =>
  [r.trace, r.principalPoint, r.displacementPoint, r.applied, r.appliedMoment, r.reaction].every(
    (a) => Array.isArray(a) && a.length >= 3 && a.every(Number.isFinite),
  ) &&
  r.trace.length >= 6 &&
  [r.edges?.mises, r.edges?.principal].every(
    (e) => e === null || (!!e && [e.angleDeg, e.distanceMm].every(Number.isFinite)),
  ) &&
  [r.vm, r.disp, r.residual].every(Number.isFinite);
const finiteMesh = (r: MeshValues) =>
  [r.volume, r.baseVolume, r.cadVolume].every(Number.isFinite) &&
  !!r.mesh &&
  !!r.original &&
  !!r.solver &&
  !!r.mesher;
export const finiteAnswer = (r: StepAnswer, loads: readonly LoadCase[] = stepLoadCases): boolean =>
  finiteMesh(r) &&
  Array.isArray(r.cases) &&
  r.cases.length === loads.length &&
  r.cases.every((c, i) => c.id === loads[i]!.id && finiteCase(c));
/** A resultant below what the equilibrium check lets pass is none, as under pure bending. */
const resultant = (force: number[]) => {
  const size = Math.hypot(...force);
  return size < 1e-6 ? 0 : size;
};

function toRun(
  doc: SimulationDocument,
  study: SimulationStaticStudy,
  hash: string,
  rows: readonly StepRow[],
  boundary?: { limit: number; deviation?: number },
  surface?: ResultSource,
): StudyRun {
  const levels = rows.map((r, i): RunLevel => {
    if (r.hash !== hash || r.displacementOrder !== 3 || !finiteMesh(r) || !finiteCase(r))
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
        misesEdge: r.edges.mises ?? undefined,
        principalEdge: r.edges.principal ?? undefined,
      },
      metrics: {
        'reaction-force': resultant(r.reaction),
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
  const input = simulationInputHash(doc);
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
    displayInputHash: input,
    // The skin says which solve and which original mesh it came from, so that only samples of the
    // same mesh are ever subtracted from each other.
    displaySource: surface?.sampling && {
      ...surface,
      sampling: { ...surface.sampling, input, original: rows.at(-1)!.original },
    },
    status: studyStatus({
      study,
      checks: levels.flatMap((l) => l.checks),
      levels: levels.map((l) => l.metrics),
      // #395: the peak of each level, so judgement 2 can confirm it was refined in place.
      peaks: rows.map(({ trace: [x, y, z, sizeMm], edges }) => ({
        at: [x!, y!, z!],
        sizeMm: sizeMm!,
        // The rim of the clamp is no re-entrant edge; `trend` reads it from the level instead.
        edge: edges.mises?.kind === 're-entrant' ? edges.mises : undefined,
      })),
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
  // Agreement between two meshes counts only where the mesh at the peak became finer (#395).
  c.judgement = currentConvergenceJudgement;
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
    peakSizeMm: l.trace![3]!,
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

/** The solved node-moved runs of one change. */
export const trialsOf = <T extends Moved<MeshValues>>(
  trials: readonly T[] | undefined,
  variant: StepVariant,
): T[] =>
  (trials ?? []).filter(
    (t) =>
      !t.error &&
      t.limit === stepSeriesVariants[variant].limitMm &&
      !t.shear &&
      !!t.balanced === stepSeriesVariants[variant].balanced,
  );

/** The finest skins of one comparison: the reference, its moved nodes and the changed STEP. */
export type StepSeriesSurfaces = Partial<
  Record<'reference' | 'sensitivity' | 'independent', ResultSource>
>;

/** Judges every series with `evaluate`, from the answers and today's strength. */
function assessSeries(
  doc: SimulationDocument,
  id: string,
  data: StepSeriesData,
  values: Allowables,
  surfaces: StepSeriesSurfaces = {},
) {
  const { copy, study } = seriesDocument(doc, id);
  const reference = toRun(
    copy,
    study,
    data.reference.hash,
    data.reference.rows,
    undefined,
    surfaces.reference,
  );
  const base = evaluate(copy, study, reference, values, undefined, {});
  const referenceHolds = base.solutionHolds;
  return {
    study,
    reference,
    base,
    variants: data.variants.map(({ variant, boundary, series }) => {
      const { limitMm } = stepSeriesVariants[variant];
      const trials = data.reference.rows.flatMap((r) => trialsOf(r.trials, variant));
      // The sensitivity series stands only with one run on every reference mesh.
      const moved =
        trials.length === data.reference.rows.length
          ? toRun(
              copy,
              study,
              data.reference.hash,
              trials,
              { limit: limitMm },
              surfaces.sensitivity,
            )
          : undefined;
      const changed = toRun(
        copy,
        study,
        series.hash,
        series.rows,
        { limit: limitMm, deviation: boundary.upperMm },
        surfaces.independent,
      );
      return {
        variant,
        boundary,
        moved,
        changed,
        independent: evaluate(copy, study, changed, values, reference, {
          step: boundary,
          moved,
          referenceHolds,
        }),
        sensitivity: moved && evaluate(copy, study, moved, values, reference, { referenceHolds }),
      };
    }),
  };
}

/** The one form of the three series: the screen, the graph and the saved file all read it. */
export function compareStepSeries(
  doc: SimulationDocument,
  id: string,
  data: StepSeriesData,
  values: Allowables,
) {
  const { study, reference, base, variants } = assessSeries(doc, id, data, values);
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
    variants: variants.map(({ variant, boundary, independent, sensitivity }) => ({
      variant,
      label: stepSeriesVariants[variant].label,
      boundary,
      errors: independent.errors!,
      independent: summary(independent),
      sensitivity: sensitivity && summary(sensitivity),
    })),
  };
}

/** The finest level of one comparison in the shared 3D view, judged as in the tables. */
export function stepSeriesFrames(
  doc: SimulationDocument,
  id: string,
  data: StepSeriesData,
  values: Allowables,
  variant: StepVariant,
  surfaces: StepSeriesSurfaces,
  load: LoadCase,
): StudyFrame[] {
  const picked = { ...data, variants: data.variants.filter((v) => v.variant === variant) };
  const { reference, base, variants } = assessSeries(doc, id, picked, values, surfaces);
  const [v] = variants;
  const note = (kind: string, hash: string, rows: readonly StepRow[]) =>
    `${kind} ${hash.slice(7, 19)} · 三次変位 ${stepSeriesGrid.at(-1)!.size} mm · メッシュ ${rows.at(-1)!.mesh.slice(0, 12)}`;
  const { label } = stepSeriesVariants[variant];
  return [
    studyFrame('基準', reference.displaySource, base, {
      series: note('基準STEP', data.reference.hash, data.reference.rows),
    }),
    studyFrame('節点移動 ' + label, v?.moved?.displaySource, v?.sensitivity, {
      sensitivity: true,
    }),
    studyFrame('独立STEP ' + label, v?.changed.displaySource, v?.independent, {
      series: v && note('独立STEP', v.boundary.hash, picked.variants[0]!.series.rows),
    }),
  ].flatMap((f) => (f ? [{ ...f, ...underLoad(f, load) }] : []));
}
/** The study of the document knows one load; what a frame says of its load is this one. */
const underLoad = (f: StudyFrame, load: LoadCase) => ({
  title: f.title + ' · ' + load.label,
  load: loadText(load),
  conditions: f.conditions.map((c) =>
    c.vector
      ? { ...c, label: loadText(load), vector: load.force.some((x) => x) ? load.force : undefined }
      : c,
  ),
});
export type StepSeriesComparison = ReturnType<typeof compareStepSeries>;

export type StepSeriesPost = (
  path: 'variant' | 'audit' | 'versions',
  data: unknown,
  signal: AbortSignal,
) => Promise<unknown>;

/** One STEP the CAD service made, with its correspondence to the reference STEP. */
export interface MadeStep {
  hash: string;
  bytes: string;
  boundMm: number;
  correspondence: { within: boolean; upperMm: number; correspondenceLowerMm: number };
}
export type SeriesShape = 'reference' | StepVariant;
export const seriesShapes: readonly SeriesShape[] = [
  'reference',
  ...(Object.keys(stepSeriesVariants) as StepVariant[]),
];
/** Name of the skin of a shape's own mesh; a moved shape is named by its variant. */
export type SkinName = 'own' | StepVariant;
/** Finished stages of an earlier run, and where new ones go (step-series-store.ts). */
export interface SeriesStages {
  step(shape: SeriesShape): MadeStep | undefined;
  row(shape: SeriesShape, stage: number): StepAnswer | undefined;
  keepStep(shape: SeriesShape, made: MadeStep): Promise<void>;
  keepRow(
    shape: SeriesShape,
    stage: number,
    row: StepAnswer,
    skins: Partial<Record<SkinName, unknown>>,
    signal: AbortSignal,
  ): Promise<void>;
  bounds(shape: SeriesShape): WorkBoundsAnswer | undefined;
  keepBounds(shape: SeriesShape, answer: WorkBoundsAnswer): Promise<void>;
}

/** The STEP of one shape: the one that is kept, or a new one from the CAD service. */
export async function makeStep(
  post: StepSeriesPost,
  input: ReturnType<typeof stepControlInput>,
  shape: SeriesShape,
  signal: AbortSignal,
  progress: (text: string) => void,
  stages?: Pick<SeriesStages, 'step' | 'keepStep'>,
): Promise<MadeStep> {
  const kept = stages?.step(shape);
  if (kept) return kept;
  progress((shape === 'reference' ? '基準' : stepSeriesVariants[shape].label) + ' · STEP生成');
  const made = (await post('variant', { editor: input, variant: shape }, signal)) as MadeStep;
  await stages?.keepStep(shape, made);
  return made;
}

/** What one stage asks of the solver, beside the STEP it is given. */
export const stepStageSettings = (stage: number) => ({
  ...stepSeriesGrid[stage]!,
  displacementOrder: 3,
  tolerance: 1e-9,
  iterations: 10000,
});

export function stageRequest(input: ReturnType<typeof stepControlInput>, stage: number) {
  return {
    material: input.material,
    placement: input.placement,
    ...stepStageSettings(stage),
    // The faces of the base study, and every load case on the one it loads.
    actions: input.actions.map((a) =>
      a.kind === 'force' ? casesAction(a.id, a.faces[0]!, stepLoadCases) : a,
    ),
  };
}

/** Takes the skins out of an answer: rows stay small, a skin is read when it is looked at. */
function splitSkins(row: StepAnswer) {
  const { skin, trials, ...rest } = row;
  const skins: Partial<Record<SkinName, unknown>> = {};
  if (skin) skins.own = skin;
  for (const variant of Object.keys(stepSeriesVariants) as StepVariant[]) {
    const [trial] = trialsOf(trials, variant);
    if (trial?.skin) skins[variant] = trial.skin;
  }
  return {
    row: {
      ...rest,
      ...(trials && { trials: trials.map(({ skin: _skin, ...trial }) => trial) }),
    } as StepAnswer,
    skins,
  };
}

/**
 * Makes each STEP, then meshes and solves it on every size. Rows are judged later, not here.
 * A stage `stages` already holds is not solved again, and each new one is kept as it finishes.
 */
export async function solveStepSeries(
  post: StepSeriesPost,
  editor: ReturnType<typeof independentAssessment>,
  signal: AbortSignal,
  progress: (text: string) => void,
  stages?: SeriesStages,
): Promise<StepSeriesAnswers> {
  // One placement, face centres and world forces for every shape and every mesh.
  const input = stepControlInput(editor);
  const solve = async (shape: SeriesShape) => {
    const label = shape === 'reference' ? '基準' : stepSeriesVariants[shape].label;
    const made = await makeStep(post, input, shape, signal, progress, stages);
    const rows: StepAnswer[] = [];
    for (const [i, grid] of stepSeriesGrid.entries()) {
      signal.throwIfAborted();
      const kept = stages?.row(shape, i);
      // A kept row counts only for the very STEP the other stages are solved on.
      if (kept?.hash === made.hash) {
        rows.push(kept);
        continue;
      }
      const finest = i === stepSeriesGrid.length - 1;
      const at = `${grid.size} mm · ${i + 1} / ${stepSeriesGrid.length}`;
      const ask = async (what: string, moved?: { limit: number; balanced: boolean }) => {
        progress(what + ' · ' + at);
        const answer = await post(
          'audit',
          {
            bytes: made.bytes,
            hash: made.hash,
            ...stageRequest(input, i),
            ...(moved && { moved }),
            ...(finest && { displaySurface: true, displayLimit: 0.3 }),
          },
          signal,
        );
        signal.throwIfAborted();
        return answer;
      };
      const answer = (await ask(label)) as StepAnswer;
      if (shape === 'reference') {
        // One shape in one request: a stage of three does not fit the time the Host gives.
        answer.trials = [];
        for (const { label, limitMm, balanced } of Object.values(stepSeriesVariants))
          answer.trials.push(
            (await ask(`基準 · 節点移動 ${label}`, {
              limit: limitMm,
              balanced,
            })) as Moved<StepAnswer>,
          );
      }
      const { row, skins } = splitSkins(answer);
      await stages?.keepRow(shape, i, row, skins, signal);
      rows.push(row);
    }
    return { made, rows };
  };
  const reference = await solve('reference');
  const variants: StepSeriesAnswers['variants'] = [];
  for (const variant of Object.keys(stepSeriesVariants) as StepVariant[]) {
    const { made, rows } = await solve(variant);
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

/** Mechanical assessment of a single independently meshed shape. A distance
 * between STEP sets does not certify a pointwise sensitivity experiment. */
export function assessPairRows(
  doc: SimulationDocument,
  id: string,
  hash: string,
  rows: StepRow[],
  values: Allowables,
) {
  const { copy, study } = seriesDocument(doc, id);
  if (
    rows.length !== stepSeriesGrid.length ||
    new Set(rows.map((r) => r.mesh)).size !== rows.length
  )
    throw Error('独立メッシュ不足');
  const run = toRun(copy, study, hash, rows);
  const assessment = evaluate(copy, study, run, values, undefined, {});
  return {
    run,
    result: summary(assessment),
    tolerance: Math.min(study.convergence.tolerance, 0.02),
  };
}

/** D's observed mesh ranges are not a bound on the local stress error.
 * Never invent a moved-node series or promote a Hausdorff distance to a
 * material point correspondence. */
export function comparePairRows(
  before: ReturnType<typeof assessPairRows>,
  after: ReturnType<typeof assessPairRows>,
) {
  if (before.run.studyId !== after.run.studyId || before.tolerance !== after.tolerance)
    throw Error('解析条件不一致');
  const errors = separateErrors(before.run, after.run, undefined, before.tolerance);
  const unsettled = [before, after].some((s) => s.result.holds.length > 0);
  const exceeded = errorMeasures.some((m) => errors[m].verdict === 'exceeded');
  return {
    errors,
    tolerance: before.tolerance,
    observed: unsettled
      ? '未収束・評価保留'
      : exceeded
        ? '許容差超過'
        : errorMeasures.every((m) => errors[m].verdict === 'within')
          ? '観測幅内'
          : '判定保留',
    adoption: '判定保留',
    reason: '局所応力・変位の境界誤差上界が未保証',
  };
}
