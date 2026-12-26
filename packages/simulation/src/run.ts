import {
  nearestReentrant,
  conditionFacets,
  refineFacets,
  referenceReport,
  type FacetReference,
} from './facet-mesh';
import type {
  CadDocument,
  CadSpotWeldPoints,
  CadTopologyRef,
  CadTopologyTable,
} from '@editor-platform/cad-core';
import { qualityDiagnostics } from './quality-diagnostics';
import { stiffnessTestResult } from './stiffness-test';
import { resolveTopologyRef } from '@editor-platform/cad-core';
import type {
  CadAnalysisSurface,
  CadAnalysisSurfaceRequest,
  CadAnalysisSurfaceResult,
} from '@editor-platform/cad-kernel-occt';
import type { MeshReport, MesherSettings } from '@editor-platform/fem-mesher';
import {
  ElasticError,
  curvedJacobianMin,
  meshShapeQuality,
  shapeQualityMin,
  equilibriumCheck,
  solveElastic,
  solveModal,
  solveThermal,
  type ThermalCondition,
  type ThermalResult,
  type AddedMass,
  type ElasticConstraint,
  type ModalInput,
  type ModalResult,
  type ShellModalInput,
  type ShellModalResult,
  type BondedModalInput,
  type BondedModalResult,
  type ElasticInput,
  type ElasticLoad,
  type ElasticResult,
  crashJobLimits,
  type ExplicitModel,
  type ExplicitResult,
  type ExplicitSettings,
  type FemMesh,
  type BondedInput,
  type BondedResult,
  type ShellInput,
  type ShellResult,
  type TransientInput,
  type TransientResult,
  fatigueField,
  fatigueLimits,
} from '@editor-platform/geometry-fem';
import {
  runBondedLevel,
  type BondedModalRunFields,
  type BondedStaticRunFields,
} from './run-bonded';
import {
  CfdError,
  checkSurface,
  mergeSurfaces,
  type AeroHostResult,
  type AeroJob,
  type TriangleSurface,
} from '@editor-platform/geometry-cfd';
import type { AeroRunFields } from './aero-view';
import { runSealStudy, type SealRunFields } from './run-seal';
import { runShowerStudy, type ShowerRunFields } from './run-shower';
import {
  aeroBrowserCellMm,
  aeroDeflectionMm,
  aeroHostLevel,
  frontalAreaMm2,
  runAeroBrowserLevel,
  runAeroHostLevel,
  type AeroLevelResult,
  type AeroRunEnvironment,
} from './run-aero';
import type { CrashRunFields } from './run-crash';
import { runTransientLevel, type TransientRunFields } from './run-transient';
import { runShellLevel, type ShellModalRunFields, type ShellStaticRunFields } from './run-shell';
import {
  addedMasses,
  addedMassTotal,
  ConditionRefusal,
  modalChecks,
  solidConditions,
  solidHeld,
  solidLoadInput,
  type ModalHost,
} from './run-conditions';
import {
  buildMapping,
  checkLoadApplication,
  checkSimulationSource,
  loadApplicationTolerance,
  convergenceLevelSettings,
  mappingReady,
  simulationLimits,
  simulationPreparationHash,
  studyStatus,
  validateSimulation,
  type MappingRow,
  type RunCheck,
  convergenceJudgement,
  unsupportedJudgement,
  type ConvergenceJudgement,
  type PeakSample,
  type SimulationAeroStudy,
  type SimulationDocument,
  type SimulationMeshSettings,
  type SimulationMetric,
  type SimulationTarget,
  type StudyStatus,
} from '@editor-platform/simulation-core';

/**
 * R3e-3: one linear static study run end to end (docs/cad/r3-analysis.md, 解法と検査): for each
 * convergence level the kernel's analysis surface (with the preparation), the mesh, the mapping
 * of every target, the loads and constraints on the mesh, the solve, the five checks, and at the
 * end the study's state. The kernel and the mesher are given (`RunEnvironment`), so the same run
 * goes in a Worker, in Node tests or on a Host; this module holds no module of its own.
 */
export interface RunEnvironment {
  /** Generate all levels afresh without an offline or inherited mesh. */
  independent?: boolean;
  /** Trusted offline levels for one immutable, untransformed planar solid. */
  reference?: FacetReference;
  /** Worker-local copy of each resolved static level, used only after verification. */
  onStaticInput?(input: ElasticInput): void;
  /** The analysis surface of the source body (the kernel's `evaluateCad` `analysisSurface`). */
  surface(cad: CadDocument, request: CadAnalysisSurfaceRequest): Promise<CadAnalysisSurfaceResult>;
  /** Netgen on that surface (`meshSurfaceReport`); throws `MesherError`. */
  mesh(surface: CadAnalysisSurface, settings: MesherSettings): MeshReport;
  /** The builds the run names, for the stored re-selections and the record. */
  builds: { kernel: string; mesher: string; solver: string };
  /** Between steps; throw to cancel. */
  checkpoint?(progress: RunProgress): Promise<void> | void;
  /**
   * CR5b: the points of the CAD version's spot weld rows (the kernel's `spotWelds` of a display
   * evaluation), for a document that takes some into the analysis, with the bodies' display
   * tables of that evaluation (the welded flanges are found on them when no table is given).
   */
  spotWelds?(cad: CadDocument): Promise<{
    rows: readonly CadSpotWeldPoints[];
    tables: ReadonlyMap<string, CadTopologyTable>;
  }>;
  /**
   * R3f-3: solve somewhere else (a compute Host) instead of the browser solver, within its own
   * mesh limits. `solve` gets the same input and gives the same result or throws `ElasticError`;
   * `name` says where, in the progress and the solver check.
   */
  /** VS4b: a wind-tunnel study run in the browser (no `remote`): its WebGPU. */
  aero?: AeroRunEnvironment;
  remote?: {
    name: string;
    limits: { nodes: number; elements: number };
    solve(input: ElasticInput): Promise<ElasticResult>;
    /**
     * R3j-5a: a static shell study on the Host (`solveShellOnHost`); without it a shell study is
     * refused with `host`.
     */
    solveShell?(input: ShellInput): Promise<ShellResult>;
    /** R3j-5b: a static study of bonded bodies on the Host (`solveBondedOnHost`). */
    solveBonded?(input: BondedInput): Promise<BondedResult>;
    /**
     * R3j-5c: modal studies on the Host (`solveModalOnHost`, `solveShellModalOnHost`,
     * `solveBondedModalOnHost`); without the one a modal study needs it is refused with `host`.
     */
    solveModal?(input: ModalInput): Promise<ModalResult>;
    solveShellModal?(input: ShellModalInput): Promise<ShellModalResult>;
    solveBondedModal?(input: BondedModalInput): Promise<BondedModalResult>;
    /** VS4b: a wind-tunnel study on the Host (OpenFOAM); without it one is refused with `host`. */
    solveAero?(job: AeroJob): Promise<AeroHostResult>;
    /**
     * VS8a: a crash run on the Host (`solveCrashOnHost`), `onTime` getting the solved time; without
     * it a crash study is refused with `host`.
     */
    solveCrash?(
      model: ExplicitModel,
      settings: ExplicitSettings,
      onTime?: (time: number, endTime: number) => void,
    ): Promise<ExplicitResult>;
    /**
     * VS11d-3: a transient heat study on the Host (`solveTransientOnHost`), checked with
     * `transientResidual` and `transientBalance`; without it one is refused with `host`.
     */
    solveTransient?(input: TransientInput): Promise<TransientResult>;
    transientResidual?: number;
    transientBalance?: number;
    /** The relative imbalance the equilibrium check allows for its results (default 1e-6). */
    equilibrium?: number;
    /** R3j-5c: what the modal checks allow for its modes (`modalChecks`, default 1e-6). */
    orthogonality?: number;
  };
}
export interface RunProgress {
  level: number;
  levels: number;
  step: 'surface' | 'mesh' | 'mapping' | 'solve' | 'checks';
  /** Where the solve runs, when not in the browser. */
  on?: string;
  /** VS4b: a browser wind tunnel's flow so far (its step and the drag averaged since the last). */
  flow?: { step: number; steps: number; cd: number };
  /** VS7c: a crash run's simulated time so far and its end (s). */
  crash?: { time: number; endTime: number };
}

/** Why a run left no result. */
export type RunFailureCode =
  | 'simulation-invalid'
  | 'study-missing'
  | 'source'
  | 'material-missing'
  | 'table-mismatch'
  | 'target-unresolved'
  | 'surface'
  | 'mesh'
  | 'mesh-too-large'
  | 'mesh-quality'
  | 'mapping'
  | 'load-targets-mixed'
  | 'roller-direction'
  /** R3i-4: a load or constraint a shell study cannot apply (a pressure on a side, a roller). */
  | 'shell-target'
  /** R3j-2: other bodies are analysed with the source body; their bonds are solved from R3j-4. */
  | 'multi-body'
  | 'solve'
  /** R3f-3: the compute Host could not be reached, refused the job, failed or sent a bad result. */
  | 'host'
  /** CR5b: a spot weld row taken into the analysis has no points on this version. */
  | 'spot-weld';
/**
 * #343: what is tried, in order, when a mesh fails the shape limits. More of Netgen's volume
 * optimisation passes first; then, with the most passes, a slower growth of the element size
 * away from the surface (`gradingExcess` scales the growth ratio's part over 1: 2 becomes 1.7,
 * then 1.5). The size, the smallest size and the surface stay as they are.
 *
 * The first `meshOptimizeRetries` of them come right after the first mesh. The rest come only
 * after the run's older answers to a failing mesh (the seeded surface of an imported body, the
 * facet remesh of a facet solid) have had their turn, so a run those answer keeps its mesh.
 */
