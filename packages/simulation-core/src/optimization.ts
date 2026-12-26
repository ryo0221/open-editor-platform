import {
  applyCadOperation,
  cadContentHash,
  type CadCoordinator,
  type CadDocument,
  type CadOperation,
} from '@editor-platform/cad-core';
import type { SimulationDocument, SimulationRunRecord } from './model';
import { simulationContentHash, simulationInputHash, applySimulationOperation } from './operations';
import { createArtifact, commitVersion } from '@editor-platform/artifact-core';
import { convergenceLevelSettings, studyStatus, tracePeak } from './status';
import { checkSimulationSource } from './source';
import { validateSimulation } from './validation';

type Metric = 'max-displacement' | 'max-von-mises' | 'reaction-force';
type Version = { artifactId: string; versionId: string; contentHash: string };
export interface OptimizationBase {
  cad: CadDocument;
  analysis: SimulationDocument;
  analysisId: string;
  analysisVersion: string;
  /** Host-verified equal-volume mesh of the uncut design domain. */
  designMesh?: { contentHash: string; elements: number };
}
export interface OptimizationPlan {
  schemaVersion: 1;
  cad: Version;
  analysis: Version;
  studyId: string;
  minimize: Metric;
  limits: { metric: Metric; max: number }[];
  search:
    | {
        kind: 'pattern';
        seed: number;
        samples: number;
        rounds: number;
        variables: { parameterId: string; unit: 'mm'; min: number; max: number }[];
      }
    | {
        kind: 'binary';
        featureId: string;
        meshHash: string;
        elements: number;
        remove: number;
        regions: { toolId: string; elements: number[] }[];
      };
}
export type EvaluationFailure = 'infeasible' | 'unavailable' | 'retryable' | 'cancelled';
export type EvaluationReply =
  | { status: EvaluationFailure }
  | { status: 'success'; run: SimulationRunRecord };
export interface OptimizationRequest {
  values: number[];
  contentHash: string;
  cad: CadDocument;
  analysis: SimulationDocument;
  studyId: string;
}
export type OptimizationPoint = { values: number[]; contentHash: string } & EvaluationReply;
export interface OptimizationStudy extends OptimizationPlan {
  points: OptimizationPoint[];
}

function checkBase(plan: OptimizationPlan, base: OptimizationBase) {
  const { cad, analysis } = base;
  const source = analysis.source;
  const study = analysis.studies.find((s) => s.id === plan.studyId);
  if (
    plan.schemaVersion !== 1 ||
    source.artifactId !== plan.cad.artifactId ||
    source.versionId !== plan.cad.versionId ||
    source.contentHash !== plan.cad.contentHash ||
    cadContentHash(cad) !== source.contentHash ||
    !base.analysisId ||
    !base.analysisVersion ||
    base.analysisId !== plan.analysis.artifactId ||
    base.analysisVersion !== plan.analysis.versionId ||
    simulationContentHash(analysis) !== plan.analysis.contentHash ||
    analysis.bodies?.length ||
    validateSimulation(analysis).length ||
    checkSimulationSource(analysis, cad).length
  )
    throw Error('optimization-base');
  if (
    study?.kind !== 'linear-static' ||
    study.convergence.levels < 2 ||
    ![plan.minimize, ...plan.limits.map((l) => l.metric)].every((m) =>
      study.convergence.metrics.includes(m),
    ) ||
    plan.limits.some((l) => !Number.isFinite(l.max))
  )
    throw Error('optimization-metrics');
  const s = plan.search;
  if (s.kind === 'pattern') {
    if (
      !Number.isSafeInteger(s.seed) ||
      !Number.isInteger(s.samples) ||
      s.samples < 1 ||
      s.samples > 256 ||
      !Number.isInteger(s.rounds) ||
      s.rounds < 0 ||
      s.rounds > 32 ||
      !s.variables.length ||
      s.variables.length > 8 ||
      new Set(s.variables.map((v) => v.parameterId)).size !== s.variables.length ||
      s.variables.some(
        (v) =>
          v.unit !== 'mm' ||
          !(v.min > 0 && v.min < v.max && Number.isFinite(v.max)) ||
          !cad.parameters.some(
            (p) => p.id === v.parameterId && p.type === 'length' && p.value !== undefined,
          ),
      )
    )
      throw Error('optimization-range');
  } else {
    const f = cad.features.find((x) => x.id === s.featureId);
    const seen = new Set<number>();
    const target = cad.bodies.find((b) => b.id === source.bodyId)!;
    const ancestors = new Set([target.resultFeatureId]);
    for (const feature of [...cad.features].reverse()) {
      if (ancestors.has(feature.id)) for (const id of feature.inputFeatureIds) ancestors.add(id);
    }
    if (
      s.kind !== 'binary' ||
      !s.meshHash ||
      base.designMesh?.contentHash !== s.meshHash ||
      base.designMesh.elements !== s.elements ||
      !Number.isSafeInteger(s.elements) ||
      s.elements < 1 ||
      s.regions.length > 10 ||
      !ancestors.has(s.featureId) ||
      f?.type !== 'boolean' ||
      f.args.mode !== 'cut' ||
      f.inputFeatureIds.length !== s.regions.length + 1 ||
      !Number.isInteger(s.remove) ||
      s.remove <= 0 ||
      s.remove >= s.elements ||
      new Set(s.regions.map((r) => r.toolId)).size !== s.regions.length
    )
      throw Error('unsupported-reconstruction');
    for (const r of s.regions) {
      if (
        !cad.bodies.some(
          (b) => b.id === r.toolId && b.state === 'consumed' && b.consumedByFeatureId === f.id,
        ) ||
        !r.elements.length
      )
        throw Error('missing-region');
      for (const e of r.elements) {
        if (!Number.isInteger(e) || e < 0 || e >= s.elements || seen.has(e))
          throw Error('ambiguous-region');
        seen.add(e);
      }
    }
  }
  return study;
}

