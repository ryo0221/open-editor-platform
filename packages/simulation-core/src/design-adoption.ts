import { cadContentHash, type CadCoordinator, type CadDocument } from '@editor-platform/cad-core';
import { canonicalJson } from '@editor-platform/artifact-core';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import {
  designLimits,
  designMassKg,
  isDesignRequirementConfirmed,
  isFinishedEvaluation,
  judgingHash,
  type DesignEvaluation,
  type DesignGeneration,
  type DesignRecord,
  type DesignVersion,
} from './design-record';
import {
  optimizationCandidate,
  optimizationProposal,
  prepareOptimization,
  verifiedOptimizationRun,
  type OptimizationBase,
  type OptimizationPlan,
  type OptimizationRequest,
  type OptimizationStudy,
} from './optimization';
import { simulationInputHash } from './operations';

/**
 * What the Host resolved from its store for a design record (execution-design.md §2.7): the base
 * CAD and analysis the record names, the volume its kernel measures for a candidate, and the
 * adopted versions that exist as saved versions.
 */
export interface ResolvedDesignInputs {
  base: OptimizationBase;
  /** mm³ of the candidate with this content hash, evaluated by the current kernel. */
  volumeOf(cadContentHash: string): number | undefined;
  adopted: { generationId: string; cadAfter: DesignVersion; contentHash: string }[];
}

/**
 * The record as a plan of the existing dimension study. The search itself never runs: the values
 * only satisfy the study's checks. Displacement stays a maximum, and the safety factor becomes a
 * stress limit of yield ÷ factor.
 */
export function designPlan(record: DesignRecord): OptimizationPlan {
  const { constraints, material } = record.requirement;
  return {
    schemaVersion: 1,
    cad: { ...record.base.cad },
    analysis: { ...record.base.analysis },
    studyId: record.base.studyId,
    minimize: 'max-displacement',
    limits: constraints.map((c) =>
      c.metric === 'max-displacement'
        ? { metric: 'max-displacement', max: c.value }
        : { metric: 'max-von-mises', max: material.yieldMPa / c.value },
    ),
    search: {
      kind: 'pattern',
      seed: 0,
      samples: 1,
      rounds: 0,
      variables: record.variables.map(({ parameterId, unit, min, max }) => ({
        parameterId,
        unit,
        min,
        max,
      })),
    },
  };
}

const near = (a: number, b: number, relative: number) =>
  Math.abs(a - b) <= relative * Math.max(Math.abs(a), Math.abs(b));
const generationOf = (record: DesignRecord, id: string) =>
  record.generations.find((g) => g.id === id);
/** A generation whose dimensions the current ranges do not hold is history only (§5.3). */
export const isDesignGenerationOutOfRange = (record: DesignRecord, g: DesignGeneration) =>
  g.values.length !== record.variables.length ||
  record.variables.some((v, i) => !(g.values[i] >= v.min && g.values[i] <= v.max));

/**
 * Why the base analysis does not solve what the requirement says, or `undefined` when it does. A
 * candidate's analysis is a copy of the base, so its run is evidence for the requirement only when
 * the study's material, loads and fixtures are the requirement's: the same elastic values and
 * density, and one force or fixed support on each named protected face, nothing more.
 */
export function designConditionsIssue(
  record: DesignRecord,
  base: OptimizationBase,
): string | undefined {
  const { analysis } = base;
  const { material, loadCase } = record.requirement;
  const study = analysis.studies.find((s) => s.id === record.base.studyId);
  // Both values a result reports are checked for convergence, whatever the constraints are: a
  // safety factor is never read from a stress no level compared.
  if (
    study?.kind !== 'linear-static' ||
    study.convergence.levels < 2 ||
    !study.convergence.metrics.includes('max-displacement') ||
    !study.convergence.metrics.includes('max-von-mises')
  )
    return 'study';
  const solved = analysis.materials.find((m) => m.id === analysis.materialId);
  if (
    !solved ||
    solved.youngsModulus !== material.youngsModulusMPa ||
    solved.poissonsRatio !== material.poissonsRatio ||
    !near(solved.density, material.densityKgM3 * 1e-12, 1e-9)
  )
    return 'material';
  const refOf = (role: string) => record.protectedRefs.find((p) => p.role === role)?.ref;
  // Each side one to one: every requirement item names one analysis item and none is left over.
  const paired = <T>(
    wanted: { role: string }[],
    items: T[],
    match: (w: never, item: T) => boolean,
  ) => {
    const left = [...items];
    for (const w of wanted) {
      const i = left.findIndex((item) => match(w as never, item));
      if (i < 0) return false;
      left.splice(i, 1);
    }
    return !left.length;
  };
  const on = (targets: { kind: string; ref?: unknown }[], role: string) =>
    targets.length === 1 &&
    targets[0].kind === 'face' &&
    canonicalJson(targets[0].ref) === canonicalJson(refOf(role));
  const loads = analysis.loads.filter((l) => study.loadIds.includes(l.id));
  if (
    loads.length !== study.loadIds.length ||
    !paired(
      loadCase.loads,
      loads,
      (w: (typeof loadCase.loads)[number], l) =>
        l.kind === 'force' &&
        canonicalJson(l.force) === canonicalJson(w.forceN) &&
        on(l.targets, w.role),
    )
  )
    return 'loads';
  const fixtures = analysis.constraints.filter((c) => study.constraintIds.includes(c.id));
  if (
    fixtures.length !== study.constraintIds.length ||
    !paired(
      loadCase.fixtures,
      fixtures,
      (w: (typeof loadCase.fixtures)[number], c) => c.kind === w.kind && on(c.targets, w.role),
    )
  )
    return 'fixtures';
  return undefined;
}