export interface MeshRetry {
  optimizeSteps: number;
  gradingExcess: number;
}
export const meshRetries: readonly MeshRetry[] = Object.freeze([
  { optimizeSteps: 6, gradingExcess: 1 },
  { optimizeSteps: 10, gradingExcess: 1 },
  { optimizeSteps: 10, gradingExcess: 0.7 },
  { optimizeSteps: 10, gradingExcess: 0.5 },
]);
export const meshOptimizeRetries = 2;
/** The mesher's settings for a retry of `sizing`. */
export const meshRetrySettings = (sizing: MesherSettings, retry: MeshRetry): MesherSettings => ({
  ...sizing,
  optimizeSteps: retry.optimizeSteps,
  grading: 1 + (sizing.grading - 1) * retry.gradingExcess,
});
/**
 * #343: the fraction by which a surface edge must be over its graded size to be split, asked of
 * the kernel only when every mesh on the first surface failed the shape limits
 * (`CadAnalysisSurfaceRequest.gradedSlack`).
 */
export const surfaceRetryGradedSlack = 0.05;
/**
 * #420: in the narrow-face retry the stress peak's size holds within this many of the peak's
 * element sizes around the peak (`CadAnalysisSurfaceRequest.pointSizes`), and grows beyond.
 */
export const narrowRetryPeakRadius = 3;

/** A mesh within the shape limits, with no folded curved element. */
export const meshPassesShapeLimits = (r: MeshReport) =>
  !meshShapeQuality(r.mesh).below.length && r.minJacobian > 0;

/**
 * #343: Netgen leaves a few slivers on some shapes (one to a dozen flat elements at a hole or a
 * fillet). A mesh that passes the shape limits is returned as it is, so every run that passed
 * keeps its mesh. Only one that fails is made again (`meshRetries`, in order); the first that
 * passes is used. The limits themselves are not changed: when no retry passes, the first mesh
 * comes back and the run stops on it as before.
 */
export function meshWithinShapeLimits(
  first: MeshReport,
  again: (retry: MeshRetry) => MeshReport,
  retries: readonly MeshRetry[] = meshRetries,
): MeshReport {
  if (meshPassesShapeLimits(first)) return first;
  for (const retry of retries) {
    let next: MeshReport;
    try {
      next = again(retry);
    } catch {
      // A retry the mesher refuses is not a new failure: the next one is tried.
      continue;
    }
    if (meshPassesShapeLimits(next)) return next;
  }
  return first;
}

export interface RunFailure {
  badElements?: ReturnType<typeof qualityDiagnostics>;
  code: RunFailureCode;
  detail: string;
  /** The level it stopped at (0 = the document's mesh settings), when it got that far. */
  level?: number;
}

import { femVolume } from '@editor-platform/geometry-fem';
import { stressPeaks } from './assessment';
/** The nearest edge where stress may have no limit. Its ends are named on a faceted surface only. */
interface PeakEdge {
  angleDeg: number;
  distanceMm: number;
  vertices?: [number, number];
}
export interface RunLevel {
  jointAudit?: { forces: number[][]; maxJump: number; bodies: string[] };
  trace?: number[];
  /**
   * #395: the sharp re-entrant edge of the analysed surface nearest to the von Mises peak (an
   * edge folded in by more than 20°, so not a faceted fillet). Stress at such an edge has no
   * finite limit under refinement; this says where the peak is and judges nothing.
   */
  peakEdge?: { angleDeg: number; distanceMm: number };
  boundaryAudit?: {
    joint?: {
      domains?: Record<'bulk' | 'seam', { vm: number; principal: number; minimum: number }>[];
      hashes?: string[];
      peaks?: {
        vm: number;
        principal: number;
        normalMPa?: number;
        shearMPa?: number;
        normalPoint?: number[];
        shearPoint?: number[];
        resultant?: {
          owners: number[];
          forceN: number[][];
          areaMm2: number;
          tractionImbalanceN: number;
          displacementJumpMm: number;
          quadraturePoints: number;
        };
      }[];
      hash: string;
      nodes: number;
      area: number;
      face: number;
      vm: number;
      principal: number;
    };
    limit: number;
    deviation: number;
    worst?: number[];
    fixedNodes?: number;
    originalMesh?: string;
    referenceHash?: string;
    clearance?: {
      transition?: { profile: 'cubic-distance'; widthMm: number; boxesMm: number[][] };
      shells: number;
      incidentPairs: number;
      wall?: {
        sampleMm?: number;
        samples: number;
        unresolved: number;
        oblique: number;
        faces?: number[];
        points?: number[][];
      }[];
      before?: { lowerMm: number; upperMm: number; triangles: number[]; points: number[][] };
      after?: { lowerMm: number; upperMm: number; triangles: number[]; points: number[][] };
    };
    principalPoint?: number[];
    displacementPoint?: number[];
    placement?: { rotation: readonly number[]; translation: number[] };
    appliedMoment?: number[];
    reactionMoment?: number[];
    principalEdge?: PeakEdge;
    misesEdge?: PeakEdge;
    volume: number;
    radius: number;
    angle: number;
    targets: { owner: string; faces: number[] }[];
  };
  settings: SimulationMeshSettings;
  nodes: number;
  elements: number;
  metrics: Partial<Record<SimulationMetric, number>>;
  checks: RunCheck[];
}
/** The finest level's fields, for display and VTU (nodal, mm and MPa). */
export type RunFields =
  | AeroRunFields
  | SealRunFields
  | ShowerRunFields
  | StaticRunFields
  | ModalRunFields
  | ThermalRunFields
  | TransientRunFields
  | ShellStaticRunFields
  | ShellModalRunFields
  | BondedStaticRunFields
  | BondedModalRunFields
  | CrashRunFields;
/** R3h: a thermal run's nodal temperature (K) and heat flux −k∇T (mW/mm², x y z, and |q|). */
export interface ThermalRunFields {
  kind: 'thermal';
  mesh: FemMesh;
  temperature: Float64Array;
  flux: Float64Array;
  fluxMagnitude: Float64Array;
}
/** R3h: the heat balance a thermal run passes with, relative to the largest condition's heat. */
export const thermalBalanceTolerance = 1e-6;
/**
 * R3h: whether a thermal run's heat balance (mW) passes. It is measured against the largest heat
 * any condition moves, but never against less than a thousandth of k · L · |T|max (L the mesh's
 * bounding-box diagonal): the size of the reactions' own roundoff. A study that moves no heat (one
 * held temperature or one convection alone, so the body ends at that temperature) is left with
 * only that roundoff, which then passes; a real imbalance of any sizeable heat still fails.
 */
/**
 * R3h: the `max-heat-flux` metric of a thermal level (mW/mm²). A flux below 1e-9 · k · |T|max / L
 * (the gradient of a billionth of the temperature across the body) is roundoff of a body that
 * moves no heat and counts as 0, so two such levels agree instead of comparing noise.
 */
export function thermalFluxMetric(
  maxFlux: number,
  roundoff: { conductivity: number; diagonal: number; maxAbsTemperature: number },
): number {
  const floor =
    (1e-9 * roundoff.conductivity * roundoff.maxAbsTemperature) /
    Math.max(roundoff.diagonal, 1e-300);
  return maxFlux <= floor ? 0 : maxFlux;
}
export function thermalBalancePasses(
  balance: number,
  heatScale: number,
  roundoff: { conductivity: number; diagonal: number; maxAbsTemperature: number },
): boolean {
  const floor = 1e-3 * roundoff.conductivity * roundoff.diagonal * roundoff.maxAbsTemperature;
  return Math.abs(balance) <= thermalBalanceTolerance * Math.max(heatScale, floor);
}
export interface StaticRunFields {
  kind?: 'linear-static';
  mesh: FemMesh;
  displacement: Float64Array;
  stress: Float64Array;
  vonMises: Float64Array;
  reaction: Float64Array;
  /** VS13: a fatigue study's damage per pass of its history and passes to failure, per node. */
  fatigue?: { damage: Float64Array; life: Float64Array };
}
/** R3g: the modes of a modal run, lowest first. */
export interface ModalRunFields {
  kind: 'modal';
  mesh: FemMesh;
  modes: { frequency: number; shape: Float64Array; effectiveMass: [number, number, number] }[];
}
export interface StudyRun {
  /** Optional transient display data. Never used to rate a study. */
  displaySource?: import('./results').ResultSource;
  displayInputHash?: string;
  supportOverride?: { kind: 'sin2-cylindrical-spring'; localAxis: 'Z'; peakNPerMm3: number };
  balancedTrial?: StudyRun;
  balanceError?: string;
  boundaryTrials?: {
    contact?: import('./contact-preview').ContactPatch;
    limit: number;
    shear?: boolean;
    run?: StudyRun;
    error?: string;
  }[];
  studyId: string;
  status: StudyStatus;
  levels: RunLevel[];
  /** The finest solved level's mapping table (empty when the run stopped before one). */
  mapping: MappingRow[];
  fields?: RunFields;
  failure?: RunFailure;
  builds: RunEnvironment['builds'];
}

/** The analysis surface as a faceted shell, for `nearestReentrant`. */
/**
 * The size asked of the face under the stress peak, whose elements were `h` on the level before.
 * Judgement 1 bounds it by the level's smallest size, as it always did; where the peak is
 * already finer than that, the face is meshed as before and nothing is refined. Judgement 2
 * (#395) asks a size below the peak's own whatever the level's smallest size.
 */