// Binary entries mark void regions in an equal-volume design mesh. Unmapped cells stay solid.
function operation(s: OptimizationPlan['search'], values: number[]): CadOperation {
  if (s.kind === 'pattern') {
    if (
      values.length !== s.variables.length ||
      s.variables.some((v, i) => !(values[i] >= v.min && values[i] <= v.max))
    )
      throw Error('optimization-range');
    return {
      type: 'setDimensions',
      dimensions: s.variables.map((v, i) => ({ parameterId: v.parameterId, value: values[i] })),
    };
  }
  if (
    values.length !== s.regions.length ||
    values.some((v) => v !== 0 && v !== 1) ||
    s.regions.reduce((n, r, i) => n + r.elements.length * values[i], 0) !== s.remove
  )
    throw Error('unrepresentable-volume');
  return {
    type: 'setBooleanTools',
    featureId: s.featureId,
    toolIds: s.regions.filter((_, i) => values[i]).map((r) => r.toolId),
  };
}

export function optimizationCandidate(
  plan: OptimizationPlan,
  base: OptimizationBase,
  values: number[],
): OptimizationRequest {
  checkBase(plan, base);
  const cad = applyCadOperation(base.cad, operation(plan.search, values));
  const contentHash = cadContentHash(cad);
  const analysis = structuredClone(base.analysis);
  delete analysis.runs;
  analysis.source.contentHash = contentHash;
  analysis.source.versionId = 'candidate-' + contentHash;
  if (checkSimulationSource(analysis, cad).length || validateSimulation(analysis).length)
    throw Error('optimization-source');
  return { values: [...values], cad, contentHash, analysis, studyId: plan.studyId };
}

/**
 * Whether a run record is the verified run of this candidate. On success the run is recorded on
 * `request.analysis`. Shared with the design record (docs/autonomous-design/execution-design.md).
 */
export function verifiedOptimizationRun(request: OptimizationRequest, run: SimulationRunRecord) {
  const study = request.analysis.studies.find((s) => s.id === request.studyId)!;
  if (
    run.studyId !== study.id ||
    run.status !== 'verified' ||
    run.reasons.length ||
    run.inputs.cadContentHash !== request.contentHash ||
    run.inputs.simulationHash !== simulationInputHash(request.analysis) ||
    run.levels.length !== study.convergence.levels ||
    convergenceLevelSettings(request.analysis.mesh, study.convergence.levels).some(
      (level, i) => level.size !== run.levels[i].size,
    ) ||
    // #395: with the peaks the record kept, so judgement 2 reads the refinement again.
    studyStatus({
      study,
      checks: run.checks,
      levels: run.levels.map((l) => l.metrics),
      ...(run.levels.some((l) => l.trace)
        ? { peaks: run.levels.map((l) => tracePeak(l.trace)) }
        : {}),
    }).status !== 'verified'
  )
    return false;
  applySimulationOperation(request.analysis, { type: 'recordRun', run });
  return true;
}