export type DesignCandidate =
  | { ok: true; request: OptimizationRequest }
  | { ok: false; reason: string };
/**
 * The candidate CAD and analysis of a generation, made again from the base, or why there is none.
 * The same test stands before a candidate is solved and before its result is recommended or
 * adopted: a requirement the base analysis does not solve (`conditions`) gives no candidate, so
 * nothing is solved under the old loads and read under the new ones.
 */
export function designCandidate(
  record: DesignRecord,
  base: OptimizationBase,
  generationId: string,
): DesignCandidate {
  const no = (reason: string) => ({ ok: false as const, reason });
  const g = generationOf(record, generationId);
  if (!g) return no('unknown-generation');
  if (designConditionsIssue(record, base)) return no('conditions');
  if (isDesignGenerationOutOfRange(record, g)) return no('out-of-range');
  try {
    return { ok: true, request: optimizationCandidate(designPlan(record), base, g.values) };
  } catch {
    return no('candidate');
  }
}
/**
 * What an evaluation of this generation would be an evaluation of, now: the judging hash, the
 * candidate's CAD and analysis input hashes and the study. `undefined` while the base analysis
 * does not solve the requirement and for an out-of-range generation: neither can be evaluated,
 * so neither has a current evaluation. A candidate that cannot be made for another reason keeps
 * empty hashes, so its rejection stays current.
 */
export function designInputHash(
  record: DesignRecord,
  base: OptimizationBase,
  generationId: string,
): string | undefined {
  const candidate = designCandidate(record, base, generationId);
  if (!candidate.ok && candidate.reason !== 'candidate') return undefined;
  const request = candidate.ok ? candidate.request : undefined;
  return bytesToHex(
    sha256(
      new TextEncoder().encode(
        canonicalJson({
          judgingHash: judgingHash(record),
          cad: request?.contentHash ?? '',
          analysis: request ? simulationInputHash(request.analysis) : '',
          studyId: record.base.studyId,
        }),
      ),
    ),
  );
}

export interface DesignEvaluationHistory {
  /** The last finished evaluation under the conditions as they are now. */
  current: DesignEvaluation | undefined;
  /** Finished evaluations under other conditions: stale history, never judged again. */
  completed: DesignEvaluation[];
  /** The last row, when it is an attempt that did not end (cancelled, over budget, lost). */
  lastAttempt: DesignEvaluation | undefined;
  outOfRange: boolean;
  /** Why the base analysis does not solve the requirement (`designConditionsIssue`), if so. */
  conditionsIssue: string | undefined;
}
export function evaluationHistory(
  record: DesignRecord,
  resolved: ResolvedDesignInputs,
  generationId: string,
): DesignEvaluationHistory {
  const g = generationOf(record, generationId);
  const conditionsIssue = designConditionsIssue(record, resolved.base);
  if (!g)
    return {
      current: undefined,
      completed: [],
      lastAttempt: undefined,
      outOfRange: false,
      conditionsIssue,
    };
  const inputHash = designInputHash(record, resolved.base, generationId);
  const judging = judgingHash(record);
  const done = g.evaluations.filter(isFinishedEvaluation);
  const matches = (e: DesignEvaluation) =>
    inputHash !== undefined && e.inputHash === inputHash && e.judged.judgingHash === judging;
  const last = g.evaluations.at(-1);
  return {
    current: done.filter(matches).at(-1),
    completed: done.filter((e) => !matches(e)),
    lastAttempt: last && !isFinishedEvaluation(last) ? last : undefined,
    outOfRange: isDesignGenerationOutOfRange(record, g),
    conditionsIssue,
  };
}
export const currentEvaluation = (
  record: DesignRecord,
  resolved: ResolvedDesignInputs,
  generationId: string,
) => evaluationHistory(record, resolved, generationId).current;
export const lastAttempt = (
  record: DesignRecord,
  resolved: ResolvedDesignInputs,
  generationId: string,
) => evaluationHistory(record, resolved, generationId).lastAttempt;