export function peakFaceSize(
  settings: { size: number; minSize: number },
  h: number,
  judgement: ConvergenceJudgement,
): number {
  const finer = Math.min(settings.size / 2, h * 0.65);
  return judgement === 2 ? finer : Math.max(settings.minSize, finer);
}
/** A level's stress peak as the judgement reads it (`peakNotes`). */
export function peakSample(level: Pick<RunLevel, 'trace' | 'peakEdge'>): PeakSample | undefined {
  const t = level.trace;
  if (!t) return undefined;
  return {
    at: [t[0]!, t[1]!, t[2]!],
    sizeMm: t[3]!,
    ...(level.peakEdge ? { edge: level.peakEdge } : {}),
  };
}
function surfaceShell(surface: CadAnalysisSurface) {
  const vertices: [number, number, number][] = [];
  for (let i = 0; i < surface.points.length; i += 3)
    vertices.push([surface.points[i]!, surface.points[i + 1]!, surface.points[i + 2]!]);
  const triangles: [number, number, number][] = [];
  for (let i = 0; i < surface.triangles.length; i += 3)
    triangles.push([surface.triangles[i]!, surface.triangles[i + 1]!, surface.triangles[i + 2]!]);
  return { vertices, triangles };
}

/** The kernel's chordal deflection for a level: well under the element size, within its range. */
export const runDeflectionMm = (size: number) => Math.min(10, Math.max(1e-3, size / 50));

/**
 * Runs study `studyId` of `doc` on `cad`, the source version (its content hash must be the
 * document's). `table` is the source body's topology table from the caller's own evaluation of
 * that version (the display one): explicit removals and local sizes resolve on it, and it must be
 * the table the kernel's surface reports. Every refusal is a `failed` run with its reason; no
 * input is repaired.
 */