function score(plan: OptimizationPlan, p: OptimizationPoint) {
  if (p.status !== 'success') return Infinity;
  const metrics = p.run.levels.at(-1)!.metrics;
  if (plan.limits.some((l) => !(metrics[l.metric]! <= l.max))) return Infinity;
  return metrics[plan.minimize] ?? Infinity;
}

export function bestOptimizationPoint(study: OptimizationStudy) {
  let best: OptimizationPoint | undefined;
  for (const p of study.points)
    if (score(study, p) < (best ? score(study, best) : Infinity)) best = p;
  return best;
}

// Project only public study data, even when a Host passes structurally wider objects.
function studyInputs(plan: OptimizationPlan): OptimizationPlan {
  const version = ({ artifactId, versionId, contentHash }: Version) => ({
    artifactId,
    versionId,
    contentHash,
  });
  const s = plan.search;
  return {
    schemaVersion: plan.schemaVersion,
    cad: version(plan.cad),
    analysis: version(plan.analysis),
    studyId: plan.studyId,
    minimize: plan.minimize,
    limits: plan.limits.map(({ metric, max }) => ({ metric, max })),
    search:
      s.kind === 'pattern'
        ? {
            kind: s.kind,
            seed: s.seed,
            samples: s.samples,
            rounds: s.rounds,
            variables: s.variables.map(({ parameterId, unit, min, max }) => ({
              parameterId,
              unit,
              min,
              max,
            })),
          }
        : {
            kind: s.kind,
            featureId: s.featureId,
            meshHash: s.meshHash,
            elements: s.elements,
            remove: s.remove,
            regions: s.regions.map(({ toolId, elements }) => ({ toolId, elements: [...elements] })),
          },
  };
}

/** Create an immutable first version with the platform's standard content hash. */
export async function createOptimizationArtifact(
  name: string,
  actor: string | null,
  study: OptimizationStudy,
  base: OptimizationBase,
) {
  const plan = studyInputs(study);
  checkBase(plan, base);
  const points = study.points.map((p): OptimizationPoint => {
    const values = [...p.values];
    const contentHash = p.contentHash;
    if (!contentHash && p.status === 'infeasible') {
      operation(plan.search, values);
      return { values, contentHash, status: p.status };
    }
    const req = optimizationCandidate(plan, base, values);
    if (contentHash !== req.contentHash) throw Error('optimization-point');
    if (p.status === 'success') {
      if (!verifiedOptimizationRun(req, p.run)) throw Error('optimization-point');
      return { values, contentHash, status: p.status, run: p.run };
    }
    if (!['infeasible', 'unavailable', 'retryable', 'cancelled'].includes(p.status))
      throw Error('optimization-status');
    return { values, contentHash, status: p.status };
  });
  return commitVersion(
    createArtifact<OptimizationStudy>('cad-study', name, { ...plan, points }),
    actor,
    null,
  );
}