/**
 * Why a solved result is not backed by a verified run of its own candidate, or `undefined` when it
 * is. The values are compared with the requirement as it is now and with the Host's kernel, so a
 * record that only agrees with itself does not pass (§2.6).
 */
export function designEvaluationIssue(
  record: DesignRecord,
  resolved: ResolvedDesignInputs,
  generationId: string,
  evaluation: DesignEvaluation,
): string | undefined {
  const g = generationOf(record, generationId);
  const { material } = record.requirement;
  if (!g?.evaluations.includes(evaluation)) return 'unknown-evaluation';
  if (evaluation.provenance !== 'solved') return 'synthetic';
  if (evaluation.status !== 'evaluated' || !evaluation.run) return 'run-missing';
  const made = designCandidate(record, resolved.base, generationId);
  if (!made.ok) return made.reason;
  const candidate = made.request;
  if (candidate.contentHash !== g.cadContentHash) return 'candidate';
  // Every protected face of the requirement is found again on this shape.
  if (
    g.geometry.status !== 'ok' ||
    record.protectedRefs.some(
      ({ role }) => !g.geometry.faces.some((f) => f.role === role && f.resolved),
    )
  )
    return 'faces';
  const run = evaluation.run;
  try {
    if (!verifiedOptimizationRun(candidate, structuredClone(run))) return 'run-unverified';
  } catch {
    return 'run-unverified';
  }
  const final = run.levels.at(-1)!.metrics;
  const value = (name: keyof DesignEvaluation['measures']) => evaluation.measures[name].value;
  const stress = final['max-von-mises'];
  if (
    stress === undefined ||
    value('max-displacement') !== final['max-displacement'] ||
    value('max-von-mises') !== stress
  )
    return 'measures';
  const j = evaluation.judged;
  if (
    j.judgingHash !== judgingHash(record) ||
    j.revision !== record.requirement.revision ||
    j.yieldMPa !== material.yieldMPa ||
    j.densityKgM3 !== material.densityKgM3 ||
    canonicalJson(
      evaluation.checks.map(({ constraintId, metric, bound, limit }) => ({
        constraintId,
        metric,
        bound,
        limit,
      })),
    ) !== canonicalJson(designLimits(record))
  )
    return 'judged';
  const factor = value('yield-safety-factor');
  if (factor === null || !near(factor, material.yieldMPa / stress, 1e-9)) return 'safety-factor';
  const volume = resolved.volumeOf(g.cadContentHash);
  if (volume === undefined) return 'volume-unverified';
  const mass = value('mass');
  if (
    g.geometry.volumeMm3 === null ||
    !near(g.geometry.volumeMm3, volume, 1e-6) ||
    g.geometry.kernelBuild !== run.inputs.kernelBuild ||
    mass === null ||
    !near(mass, designMassKg(g.geometry.volumeMm3, material.densityKgM3), 1e-9)
  )
    return 'volume';
  return undefined;
}
export const verifiedDesignEvaluation = (
  record: DesignRecord,
  resolved: ResolvedDesignInputs,
  generationId: string,
  evaluation: DesignEvaluation,
) => designEvaluationIssue(record, resolved, generationId, evaluation) === undefined;

// Generations whose current evaluation is a solved result with a verified run, in record order.
function studyGenerations(record: DesignRecord, resolved: ResolvedDesignInputs) {
  return record.generations.flatMap((generation) => {
    const evaluation = currentEvaluation(record, resolved, generation.id);
    return evaluation && verifiedDesignEvaluation(record, resolved, generation.id, evaluation)
      ? [{ generation, evaluation }]
      : [];
  });
}
/**
 * The record as an existing `OptimizationStudy` (§2.7). Its points are the generations with a
 * current, solved, verified evaluation, passing or not; the study's own limits refuse the rest.
 */
export function toOptimizationStudy(
  record: DesignRecord,
  resolved: ResolvedDesignInputs,
): OptimizationStudy {
  return {
    ...designPlan(record),
    points: studyGenerations(record, resolved).map(({ generation, evaluation }) => ({
      values: [...generation.values],
      contentHash: generation.cadContentHash,
      status: 'success',
      run: structuredClone(evaluation.run!),
    })),
  };
}
/** The point of a generation in `toOptimizationStudy`, or -1. Never the generation's own index. */
export const studyPointIndex = (
  record: DesignRecord,
  resolved: ResolvedDesignInputs,
  generationId: string,
) =>
  studyGenerations(record, resolved).findIndex(({ generation }) => generation.id === generationId);