export async function runStudy(
  doc: SimulationDocument,
  cad: CadDocument,
  cadContentHash: string,
  studyId: string,
  table: CadTopologyTable,
  env: RunEnvironment,
  /** R3j-4b: the other bodies' display tables; the kernel's is used for a body not given. */
  bodyTables?: ReadonlyMap<string, CadTopologyTable>,
): Promise<StudyRun> {
  const levels: RunLevel[] = [];
  let mapping: MappingRow[] = [];
  let fields: RunFields | undefined;
  const study = doc.studies.find((s) => s.id === studyId);
  /** CR5c: a stiffness test's result on the level just solved, as its `stiffness` metric. */
  const measureTest = () => {
    if (study?.kind !== 'linear-static' || !study.test || !fields) return;
    const r = stiffnessTestResult(doc, { studyId, mapping, fields });
    if (r && r.kind !== 'refused') levels[levels.length - 1]!.metrics.stiffness = r.stiffness;
  };
  const failed = (code: RunFailureCode, detail: string, level?: number): StudyRun => ({
    studyId,
    status: study
      ? studyStatus({ study, failure: `${code}: ${detail}`, checks: [], levels: [] })
      : { status: 'failed', reasons: [`${code}: ${detail}`], changes: {} },
    levels,
    mapping,
    failure: { code, detail, ...(level === undefined ? {} : { level }) },
    builds: env.builds,
  });
  const invalid = validateSimulation(doc);
  if (invalid.length) return failed('simulation-invalid', invalid.map((d) => d.code).join(', '));
  if (!study) return failed('study-missing', studyId);
  // R3j-4b: several bodies, or bonds, are solved together (linear static, in the browser).
  const bonded = !!(doc.bodies?.length || doc.bonds?.length || doc.spotWelds?.length);
  if (bonded && (study.kind === 'thermal' || study.kind === 'transient-thermal'))
    return failed('multi-body', 'a thermal study is solved for one body');
  if (bonded && study.kind === 'linear-static' && study.fatigue)
    return failed('multi-body', 'fatigue is computed for one solid body');
  if (bonded && env.remote && study.kind === 'linear-static' && !env.remote.solveBonded)
    return failed('host', `${env.remote.name} does not solve bonded bodies`);
  // R3j-4b: removals and local sizes are the source body's only; one on another body is refused
  // rather than resolved on the source body's table.
  const elsewhere = [
    ...doc.preparation.removeFaces.map((t, i) => ({ t, path: `$.preparation.removeFaces[${i}]` })),
    ...doc.mesh.local.map((l, i) => ({ t: l.target, path: `$.mesh.local[${i}]` })),
  ].filter(({ t }) => t.body !== undefined && t.body !== doc.source.bodyId);
  if (elsewhere.length)
    return failed(
      'target-unresolved',
      `${elsewhere.map((x) => `${x.path} (body ${x.t.body})`).join(', ')}: removals and local sizes apply to the source body only`,
    );
  const source = checkSimulationSource(doc, cad);
  if (cadContentHash !== doc.source.contentHash)
    return failed('source', 'the CAD version is not the document source');
  if (source.length) return failed('source', source.map((d) => d.code).join(', '));
  // VS4b: a wind-tunnel study takes the bodies' outside only: no material, mesh or condition.
  if (study.kind === 'aero') return runAeroStudy(doc, cad, study, env, failed);
  // VS7c: a crash study runs the bodies' shells on the explicit solver, in the browser or (VS8a)
  // on a Host that runs them.
  const crash = study.kind === 'crash' ? study : undefined;
  if (crash && env.remote && !env.remote.solveCrash)
    return failed('host', `${env.remote.name} does not run crash studies`);
  // VS9b: a seal study measures the bodies' shape: no material, mesh or condition.
  if (study.kind === 'seal') return runSealStudy(doc, cad, study, env, failed);
  // VS10b: a shower measures the seals, then runs water over the bodies.
  if (study.kind === 'shower') return runShowerStudy(doc, cad, study, env, failed);
  const material = doc.materials.find((m) => m.id === doc.materialId);
  if (!material) return failed('material-missing', 'no material on the body');
  const others = (doc.bodies ?? []).map((b) => ({
    ...b,
    material: doc.materials.find((m) => m.id === b.materialId),
  }));
  const unmade = others.filter((b) => !b.material);
  if (unmade.length)
    return failed('material-missing', `no material on ${unmade.map((b) => b.bodyId).join(', ')}`);

  // Explicit removals and local face sizes resolve on the body's table (F1), never by nearness.
  const resolveFace = (ref: Parameters<typeof resolveTopologyRef>[1], path: string) => {
    const r = resolveTopologyRef(table, ref);
    if (r.status !== 'resolved') throw new RunRefusal('target-unresolved', `${path}: ${r.status}`);
    return r.index;
  };
  let removeFaces: number[];
  /** The face each of `doc.mesh.local` sizes, in its order. */
  let localFaces: number[];
  try {
    removeFaces = doc.preparation.removeFaces.map((t, i) => {
      if (t.kind !== 'face')
        throw new RunRefusal('target-unresolved', `$.preparation.removeFaces[${i}]: not a face`);
      return resolveFace(t.ref, `$.preparation.removeFaces[${i}]`);
    });
    localFaces = doc.mesh.local.map((l, i) => {
      // The kernel sizes faces only; an edge's local size is not applied (out of scope).
      if (l.target.kind !== 'face')
        throw new RunRefusal('target-unresolved', `$.mesh.local[${i}]: edge sizes are not applied`);
      return resolveFace(l.target.ref, `$.mesh.local[${i}]`);
    });
  } catch (e) {
    if (e instanceof RunRefusal) return failed(e.code, e.message);
    throw e;
  }
  // CR5b: the taken spot weld rows' points, and a finer size on their flanges.
  const weldPoints = new Map<string, number[]>();
  /** CR5e-2: each welded body's weld points (x, y, z each), sized around them. */
  const weldAt = new Map<string, number[]>();
  if (doc.spotWelds?.length) {
    if (!env.spotWelds) return failed('spot-weld', 'spot weld points cannot be made here');
    const placed = await env.spotWelds(cad);
    const rows = new Map(placed.rows.map((r) => [r.id, r]));
    // Codex on #976: a body's table is the one given, else the evaluation's, so its welded
    // flanges are sized whether or not the caller gave the display tables.
    const tableOf = (bodyId: string) =>
      bodyId === doc.source.bodyId ? table : (bodyTables?.get(bodyId) ?? placed.tables.get(bodyId));
    const faceOf = (bodyId: string, ref: CadTopologyRef) => {
      const own = tableOf(bodyId);
      const at = own && resolveTopologyRef(own, ref);
      return at?.status === 'resolved' ? at.index : undefined;
    };
    for (const w of doc.spotWelds) {
      const row = rows.get(w.weldId);
      if (!row) return failed('spot-weld', `${w.id}: no spot weld row ${w.weldId} in the version`);
      if (row.status !== 'ok') return failed('spot-weld', `${w.id}: ${row.code}`);
      if (!row.points.length) return failed('spot-weld', `${w.id}: the row has no point`);
      // Codex on #976: the row must still join the faces the weld took (a version may give the
      // same row ID other flanges); otherwise it is taken again.
      const cadRow = cad.spotWelds?.find((r) => r.id === w.weldId);
      const same = (t: SimulationTarget, f: { bodyId: string; face: CadTopologyRef }) => {
        const bodyId = t.body ?? doc.source.bodyId;
        const mine = faceOf(bodyId, t.ref);
        return bodyId === f.bodyId && mine !== undefined && mine === faceOf(f.bodyId, f.face);
      };
      if (!cadRow || !same(w.follower[0]!, cadRow.flanges[0]) || !same(w.on[0]!, cadRow.flanges[1]))
        return failed(
          'spot-weld',
          `${w.id}: row ${w.weldId} of the version joins other faces than the weld took: take it again`,
        );
      weldPoints.set(w.id, row.points);
      for (const t of [...w.follower, ...w.on]) {
        const bodyId = t.body ?? doc.source.bodyId;
        weldAt.set(bodyId, [...(weldAt.get(bodyId) ?? []), ...row.points]);
      }
    }
  }
  /** A body's local face sizes at a level: the source's own (CR5e-2: welds size around points). */
  const bodyFaceSizes = (bodyId: string, settings: SimulationMeshSettings) =>
    bodyId === doc.source.bodyId ? levelFaceSizes(localFaces, settings) : [];
  /**
   * CR5e-2: the size around a body's weld points at a level: 10 mm or finer within the weld's
   * radius band, refined with the level as a local size is, growing to the body's size beyond it.
   */
  const bodyPointSizes = (bodyId: string, settings: SimulationMeshSettings) => {
    const points = weldAt.get(bodyId);
    // VS8c: a crash run's weld ties the nodes within its radius, or the nearest shell's: it needs
    // no finer mesh (F101's 1,543 points made 210,000 shells at 30 mm).
    if (!points?.length || study.kind === 'crash') return {};
    return {
      pointSizes: {
        points,
        radiusMm: spotWeldBandMm,
        maxEdgeMm: Math.min(settings.size, (spotWeldLocalSizeMm * settings.size) / doc.mesh.size),
      },
    };
  };
  const preparation = {
    removeHolesBelow: doc.preparation.removeHolesBelow,
    removeFilletsBelow: doc.preparation.removeFilletsBelow,
    removeFaces: [...new Set(removeFaces)].sort((a, b) => a - b),
  };
  const context = {
    versionId: doc.source.versionId,
    preparationHash: simulationPreparationHash(doc.preparation),
    kernelBuild: env.builds.kernel,
  };
  let seedImported = false;
  const settingsList = convergenceLevelSettings(doc.mesh, study.convergence.levels);
  // Steady thermal studies are solved in the browser only (A2); a modal one there on smaller
  // meshes. VS11d-3: a transient one on a Host that solves them, without radiation between faces.
  if (env.remote && study.kind === 'thermal')
    return failed('host', `a ${study.kind} study is solved in the browser, not on a compute Host`);
  if (env.remote && study.kind === 'transient-thermal') {
    if (!env.remote.solveTransient)
      return failed('host', `${env.remote.name} does not solve transient heat`);
    if (study.loadIds.some((id) => doc.loads.find((l) => l.id === id)?.kind === 'enclosure'))
      return failed(
        'host',
        'radiation between faces is solved in the browser, not on a compute Host',
      );
    if (study.transient.theta !== 1)
      return failed('host', `${env.remote.name} steps backward Euler: θ must be 1`);
  }
  // CR5e: a sheet body is a shell on itself, at the document's thickness (`checkSimulationSource`
  // refuses one without).
  const sheetMm = (bodyId: string) =>
    cad.bodies.find((b) => b.id === bodyId)?.kind === 'sheet'
      ? doc.sheets?.find((t) => t.bodyId === bodyId)?.thicknessMm
      : undefined;
  const sheetRequest = (bodyId: string) => {
    const t = sheetMm(bodyId);
    return t === undefined ? {} : { sheetThicknessMm: t };
  };
  const sourceSheet = sheetMm(doc.source.bodyId) !== undefined;
  if (
    (study.kind === 'thermal' || study.kind === 'transient-thermal') &&
    (sourceSheet || others.some((b) => sheetMm(b.bodyId) !== undefined))
  )
    return failed('source', 'a sheet body is solved as a shell, which a thermal study is not');
  // R3i-4: shells too (A3-U3).
  const shell =
    !!crash ||
    (study.kind !== 'thermal' &&
      study.kind !== 'transient-thermal' &&
      study.kind !== 'crash' &&
      (study.idealisation === 'shell' || sourceSheet));
  // #447: these levels carry no stress peak, so judgement 2 holds the result under that name.
  const unsupported = unsupportedJudgement(doc, study, shell);
  // VS13: fatigue is computed on solids; a sheet body is a shell without saying so (Codex on #1283).
  if (shell && study.kind === 'linear-static' && study.fatigue)
    return failed(
      'source',
      'a sheet body is solved as a shell: fatigue is computed on solids only',
    );
  // R3j-5c: a modal study on a Host that solves its kind of model.
  if (
    env.remote &&
    study.kind === 'modal' &&
    !(bonded
      ? env.remote.solveBondedModal
      : shell
        ? env.remote.solveShellModal
        : env.remote.solveModal)
  )
    return failed(
      'host',
      `${env.remote.name} does not solve modal studies of ${bonded ? 'bonded bodies' : shell ? 'shells' : 'solids'}`,
    );
  // Bonded bodies go through `solveBonded` alone, shells among them.
  if (env.remote && shell && !bonded && study.kind === 'linear-static' && !env.remote.solveShell)
    return failed('host', `${env.remote.name} does not solve shells`);
  if (study.kind === 'thermal' && !(material.conductivity !== undefined))
    return failed('material-missing', `${material.name} has no thermal conductivity`);
  const limits =
    // VS8a: a crash on the Host within its crash jobs' sizes.
    (crash && env.remote
      ? { nodes: crashJobLimits.nodes, elements: crashJobLimits.shells }
      : env.remote?.limits) ??
    (study.kind === 'modal'
      ? {
          nodes: simulationLimits.browserModalNodes,
          elements: simulationLimits.browserModalElements,
        }
      : { nodes: simulationLimits.browserNodes, elements: simulationLimits.browserElements });
  const loads = study.loadIds.map((id) => doc.loads.find((l) => l.id === id)!);
  const constraints = study.constraintIds.map((id) => doc.constraints.find((c) => c.id === id)!);

  let peakFace = -1;
  let conditioned: ReturnType<typeof conditionFacets> | undefined;
  // #395: judgement 2 refines the face under the stress peak on every next level.
  const judgement = convergenceJudgement(study);
  const refinePeak = !!doc.mesh.refinePeak || (judgement === 2 && study.kind === 'linear-static');
  let unsolved: string | undefined;
  for (let level = 0; level < settingsList.length; level++) {
    const settings = settingsList[level]!;
    const step = (s: RunProgress['step']) =>
      env.checkpoint?.({
        level,
        levels: settingsList.length,
        step: s,
        ...(s === 'solve' && env.remote ? { on: env.remote.name } : {}),
      });
    if (bonded || crash) {
      const request = {
        deflectionMm: runDeflectionMm(settings.minSize),
        clampDeflection: true,
        maxEdgeMm: settings.size,
      };
      const idealisation = (bodyId: string, own?: 'solid' | 'shell') =>
        sheetMm(bodyId) !== undefined || crash
          ? 'shell'
          : (own ??
            (study.kind !== 'thermal' &&
            study.kind !== 'transient-thermal' &&
            study.kind !== 'crash'
              ? study.idealisation
              : undefined) ??
            'solid');
      const remote = env.remote;
      const progress = (time: number, endTime: number) =>
        env.checkpoint?.({
          level,
          levels: settingsList.length,
          step: 'solve',
          ...(remote ? { on: remote.name } : {}),
          crash: { time, endTime },
        });
      let out: Awaited<ReturnType<typeof runBondedLevel>>;
      try {
        out = await runBondedLevel({
          doc,
          cad,
          kind: study.kind === 'modal' ? 'modal' : crash ? 'crash' : 'linear-static',
          modes: study.kind === 'modal' ? study.modes : 0,
          ...(crash
            ? {
                crash: {
                  settings: crash.crash,
                  progress,
                  // VS8a: on the Host, its solved time is the progress.
                  ...(remote?.solveCrash
                    ? {
                        solve: (model: ExplicitModel, settings: ExplicitSettings) =>
                          remote.solveCrash!(model, settings, progress),
                      }
                    : {}),
                },
              }
            : {}),
          bodies: [
            {
              bodyId: doc.source.bodyId,
              material,
              idealisation: idealisation(doc.source.bodyId),
              table,
              request: {
                ...request,
                bodyId: doc.source.bodyId,
                ...sheetRequest(doc.source.bodyId),
                faceSizes: bodyFaceSizes(doc.source.bodyId, settings),
                ...bodyPointSizes(doc.source.bodyId, settings),
                preparation,
              },
            },
            ...others.map((b) => ({
              bodyId: b.bodyId,
              material: b.material!,
              idealisation: idealisation(b.bodyId, b.idealisation),
              ...(bodyTables?.has(b.bodyId) ? { table: bodyTables.get(b.bodyId)! } : {}),
              request: {
                ...request,
                bodyId: b.bodyId,
                ...sheetRequest(b.bodyId),
                // Removals and local sizes are the source body's; the thresholds apply to every
                // body, and every body is sized around its weld points (CR5b, CR5e-2).
                faceSizes: bodyFaceSizes(b.bodyId, settings),
                ...bodyPointSizes(b.bodyId, settings),
                preparation: { ...preparation, removeFaces: [] },
              },
            })),
          ],
          solver: study.solver,
          loads,
          constraints,
          weldPoints,
          settings,
          limits,
          // A crash's Host run is its own (`solve` above): no CalculiX wedges.
          ...(remote && !crash
            ? { remote: levelRemote(remote, remote.solveBonded, remote.solveBondedModal) }
            : {}),
          context,
          surface: env.surface,
          mesh: env.mesh,
          sameTable,
          surfaceVolume,
          step,
        });
      } catch (e) {
        if (e instanceof RunRefusal) return failed(e.code, e.message, level);
        throw e;
      }
      mapping = out.mapping;
      if ('failure' in out) return failed(out.failure.code, out.failure.detail, level);
      levels.push({
        settings,
        nodes: out.nodes,
        elements: out.elements,
        metrics: out.metrics,
        checks: out.checks,
        ...(out.jointAudit ? { jointAudit: out.jointAudit } : {}),
      });
      fields = out.fields;
      measureTest();
      continue;
    }
    if (shell) {
      const remote = env.remote;
      let out: Awaited<ReturnType<typeof runShellLevel>>;
      try {
        out = await runShellLevel({
          doc,
          cad,
          table,
          kind: study.kind === 'modal' ? 'modal' : 'linear-static',
          modes: study.kind === 'modal' ? study.modes : 0,
          solver: study.solver,
          material,
          loads,
          constraints,
          settings,
          request: {
            bodyId: doc.source.bodyId,
            deflectionMm: runDeflectionMm(settings.minSize),
            clampDeflection: true,
            maxEdgeMm: settings.size,
            faceSizes: levelFaceSizes(localFaces, settings),
            preparation,
            ...sheetRequest(doc.source.bodyId),
          },
          limits,
          ...(remote
            ? { remote: levelRemote(remote, remote.solveShell, remote.solveShellModal) }
            : {}),
          context,
          surface: env.surface,
          sameTable,
          step,
        });
      } catch (e) {
        // The Host's own failures (`remote.solveShell` throws them as for a solid).
        if (e instanceof RunRefusal) return failed(e.code, e.message, level);
        throw e;
      }
      mapping = out.mapping;
      if ('failure' in out) return failed(out.failure.code, out.failure.detail, level);
      levels.push({
        settings,
        nodes: out.nodes,
        elements: out.elements,
        metrics: out.metrics,
        checks: out.checks,
      });
      fields = out.fields;
      measureTest();
      continue;
    }
    await step('surface');
    if (env.independent) {
      conditioned = undefined;
      seedImported = false;
    }
    const focus = refinePeak ? levels.at(-1)?.trace : undefined;
    const faceSizes = levelFaceSizes(localFaces, settings);
    const localFace = (face: number) =>
      levelFaceSizes(localFaces, settings).some((s) => s.face === face);
    if (focus && !conditioned && peakFace >= 0 && !faceSizes.some((s) => s.face === peakFace))
      faceSizes.push({
        face: peakFace,
        maxEdgeMm: peakFaceSize(settings, focus[3]!, judgement),
      });
    const surfaceRequest = {
      bodyId: doc.source.bodyId,
      deflectionMm: runDeflectionMm(settings.minSize),
      clampDeflection: true,
      maxEdgeMm: settings.size,
      minEdgeMm: settings.minSize,
      faceSizes,
      preparation,
    };
    const seededRequest = { ...surfaceRequest, seedFaces: true, angularDeflectionRad: 1.3 };
    const result = await env.surface(cad, seedImported ? seededRequest : surfaceRequest);
    if (!('surface' in result)) return failed('surface', result.code, level);
    let surface = result.surface;
    if (!sameTable(surface.bodyTopology, table))
      return failed('table-mismatch', 'the kernel evaluated another body table', level);

    // Before meshing: even regular tetrahedra of the global size would be over the limit (local
    // sizes and grading only refine, so this is a lower bound), so Netgen is not left to fill
    // the solid for minutes only to be refused afterwards.
    const estimate = Math.ceil(surfaceVolume(surface) / ((settings.size ** 3 * Math.SQRT2) / 12));
    if (estimate > limits.elements) {
      if (judgement === 2 && level > 0 && study.kind === 'linear-static') {
        unsolved = `mesh-too-large: level ${level + 1} would have at least ${estimate} elements (limit ${limits.elements})`;
        break;
      }
      return failed('mesh-too-large', `at least ${estimate} elements expected`, level);
    }

    await step('mesh');
    let report: MeshReport;
    let exact: MeshReport | undefined;
    try {
      const sizing: MesherSettings = {
        type: 'tet10',
        size: settings.size,
        minSize: settings.minSize,
        grading: settings.grading,
      };
      const useReference =
        !env.independent &&
        doc.mesh.facetToleranceMm === 0 &&
        env.reference &&
        study.kind === 'linear-static' &&
        !doc.mesh.local.length &&
        !preparation.removeFaces.length &&
        !preparation.removeHolesBelow &&
        !preparation.removeFilletsBelow &&
        !doc.masses?.length &&
        !doc.overrides?.length;
      if (useReference && env.reference) {
        const body = cad.bodies.find((b) => b.id === doc.source.bodyId);
        const placed = cad.features.find((f) => f.id === body?.resultFeatureId);
        const facet =
          placed?.type === 'transform'
            ? cad.features.find((f) => f.id === placed.inputFeatureIds[0])
            : undefined;
        if (
          facet?.type === 'facetSolid' &&
          !facet.args.fit &&
          JSON.stringify(facet.args.vertices) === JSON.stringify(env.reference.shell.vertices)
        ) {
          const present = new Set(surface.faces);
          const rows = buildMapping(
            doc,
            table,
            surface.history,
            { faces: (t) => present.has(t), edges: () => false },
            context,
          );
          if (
            !mappingReady(rows) ||
            rows.some((row) => row.kind !== 'face' || !row.analysis.length)
          )
            return failed('mapping', 'reference requires resolved faces', level);
          exact = referenceReport(
            env.reference,
            level,
            surface,
            facet.args,
            new Set(rows.flatMap((r) => r.analysis)),
          );
          if (level && exact.mesh.elements.length / 10 <= levels[level - 1].elements)
            return failed('mesh-quality', 'reference refinement stalled', level);
        }
      }
      let original = conditioned ? undefined : (exact ?? env.mesh(surface, sizing));
      if (original && !exact) {
        original = meshWithinShapeLimits(
          original,
          (retry) => env.mesh(surface, meshRetrySettings(sizing, retry)),
          meshRetries.slice(0, meshOptimizeRetries),
        );
      }
      // Long fillet strips can turn a dense fan of boundary points into slivers.
      // Rebuild the surface on the same BRep and retain the chord and size limits.
      if (
        !seedImported &&
        !exact &&
        original &&
        study.kind === 'linear-static' &&
        cad.assets.length
      ) {
        const body = cad.bodies.find((b) => b.id === doc.source.bodyId);
        const placed = cad.features.find((f) => f.id === body?.resultFeatureId);
        const imported =
          placed?.type === 'transform' &&
          cad.features.some((f) => f.id === placed.inputFeatureIds[0] && f.type === 'imported');
        if (imported && meshShapeQuality(original.mesh).below.length) {
          const retry = await env.surface(cad, seededRequest);
          if ('surface' in retry && sameTable(retry.surface.bodyTopology, table)) {
            surface = retry.surface;
            original = env.mesh(surface, sizing);
            seedImported = true;
          }
        }
      }
      if (
        !conditioned &&
        (level === 0 || env.independent) &&
        study.kind === 'linear-static' &&
        doc.mesh.facetToleranceMm !== undefined &&
        !doc.mesh.local.length &&
        !preparation.removeFaces.length &&
        !preparation.removeHolesBelow &&
        !preparation.removeFilletsBelow &&
        !doc.masses?.length &&
        !doc.overrides?.length &&
        !exact &&
        original &&
        meshShapeQuality(original.mesh).below.length
      ) {
        // Only a direct, unmodified facet feature can be matched back to every CAD triangle.
        const body = cad.bodies.find((b) => b.id === doc.source.bodyId);
        const placed = cad.features.find((f) => f.id === body?.resultFeatureId);
        const feature =
          placed?.type === 'transform'
            ? cad.features.find((f) => f.id === placed.inputFeatureIds[0])
            : undefined;
        if (feature?.type === 'facetSolid' && !feature.args.fit) {
          const present = new Set(surface.faces);
          const rows = buildMapping(
            doc,
            table,
            surface.history,
            { faces: (t) => present.has(t), edges: () => false },
            context,
          );
          if (
            !mappingReady(rows) ||
            rows.some((row) => row.kind !== 'face' || !row.analysis.length)
          )
            return failed('mapping', 'facet remeshing requires resolved surface targets', level);
          try {
            conditioned = conditionFacets(
              surface,
              feature.args,
              new Set(rows.flatMap((r) => r.analysis)),
              doc.mesh.facetToleranceMm,
              sizing,
              (s, h) => env.mesh(s, h),
            );
          } catch (e) {
            return failed('mesh-quality', 'facet remesh: ' + (e as Error).message, level);
          }
        }
      }
      if (!conditioned && original && !exact && !meshPassesShapeLimits(original)) {
        // #343: more passes did not help and nothing above took the mesh over. The same sizes
        // with a slower growth are tried on this surface.
        const here = surface;
        original = meshWithinShapeLimits(
          original,
          (retry) => env.mesh(here, meshRetrySettings(sizing, retry)),
          meshRetries.slice(meshOptimizeRetries),
        );
        // Every mesh on this surface failed. The surface is asked for once more, with the graded
        // splitting leaving edges that are barely over their size (on a hole's wall that
        // splitting alone puts a point beside the cylinder's seam, and the flat triangle there
        // makes flat elements whatever the volume mesher does). Used only if its mesh passes.
        if (!meshPassesShapeLimits(original) && surfaceRequest.minEdgeMm !== undefined) {
          const even = await env.surface(cad, {
            ...(seedImported ? seededRequest : surfaceRequest),
            gradedSlack: surfaceRetryGradedSlack,
          });
          if ('surface' in even && sameTable(even.surface.bodyTopology, table)) {
            const evenSurface = even.surface;
            let remade: MeshReport | undefined;
            try {
              remade = meshWithinShapeLimits(env.mesh(evenSurface, sizing), (retry) =>
                env.mesh(evenSurface, meshRetrySettings(sizing, retry)),
              );
            } catch {
              // The first surface's mesh stays, and the run stops on it.
            }
            if (remade && meshPassesShapeLimits(remade)) {
              surface = evenSurface;
              original = remade;
            }
          }
        }
        // #420: still failing. The surface is asked for once more with its narrow faces (a blend
        // strip between two walls) meshed in rows across and the size spread from them through
        // space; the stress peak then takes its size around the point, not over its whole face
        // (a wide face at the peak's size crowds the faces behind it). Used only if its mesh
        // passes.
        if (!meshPassesShapeLimits(original) && surfaceRequest.minEdgeMm !== undefined) {
          const peakAt = faceSizes.find((s) => s.face === peakFace && focus && !localFace(s.face));
          const rows = await env.surface(cad, {
            ...surfaceRequest,
            ...(peakAt && focus
              ? {
                  faceSizes: faceSizes.filter((s) => s !== peakAt),
                  pointSizes: {
                    points: [focus[0]!, focus[1]!, focus[2]!],
                    radiusMm: narrowRetryPeakRadius * focus[3]!,
                    maxEdgeMm: peakAt.maxEdgeMm,
                  },
                }
              : {}),
            narrowFaces: true,
            angularDeflectionRad: seededRequest.angularDeflectionRad,
          });
          if ('surface' in rows && sameTable(rows.surface.bodyTopology, table)) {
            const rowSurface = rows.surface;
            let remade: MeshReport | undefined;
            try {
              remade = meshWithinShapeLimits(env.mesh(rowSurface, sizing), (retry) =>
                env.mesh(rowSurface, meshRetrySettings(sizing, retry)),
              );
            } catch {
              // The first surface's mesh stays, and the run stops on it.
            }
            if (remade && meshPassesShapeLimits(remade)) {
              surface = rowSurface;
              original = remade;
            }
          }
        }
      }
      if (conditioned) {
        // The original facets can already be much smaller than the requested global size.
        // Refine the same approximation at each level instead of moving the boundary again.
        const limit =
          level === 0 || env.independent
            ? settings.size
            : Math.min(settings.size, (conditioned.longest * settings.size) / doc.mesh.size);
        report = refineFacets(conditioned, limit, limits.elements, focus);
        if (level && report.mesh.elements.length / 10 <= levels[level - 1].elements)
          return failed('mesh-quality', 'no admissible refinement of facet mesh', level);
      } else report = original!;
    } catch (e) {
      // Judgement 2 (#395): the facet refinement's own limit holds the levels solved so far too.
      if (
        e instanceof Error &&
        e.message === 'facet-mesh-limit' &&
        judgement === 2 &&
        level > 0 &&
        study.kind === 'linear-static'
      ) {
        unsolved = `mesh-too-large: level ${level + 1} is over ${limits.elements} elements`;
        break;
      }
      return failed('mesh', e instanceof Error ? e.message : String(e), level);
    }
    const mesh = report.mesh;
    const nodes = mesh.nodes.length / 3;
    const elements = mesh.elements.length / 10;
    if (nodes > limits.nodes || elements > limits.elements) {
      // Judgement 2 (#395): the levels solved so far stay a result, held for the missing level.
      if (judgement === 2 && level > 0 && study.kind === 'linear-static') {
        unsolved = `mesh-too-large: level ${level + 1} has ${nodes} nodes, ${elements} elements (limit ${limits.nodes} nodes, ${limits.elements} elements)`;
        break;
      }
      return failed('mesh-too-large', `${nodes} nodes, ${elements} elements`, level);
    }
    // VS13: the fatigue's work, nodes × history points, before the solve (Codex on #1283).
    if (
      study.kind === 'linear-static' &&
      study.fatigue &&
      nodes * study.fatigue.history.length > fatigueLimits.work
    )
      return failed(
        'mesh-too-large',
        `fatigue: ${nodes} nodes × ${study.fatigue.history.length} history points is over ${fatigueLimits.work}`,
        level,
      );
    // Element shape (docs/cad/r3-analysis.md, meshingと品質): one element below the limits stops
    // the run; curved tet10s are also judged by their Jacobian (straightened below the minimum).
    const shape = meshShapeQuality(mesh);
    if (shape.below.length || !(report.minJacobian > 0)) {
      const badElements = qualityDiagnostics(mesh, surface, shape.below);
      const samples = badElements
        .slice(0, 5)
        .map(({ element, centre, shortestMm, longestMm, faces }) => ({
          element,
          centre,
          shortestMm,
          longestMm,
          adjacentFaces: faces.map((f) => f.face),
        }));
      const stopped = failed(
        'mesh-quality',
        `${shape.below.length} elements below radius ratio ${shapeQualityMin.radiusRatio} or ` +
          `dihedral ${shapeQualityMin.dihedralDeg}°; min Jacobian ratio ${report.minJacobian}, radius ${shape.minRadiusRatio}, angle ${shape.minDihedralDeg}, volume ${femVolume(mesh)}, facet adjustment ${conditioned?.deviation ?? 0} mm; planar flips ${conditioned?.swaps.length ?? 0}; examples ${JSON.stringify(samples)}`,
        level,
      );
      stopped.failure!.badElements = badElements;
      return stopped;
    }
    await step('mapping');
    const facesMeshed = new Set(mesh.boundary.tags);
    mapping = buildMapping(
      doc,
      table,
      surface.history,
      {
        faces: (tag) => facesMeshed.has(tag),
        edges: (e) => e < mesh.shapeEdges && mesh.edges.offsets[e + 1]! > mesh.edges.offsets[e]!,
      },
      context,
    );
    if (!mappingReady(mapping)) {
      const open = mapping.filter((r) => r.status !== 'resolved');
      return failed(
        'mapping',
        open.map((r) => `${r.path}: ${r.status} (${r.reason ?? r.stage})`).join('; '),
        level,
      );
    }
    const of = (owner: string, kind: 'face' | 'edge') =>
      [
        ...new Set(
          mapping.filter((r) => r.owner === owner && r.kind === kind).flatMap((r) => r.analysis),
        ),
      ].sort((a, b) => a - b);
    const { faceAreas } = surface.measures;

    if (study.kind === 'transient-thermal') {
      await step('solve');
      const remote = env.remote;
      let out: Awaited<ReturnType<typeof runTransientLevel>>;
      try {
        out = await runTransientLevel({
          mesh,
          study,
          material,
          loads,
          constraints,
          of,
          measures: surface.measures,
          areaTolerance: loadApplicationTolerance.area,
          ...(remote?.solveTransient
            ? {
                remote: {
                  name: remote.name,
                  solveTransient: remote.solveTransient,
                  solve: remote.solve,
                  residual: remote.transientResidual ?? 2e-3,
                  balance: remote.transientBalance ?? 1e-4,
                },
              }
            : {}),
        });
      } catch (e) {
        if (e instanceof RunRefusal) return failed(e.code, e.message, level);
        throw e;
      }
      if ('failure' in out) return failed(out.failure.code, out.failure.detail, level);
      await step('checks');
      levels.push({
        settings,
        nodes,
        elements,
        metrics: out.metrics,
        checks: [
          { name: 'mapping', pass: true, detail: `${mapping.length} targets resolved` },
          out.checks[0]!,
          {
            name: 'quality',
            pass: report.minJacobian >= curvedJacobianMin,
            detail:
              `min radius ratio ${shape.minRadiusRatio}, min dihedral ${shape.minDihedralDeg}°, ` +
              `min Jacobian ratio ${report.minJacobian}, ${report.straightened} mid nodes straightened`,
          },
          ...out.checks.slice(1),
        ],
      });
      fields = out.fields;
      continue;
    }

    if (study.kind === 'thermal') {
      const conditions = [
        ...constraints.map((c): ThermalCondition => {
          if (c.kind !== 'temperature') throw new Error('a thermal study holds temperatures only');
          return {
            kind: 'temperature',
            faces: of(c.id, 'face'),
            edges: of(c.id, 'edge'),
            temperature: c.temperature,
          };
        }),
        ...loads.map((l): ThermalCondition => {
          const faces = of(l.id, 'face');
          if (l.kind === 'heat-flux') return { kind: 'heat-flux', faces, flux: l.flux };
          if (l.kind === 'convection')
            return {
              kind: 'convection',
              faces,
              coefficient: l.coefficient,
              ambient: l.ambient,
            };
          throw new Error('a thermal study takes heat fluxes and convections only');
        }),
      ];
      await step('solve');
      let t: ThermalResult;
      try {
        t = solveThermal({
          mesh,
          material: { conductivity: material.conductivity! },
          conditions,
          solver: study.solver,
        });
      } catch (e) {
        if (e instanceof ElasticError) return failed('solve', `${e.problem}: ${e.detail}`, level);
        throw e;
      }
      await step('checks');
      // Each face condition's mesh area against the shape's; each temperature holds a node.
      const items = [...constraints, ...loads];
      const bad = items.flatMap((item, i) => {
        const c = t.conditionChecks[i]!;
        if (item.kind === 'temperature')
          return t.constrainedNodes[i] ? [] : [`${item.id} holds no node`];
        const area = of(item.id, 'face').reduce((s, f) => s + faceAreas[f]!, 0);
        const change = Math.abs(c.measure - area) / Math.max(area, 1e-300);
        return change <= loadApplicationTolerance.area
          ? []
          : [`${item.id} area: ${c.measure} mm² for ${area} mm²`];
      });
      const heatIn = items.map((item, i) => `${item.id} ${t.conditionChecks[i]!.heat} mW`);
      let maxT = -Infinity;
      let maxQ = 0;
      let maxAbsT = 0;
      const lo = [Infinity, Infinity, Infinity];
      const hi = [-Infinity, -Infinity, -Infinity];
      for (let p = 0; p < nodes; p++) {
        maxT = Math.max(maxT, t.temperature[p]!);
        maxQ = Math.max(maxQ, t.fluxMagnitude[p]!);
        maxAbsT = Math.max(maxAbsT, Math.abs(t.temperature[p]!));
        for (let d = 0; d < 3; d++) {
          lo[d] = Math.min(lo[d]!, mesh.nodes[3 * p + d]!);
          hi[d] = Math.max(hi[d]!, mesh.nodes[3 * p + d]!);
        }
      }
      const balance = Math.abs(t.balance);
      const roundoff = {
        conductivity: material.conductivity!,
        diagonal: Math.hypot(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!),
        maxAbsTemperature: maxAbsT,
      };
      const balanced = thermalBalancePasses(balance, t.heatScale, roundoff);
      maxQ = thermalFluxMetric(maxQ, roundoff);
      levels.push({
        settings,
        nodes,
        elements,
        metrics: { 'max-temperature': maxT, 'max-heat-flux': maxQ },
        checks: [
          { name: 'mapping', pass: true, detail: `${mapping.length} targets resolved` },
          {
            name: 'load',
            pass: bad.length === 0,
            detail: bad.length ? bad.join('; ') : `${items.length} conditions applied`,
          },
          {
            name: 'quality',
            pass: report.minJacobian >= curvedJacobianMin,
            detail:
              `min radius ratio ${shape.minRadiusRatio}, min dihedral ${shape.minDihedralDeg}°, ` +
              `min Jacobian ratio ${report.minJacobian}, ${report.straightened} mid nodes straightened`,
          },
          {
            name: 'solver',
            pass: t.converged,
            detail: `${t.iterations} iterations, residual ${t.residual}`,
          },
          {
            name: 'equilibrium',
            pass: balanced,
            detail: `heat balance ${balance} mW of ${t.heatScale} mW (${heatIn.join(', ')})`,
          },
        ],
      });
      fields = {
        kind: 'thermal',
        mesh,
        temperature: t.temperature,
        flux: t.flux,
        fluxMagnitude: t.fluxMagnitude,
      };
      continue;
    }

    let elasticLoads: ElasticLoad[];
    let elasticConstraints: ElasticConstraint[];
    let masses: AddedMass[];
    try {
      ({ loads: elasticLoads, constraints: elasticConstraints } = solidConditions(
        loads,
        constraints,
        of,
        surface.measures,
      ));
      masses = addedMasses(doc.masses ?? [], of);
    } catch (e) {
      if (e instanceof ConditionRefusal) return failed(e.code, e.message, level);
      throw e;
    }

    if (study.kind === 'modal') {
      await step('solve');
      let modal: ModalResult;
      const modalInput: ModalInput = {
        mesh,
        material,
        constraints: elasticConstraints,
        masses,
        modes: study.modes,
        solver: study.solver,
      };
      try {
        modal = env.remote?.solveModal
          ? await env.remote.solveModal(modalInput)
          : solveModal(modalInput);
      } catch (e) {
        if (e instanceof RunRefusal) return failed(e.code, e.message, level);
        if (e instanceof ElasticError)
          return failed(
            'solve',
            `${e.problem}: ${e.detail}${e.modes.length ? ` (${e.modes.join(', ')})` : ''}`,
            level,
          );
        throw e;
      }
      await step('checks');
      // The mesh's mass against the analysis shape's (its volume × ρ), and every constraint
      // holding a node.
      const added = addedMassTotal(doc.masses ?? []);
      const shapeMass = surfaceVolume(surface) * material.density + added;
      const massChange = Math.abs(modal.mass - shapeMass) / Math.max(shapeMass, 1e-300);
      let k = 0;
      const empty = constraints.filter((c) => {
        const n = c.kind === 'roller' ? of(c.id, 'face').length : 1;
        const total = modal.constrainedNodes.slice(k, k + n).reduce((t, x) => t + x, 0);
        k += n;
        return total === 0;
      });
      levels.push({
        settings,
        nodes,
        elements,
        metrics: { 'first-frequency': modal.modes[0]!.frequency },
        checks: [
          { name: 'mapping', pass: true, detail: `${mapping.length} targets resolved` },
          {
            name: 'mass',
            pass: massChange <= loadApplicationTolerance.area && !empty.length,
            detail:
              `mesh ${modal.mass} t for ${shapeMass} t` +
              (added ? ` (${added} t added)` : '') +
              (empty.length ? `; ${empty.map((c) => c.id).join(', ')} hold no node` : ''),
          },
          {
            name: 'quality',
            pass: report.minJacobian >= curvedJacobianMin,
            detail:
              `min radius ratio ${shape.minRadiusRatio}, min dihedral ${shape.minDihedralDeg}°, ` +
              `min Jacobian ratio ${report.minJacobian}, ${report.straightened} mid nodes straightened`,
          },
          ...modalChecks(modal, env.remote && modalHost(env.remote)),
        ],
      });
      fields = {
        kind: 'modal',
        mesh,
        modes: modal.modes.map((m) => ({
          frequency: m.frequency,
          shape: m.shape,
          effectiveMass: m.effectiveMass,
        })),
      };
      continue;
    }

    await step('solve');
    let r: ElasticResult;
    const input: ElasticInput = {
      mesh,
      material,
      loads: elasticLoads,
      constraints: elasticConstraints,
      masses,
      solver: study.solver,
    };
    try {
      env.onStaticInput?.(input);
      r = env.remote ? await env.remote.solve(input) : solveElastic(input);
    } catch (e) {
      if (e instanceof RunRefusal) return failed(e.code, e.message, level);
      if (e instanceof ElasticError)
        return failed(
          'solve',
          `${e.problem}: ${e.detail}${e.modes.length ? ` (${e.modes.join(', ')})` : ''}`,
          level,
        );
      throw e;
    }

    await step('checks');
    const loadInput = solidLoadInput(loads, r.loadChecks, of, surface.measures);
    const held = solidHeld(constraints, r.constrainedNodes, of);
    const loadChecks = checkLoadApplication({ loads: loadInput, constraints: held });
    const eq = equilibriumCheck(r, env.remote?.equilibrium);
    let maxU = 0;
    let maxVm = 0;
    for (let n = 0; n < nodes; n++) {
      maxVm = Math.max(maxVm, r.vonMises[n]!);
      maxU = Math.max(
        maxU,
        Math.hypot(r.displacement[3 * n]!, r.displacement[3 * n + 1]!, r.displacement[3 * n + 2]!),
      );
    }
    const bad = loadChecks.filter((c) => !c.ok);
    const { trace, principalPoint } = stressPeaks(mesh, r.vonMises, r.stress, r.displacement);
    let nearest = Infinity;
    if (refinePeak)
      mesh.boundary.elements.forEach((e, i) => {
        for (let k = 0; k < 4; k++) {
          if (k === mesh.boundary.localFaces[i]) continue;
          const j = 3 * mesh.elements[10 * e + k];
          const distance = Math.hypot(
            mesh.nodes[j] - trace[0],
            mesh.nodes[j + 1] - trace[1],
            mesh.nodes[j + 2] - trace[2],
          );
          if (distance < nearest) {
            nearest = distance;
            peakFace = surface.history.faces.findIndex((f) =>
              f.images.includes(mesh.boundary.tags[i]),
            );
          }
        }
      });
    const sharp = nearestReentrant(surfaceShell(surface), [trace[0]!, trace[1]!, trace[2]!], 200);
    levels.push({
      trace,
      ...(sharp ? { peakEdge: { angleDeg: sharp.angleDeg, distanceMm: sharp.distanceMm } } : {}),
      boundaryAudit: {
        principalPoint,
        ...(exact && env.reference
          ? {
              principalEdge: nearestReentrant(env.reference.shell, [
                principalPoint[0],
                principalPoint[1],
                principalPoint[2],
              ]),
              misesEdge: nearestReentrant(env.reference.shell, [trace[0], trace[1], trace[2]]),
            }
          : {}),
        limit: doc.mesh.facetToleranceMm ?? 0,
        deviation: conditioned?.deviation ?? 0,
        worst: conditioned?.worst,
        fixedNodes: conditioned?.protectedCount,
        ...(exact && env.reference?.sourceHash ? { referenceHash: env.reference.sourceHash } : {}),
        volume: femVolume(mesh),
        radius: shape.minRadiusRatio,
        angle: shape.minDihedralDeg,
        targets: mapping
          .filter((m) => m.kind === 'face')
          .map((m) => ({ owner: m.owner, faces: m.analysis })),
      },
      settings,
      nodes,
      elements,
      metrics: {
        'max-displacement': maxU,
        'max-von-mises': maxVm,
        'reaction-force': Math.hypot(...r.reactionTotal),
      },
      checks: [
        { name: 'mapping', pass: true, detail: `${mapping.length} targets resolved` },
        {
          name: 'load',
          pass: bad.length === 0,
          detail: bad.length
            ? bad.map((c) => `${c.owner} ${c.quantity}: ${c.actual} for ${c.expected}`).join('; ')
            : `${loadChecks.length} checks`,
        },
        {
          name: 'quality',
          pass: report.minJacobian >= curvedJacobianMin,
          detail:
            (exact
              ? `constrained reference, plane error ${env.reference!.levels[level].planeErrorMm} mm, area error ${env.reference!.levels[level].areaErrorMm2} mm²; `
              : '') +
            (conditioned
              ? `facet remesh, deviation ${conditioned.deviation} mm, volume ${conditioned.target + conditioned.delta} mm³, `
              : '') +
            `min radius ratio ${shape.minRadiusRatio}, min dihedral ${shape.minDihedralDeg}°, ` +
            `min Jacobian ratio ${report.minJacobian}, ${report.straightened} mid nodes straightened`,
        },
        {
          name: 'solver',
          pass: r.converged,
          detail: env.remote
            ? `direct solve by ${env.builds.solver} on ${env.remote.name}`
            : `${r.iterations} iterations, residual ${r.residual}`,
        },
        { name: 'equilibrium', pass: eq.pass, detail: `${eq.imbalance} of ${eq.scale}` },
      ],
    });
    fields = {
      mesh,
      displacement: r.displacement,
      stress: r.stress,
      vonMises: r.vonMises,
      reaction: r.reaction,
    };
    // VS13: fatigue of this level's stresses under the study's history.
    if (study.kind === 'linear-static' && study.fatigue) {
      const f = study.fatigue;
      const life = fatigueField({
        cases: [r.stress],
        history: [f.history],
        sn: {
          reference: { amplitude: f.sn.amplitude, cycles: f.sn.cycles },
          slope: f.sn.slope,
          endurance: f.sn.endurance,
          ultimate: f.sn.ultimate,
        },
      });
      fields.fatigue = { damage: life.damage, life: life.life };
      const lv = levels.at(-1)!;
      lv.checks.push({
        name: 'fatigue',
        pass: true,
        detail:
          life.worst.damage > 0
            ? `worst node ${life.worst.node}: damage ${life.worst.damage} per pass, ${life.worst.life} passes`
            : 'no damage: every amplitude below the endurance limit',
      });
    }
    measureTest();
  }
  const last = levels[levels.length - 1]!;
  return {
    studyId,
    status: studyStatus({
      study,
      checks: study.kind === 'linear-static' ? levels.flatMap((l) => l.checks) : last.checks,
      levels: levels.map((l) => l.metrics),
      ...(study.kind === 'linear-static' && levels.some((l) => l.trace)
        ? { peaks: levels.map(peakSample) }
        : {}),
      ...(unsolved ? { unsolved } : {}),
      ...(unsupported ? { unsupported } : {}),
    }),
    levels,
    mapping,
    fields,
    builds: env.builds,
  };
}