// The Host owns scheduling, retries, cancellation and cost. Results correspond to request order.
export async function optimizeCad(
  plan: OptimizationPlan,
  base: OptimizationBase,
  dispatch: (batch: OptimizationRequest[]) => Promise<EvaluationReply[]>,
): Promise<OptimizationStudy> {
  plan = studyInputs(plan);
  base = structuredClone(base);
  checkBase(plan, base);
  const result: OptimizationStudy = { ...plan, points: [] };
  const seen = new Set<string>();
  async function evaluate(batch: number[][]) {
    const requests: OptimizationRequest[] = [];
    for (const values of batch) {
      const key = JSON.stringify(values);
      if (seen.has(key)) continue;
      seen.add(key);
      try {
        requests.push(optimizationCandidate(plan, base, values));
      } catch {
        result.points.push({ values, contentHash: '', status: 'infeasible' });
      }
    }
    if (!requests.length) return true;
    const replies = structuredClone(await dispatch(structuredClone(requests)));
    if (replies.length !== requests.length) throw Error('optimization-replies');
    requests.forEach((req, i) => {
      const { values, contentHash } = req;
      const reply = replies[i];
      if (reply.status === 'success') {
        try {
          if (verifiedOptimizationRun(req, reply.run)) {
            result.points.push({ values, contentHash, status: 'success', run: reply.run });
            return;
          }
        } catch {
          /* Invalid run data cannot influence the search. */
        }
        result.points.push({ values, contentHash, status: 'unavailable' });
      } else {
        if (!['infeasible', 'unavailable', 'retryable', 'cancelled'].includes(reply.status))
          throw Error('optimization-status');
        result.points.push({ values, contentHash, status: reply.status });
      }
    });
    return !replies.some((r) => r.status === 'cancelled');
  }
  const s = plan.search;
  if (s.kind === 'binary') {
    const batch: number[][] = [];
    for (let mask = 1; mask < 2 ** s.regions.length; mask++) {
      const v = s.regions.map((_, i) => (mask >> i) & 1);
      if (s.regions.reduce((n, r, i) => n + r.elements.length * v[i], 0) === s.remove)
        batch.push(v);
    }
    if (!batch.length) throw Error('unrepresentable-volume');
    await evaluate(batch);
  } else {
    let seed = s.seed >>> 0;
    const random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2 ** 32;
    const doe = Array.from({ length: s.samples }, (_, i) =>
      s.variables.map((v) => v.min + (i === 0 ? 0.5 : random()) * (v.max - v.min)),
    );
    if (!(await evaluate(doe))) return result;
    for (let k = 0; k < s.rounds; k++) {
      const best = bestOptimizationPoint(result);
      if (!best) break;
      const neighbors = s.variables.flatMap((v, i) =>
        [-1, 1].map((sign) => {
          const x = best.values.slice();
          x[i] = Math.min(v.max, Math.max(v.min, x[i] + (sign * (v.max - v.min)) / 2 ** (k + 1)));
          return x;
        }),
      );
      if (!(await evaluate(neighbors))) break;
    }
  }
  return result;
}

// Return a normal CAD ticket for explicit review. The coordinator checks authority and
// the live session again at apply time, and consumes the ticket only once.
export async function prepareOptimization(
  study: OptimizationStudy,
  index: number,
  base: OptimizationBase,
  coordinator: CadCoordinator,
) {
  if (cadContentHash(coordinator.content) !== study.cad.contentHash)
    throw Error('optimization-stale');
  const { op, req } = optimizationProposal(study, index, base);
  const prepared = await coordinator.prepare(op);
  if (prepared.status === 'ready' && cadContentHash(prepared.candidate) !== req.contentHash)
    throw Error('optimization-stale');
  return prepared;
}

/** Project a converged guide onto verified cuts only. Report the mean absolute
 * density error over the entire domain, including cells no tool can reach. */
export function reconstructMaterial(
  study: OptimizationStudy,
  base: OptimizationBase,
  field: { meshHash: string; density: ArrayLike<number>; converged: boolean },
) {
  checkBase(study, base);
  const s = study.search;
  if (
    s.kind !== 'binary' ||
    field.meshHash !== s.meshHash ||
    field.density.length !== s.elements ||
    !field.converged
  )
    throw Error('topology-field');
  let solidError = 0;
  for (let i = 0; i < s.elements; i++) {
    const x = field.density[i];
    if (!Number.isFinite(x) || x < 0 || x > 1) throw Error('topology-field');
    solidError += 1 - x;
  }
  const deltas = s.regions.map((r) =>
    r.elements.reduce((sum, e) => sum + 2 * field.density[e] - 1, 0),
  );
  let index = -1;
  let error = Infinity;
  for (const [i, p] of study.points.entries()) {
    if (p.status !== 'success' || !Number.isFinite(score(study, p))) continue;
    const candidate = optimizationCandidate(study, base, p.values);
    if (candidate.contentHash !== p.contentHash || !verifiedOptimizationRun(candidate, p.run))
      throw Error('optimization-point');
    const distance = solidError + deltas.reduce((sum, d, j) => sum + p.values[j] * d, 0);
    if (distance < error) {
      index = i;
      error = distance;
    }
  }
  if (index < 0) throw Error('no-verified-reconstruction');
  return {
    index,
    meanDensityError: Math.max(0, error / s.elements),
    candidate: optimizationCandidate(study, base, study.points[index].values),
  };
}

export function optimizationProposal(
  study: OptimizationStudy,
  index: number,
  base: OptimizationBase,
) {
  const p = study.points[index];
  if (p?.status !== 'success') throw Error('optimization-point');
  const req = optimizationCandidate(study, base, p.values);
  if (
    req.contentHash !== p.contentHash ||
    !verifiedOptimizationRun(req, p.run) ||
    !Number.isFinite(score(study, p))
  )
    throw Error('optimization-point');
  return { op: operation(study.search, p.values), req };
}