export type DesignAdoptability =
  | { ok: true; evaluation: DesignEvaluation; study: OptimizationStudy; index: number }
  | { ok: false; reason: string };
/**
 * The one test of whether a generation may be recommended or adopted (§2.6): a confirmed
 * requirement, a current evaluation that was solved and passes, and a verified run that the
 * existing study checks accept.
 */
export function adoptableGeneration(
  record: DesignRecord,
  resolved: ResolvedDesignInputs,
  generationId: string,
): DesignAdoptability {
  const no = (reason: string) => ({ ok: false as const, reason });
  const g = generationOf(record, generationId);
  if (!g) return no('unknown-generation');
  if (!isDesignRequirementConfirmed(record)) return no('unconfirmed');
  const { current, outOfRange, conditionsIssue } = evaluationHistory(
    record,
    resolved,
    generationId,
  );
  if (conditionsIssue) return no('conditions');
  if (outOfRange) return no('out-of-range');
  if (!current) return no('no-current-evaluation');
  if (current.provenance !== 'solved') return no('synthetic');
  if (current.verdict !== 'pass') return no('not-passing');
  const issue = designEvaluationIssue(record, resolved, generationId, current);
  if (issue) return no(issue);
  const study = toOptimizationStudy(record, resolved);
  const index = studyPointIndex(record, resolved, generationId);
  try {
    optimizationProposal(study, index, resolved.base);
  } catch {
    return no('study-refused');
  }
  return { ok: true, evaluation: current, study, index };
}
/** The lightest adoptable generation; the earlier one on a tie. Nothing else is recommended. */
export function recommendDesign(
  record: DesignRecord,
  resolved: ResolvedDesignInputs,
): { generationId: string; evaluationId: string } | { generationId: null; reason: 'no-passing' } {
  let best: { generationId: string; evaluationId: string; mass: number } | undefined;
  for (const g of record.generations) {
    const result = adoptableGeneration(record, resolved, g.id);
    if (!result.ok) continue;
    const mass = result.evaluation.measures.mass.value!;
    if (!best || mass < best.mass)
      best = { generationId: g.id, evaluationId: result.evaluation.id, mass };
  }
  return best
    ? { generationId: best.generationId, evaluationId: best.evaluationId }
    : { generationId: null, reason: 'no-passing' };
}

/**
 * Which known state a CAD draft is in: the base version, or a generation whose adoption was saved.
 * Any other content (an unrelated edit, an unsaved adoption) has no basis and adopts nothing.
 */
export function adoptionBasis(
  record: DesignRecord,
  resolved: ResolvedDesignInputs,
  cad: CadDocument,
): { kind: 'base' } | { kind: 'adopted'; generationId: string } | undefined {
  const draft = cadContentHash(cad);
  if (draft === record.base.cad.contentHash) return { kind: 'base' };
  for (const a of resolved.adopted) {
    const saved = record.decisions.some(
      (d) =>
        d.action === 'adopted' &&
        d.generationId === a.generationId &&
        d.cadAfter.artifactId === a.cadAfter.artifactId &&
        d.cadAfter.versionId === a.cadAfter.versionId &&
        d.cadAfter.contentHash === a.cadAfter.contentHash,
    );
    if (
      saved &&
      a.cadAfter.artifactId === record.base.cad.artifactId &&
      a.contentHash === a.cadAfter.contentHash &&
      a.contentHash === generationOf(record, a.generationId)?.cadContentHash &&
      a.contentHash === draft
    )
      return { kind: 'adopted', generationId: a.generationId };
  }
  return undefined;
}
/**
 * The one entry to adopt a generation, the first time and after earlier adoptions. Returns an
 * ordinary CAD ticket for review; the coordinator checks authority and the live draft at apply.
 */
export async function prepareDesignAdoption(
  record: DesignRecord,
  resolved: ResolvedDesignInputs,
  generationId: string,
  coordinator: CadCoordinator,
) {
  const adoptable = adoptableGeneration(record, resolved, generationId);
  if (!adoptable.ok) throw Error(`design-adoption-${adoptable.reason}`);
  const basis = adoptionBasis(record, resolved, coordinator.content);
  if (!basis) throw Error('design-adoption-stale');
  const { study, index } = adoptable;
  if (basis.kind === 'base') return prepareOptimization(study, index, resolved.base, coordinator);
  const { op, req } = optimizationProposal(study, index, resolved.base);
  const prepared = await coordinator.prepare(op);
  if (prepared.status === 'ready' && cadContentHash(prepared.candidate) !== req.contentHash)
    throw Error('design-adoption-stale');
  return prepared;
}