/** Where a modal run went, for its checks. */
export const modalHost = (remote: NonNullable<RunEnvironment['remote']>): ModalHost => ({
  name: remote.name,
  ...(remote.orthogonality === undefined ? {} : { orthogonality: remote.orthogonality }),
});

/** A shell or bonded level's Host: its static and modal solvers, and what their checks allow. */
function levelRemote<S, M>(
  remote: NonNullable<RunEnvironment['remote']>,
  solve: S | undefined,
  solveModal: M | undefined,
): { name: string; solve?: S; solveModal?: M; equilibrium?: number; orthogonality?: number } {
  return {
    ...modalHost(remote),
    ...(solve ? { solve } : {}),
    ...(solveModal ? { solveModal } : {}),
    ...(remote.equilibrium === undefined ? {} : { equilibrium: remote.equilibrium }),
  };
}

/** A refusal a run step gives with its own code; `remote.solve` throws it for a Host failure. */
export class RunRefusal extends Error {
  constructor(
    readonly code: RunFailureCode,
    message: string,
  ) {
    super(message);
  }
}

/** The same body table: the same faces (areas) and edges (their faces), in the same order. */
function sameTable(a: CadTopologyTable, b: CadTopologyTable) {
  const close = (x: number, y: number) =>
    Math.abs(x - y) <= 1e-9 * Math.max(1, Math.abs(x), Math.abs(y));
  return (
    a.faces.length === b.faces.length &&
    a.edges.length === b.edges.length &&
    a.faces.every((f, i) => close(f.area, b.faces[i]!.area)) &&
    a.edges.every(
      (e, i) =>
        close(e.length, b.edges[i]!.length) &&
        e.faces.length === b.edges[i]!.faces.length &&
        e.faces.every((f, j) => f === b.edges[i]!.faces[j]),
    )
  );
}

/** A closed surface's enclosed volume (mm³), by the divergence theorem over its triangles. */
export function surfaceVolume(surface: Pick<CadAnalysisSurface, 'points' | 'triangles'>): number {
  const { points: p, triangles: t } = surface;
  // Relative to a point of the surface: far from the origin, world coordinates would cancel.
  const o = [p[0] ?? 0, p[1] ?? 0, p[2] ?? 0];
  const at = (n: number, d: number) => p[3 * n + d]! - o[d]!;
  let six = 0;
  for (let i = 0; i < t.length; i += 3) {
    const [a, b, c] = [t[i]!, t[i + 1]!, t[i + 2]!];
    six +=
      at(a, 0) * (at(b, 1) * at(c, 2) - at(b, 2) * at(c, 1)) -
      at(a, 1) * (at(b, 0) * at(c, 2) - at(b, 2) * at(c, 0)) +
      at(a, 2) * (at(b, 0) * at(c, 1) - at(b, 1) * at(c, 0));
  }
  return Math.abs(six) / 6;
}

/**
 * The kernel's face sizes for one level: `faces[i]` is the face `settings.local[i]` sizes (resolved
 * once on the body table), at that level's refined size; the smallest wins on a face named twice.
 */
/** CR5b: the element size (mm) around a spot weld at most, so a weld has nodes near it. */
export const spotWeldLocalSizeMm = 10;
/**
 * CR5e-2: how far (mm) from a weld point that size holds (the 3 mm tie radius and a margin);
 * beyond, the size grows by the distance. A whole welded panel was sized before (F29: Host 2.1M
 * nodes at 30 mm).
 */
export const spotWeldBandMm = 5;

export function levelFaceSizes(
  faces: readonly number[],
  settings: Pick<SimulationMeshSettings, 'local'>,
): { face: number; maxEdgeMm: number }[] {
  const sizes = new Map<number, number>();
  faces.forEach((face, i) =>
    sizes.set(face, Math.min(settings.local[i]!.size, sizes.get(face) ?? Infinity)),
  );
  return [...sizes].map(([face, maxEdgeMm]) => ({ face, maxEdgeMm }));
}

/**
 * VS4b: a wind-tunnel study, level by level. Each analysed body's closed analysis surface (the
 * source body and `doc.bodies`, without the preparation: the air sees the whole outside), the
 * `surface` check (closed, above the ground), then the flow: in the browser at the level's cell
 * (`aeroBrowserCellMm`), or on the Host (`remote.solveAero`) at the level's refinement
 * (`aeroHostLevel`). A level's nodes are its fluid cells (the background cells on the Host) and its elements the
 * surface's triangles. The study stays `reference` (VS4a).
 */
async function runAeroStudy(
  doc: SimulationDocument,
  cad: CadDocument,
  study: SimulationAeroStudy,
  env: RunEnvironment,
  refuse: (code: RunFailureCode, detail: string, level?: number) => StudyRun,
): Promise<StudyRun> {
  const levels: RunLevel[] = [];
  /** A refusal with the levels run before it. */
  const failed = (code: RunFailureCode, detail: string, level?: number) => ({
    ...refuse(code, detail, level),
    levels,
  });
  const remote = env.remote;
  if (remote && !remote.solveAero) return failed('host', `${remote.name} has no wind tunnel`);
  const count = study.convergence.levels;
  let fields: AeroRunFields | undefined;
  const bodyIds = [doc.source.bodyId, ...(doc.bodies ?? []).map((b) => b.bodyId)];
  for (let level = 0; level < count; level++) {
    const step = (s: RunProgress['step'], flow?: RunProgress['flow']) =>
      env.checkpoint?.({
        level,
        levels: count,
        step: s,
        ...(s === 'solve' && remote ? { on: remote.name } : {}),
        ...(flow ? { flow } : {}),
      });
    const hostLevel = aeroHostLevel(study, level, count);
    const cellMm = remote
      ? study.aero.host.baseMm / 2 ** hostLevel
      : aeroBrowserCellMm(study, level);
    await step('surface');
    const bodies: TriangleSurface[] = [];
    for (const bodyId of bodyIds) {
      const r = await env.surface(cad, {
        bodyId,
        deflectionMm: aeroDeflectionMm(cellMm),
        clampDeflection: true,
      });
      if (!('surface' in r)) return failed('surface', `${bodyId}: ${r.code}`, level);
      // VS12c: each triangle's face, so a Host's heat transfer maps onto the faces (VS-U9).
      bodies.push({
        positions: r.surface.points,
        triangles: r.surface.triangles,
        ...(r.surface.faces ? { faces: Int32Array.from(r.surface.faces) } : {}),
      });
    }
    let lowest = Infinity;
    try {
      for (const b of bodies) {
        checkSurface(b);
        for (let i = 2; i < b.positions.length; i += 3) lowest = Math.min(lowest, b.positions[i]!);
      }
    } catch (e) {
      if (e instanceof CfdError) return failed('surface', e.message, level);
      throw e;
    }
    if (lowest < 0)
      return failed(
        'surface',
        `the bodies reach ${round3(lowest)} mm below the ground (z = 0)`,
        level,
      );
    const shape = mergeSurfaces(bodies);
    const triangles = shape.triangles.length / 3;
    const surfaceCheck: RunCheck = {
      name: 'surface',
      pass: true,
      detail: `${bodies.length} closed bod${bodies.length === 1 ? 'y' : 'ies'}, ${triangles} triangles, lowest point ${round3(lowest)} mm above the ground`,
    };
    const frontal = frontalAreaMm2(shape, study.aero.yawDeg);
    if (!(frontal > 0) && study.aero.referenceAreaMm2 === null)
      return failed('surface', 'the bodies show no area to the wind: give a reference area', level);
    await step('solve');
    let flow: RunProgress['flow'];
    let out: AeroLevelResult;
    try {
      out = remote
        ? await runAeroHostLevel(shape, study, hostLevel, frontal, (job) => remote.solveAero!(job))
        : await runAeroBrowserLevel(bodies, study, cellMm, frontal, {
            ...(env.aero?.gpu ? { gpu: env.aero.gpu } : {}),
            onProgress: (p) => {
              flow = { step: p.step, steps: p.steps, cd: p.cd };
            },
            pause: async () => {
              await step('solve', flow);
            },
          });
    } catch (e) {
      if (e instanceof RunRefusal) return failed(e.code, e.message, level);
      if (e instanceof CfdError) return failed('solve', e.message, level);
      throw e;
    }
    // A flow that blew up has no coefficients: the run failed (Codex on #1182), not a result.
    const broke = out.checks.find((c) => !c.pass);
    if (broke) return failed('solve', `${broke.name}: ${broke.detail}`, level);
    await step('checks');
    fields = out.fields && {
      ...out.fields,
      faces: shape.faces ?? new Int32Array(shape.triangles.length / 3).fill(-1),
      bodies: { ids: bodyIds, triangles: Uint32Array.from(bodies, (b) => b.triangles.length / 3) },
    };
    levels.push({
      settings: { ...doc.mesh, size: out.cellMm, minSize: out.cellMm, local: [] },
      nodes: out.cells,
      elements: triangles,
      metrics: out.metrics,
      checks: [surfaceCheck, ...out.checks],
    });
  }
  const last = levels[levels.length - 1]!;
  return {
    studyId: study.id,
    status: studyStatus({ study, checks: last.checks, levels: levels.map((l) => l.metrics) }),
    levels,
    mapping: [],
    ...(fields ? { fields } : {}),
    builds: env.builds,
  };
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;
