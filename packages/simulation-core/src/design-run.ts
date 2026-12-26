import {
  designCandidate,
  designInputHash,
  designConditionsIssue,
  evaluationHistory,
  isDesignGenerationOutOfRange,
  type ResolvedDesignInputs,
} from './design-adoption';
import {
  designEvaluation,
  evaluationsUsed,
  isDesignRequirementConfirmed,
  isFinishedEvaluation,
  judgingHash,
  type DesignEvaluation,
  type DesignGeneration,
  type DesignRecord,
} from './design-record';
import type { SimulationRunRecord } from './model';
import {
  isUnrefinedPeakReason,
  isUnsolvedLevelReason,
  isUnsupportedJudgementReason,
} from './status';
import type { OptimizationBase } from './optimization';
import { convergenceChange } from './status';

/**
 * The pure transitions of a design run (execution-design.md §5). The order of the work, the
 * cancelling, the time limits and the retries are the Host's; these functions only say what is
 * next and write one attempt into the record, so the count of used evaluations is always in the
 * saved record and never in a Host's memory.
 */
export interface DesignRunRequest {
  /** Issued by the Host per request to run. Sending the same one again continues it. */
  requestId: string;
  mode: 'resume' | 'reevaluate';
  /** `reevaluate` only: the generations to evaluate again. */
  generationIds?: string[];
}
export type DesignWork = { ok: true; generationIds: string[] } | { ok: false; reason: string };

/**
 * The generations to evaluate for this request, in the record's order (§5.3). A record whose
 * requirement is not confirmed, or whose base analysis does not solve it, has no work.
 */
export function nextDesignWork(
  record: DesignRecord,
  resolved: ResolvedDesignInputs,
  request: DesignRunRequest,
): DesignWork {
  const no = (reason: string) => ({ ok: false as const, reason });
  if (!isDesignRequirementConfirmed(record)) return no('unconfirmed');
  if (designConditionsIssue(record, resolved.base)) return no('conditions');
  // A request sent again does not repeat what it already finished.
  const finishedHere = (g: DesignGeneration) =>
    g.evaluations.some((e) => e.requestId === request.requestId && isFinishedEvaluation(e));
  if (request.mode === 'reevaluate') {
    const ids = request.generationIds ?? [];
    if (!ids.length || new Set(ids).size !== ids.length) return no('generations');
    const chosen = ids.map((id) => record.generations.find((g) => g.id === id));
    if (chosen.some((g) => !g)) return no('unknown-generation');
    if (chosen.some((g) => isDesignGenerationOutOfRange(record, g!))) return no('out-of-range');
    return available(chosen.filter((g) => !finishedHere(g!)).map((g) => g!));
  }
  if (request.generationIds) return no('generations');
  return available(
    record.generations.filter(
      (g) =>
        !isDesignGenerationOutOfRange(record, g) &&
        !finishedHere(g) &&
        !evaluationHistory(record, resolved, g.id).current,
    ),
  );
  // A shape that was inspected came from a candidate of the record's base. When that candidate
  // cannot be made now, the base at hand is not the record's (an analysis edited since): nothing
  // is begun, so no attempt is counted for work that cannot be done.
  function available(generations: DesignGeneration[]): DesignWork {
    const lost = generations.some(
      (g) => g.geometry.status === 'ok' && !designCandidate(record, resolved.base, g.id).ok,
    );
    return lost ? no('base') : { ok: true, generationIds: generations.map((g) => g.id) };
  }
}

const replaceGeneration = (
  record: DesignRecord,
  id: string,
  change: (g: DesignGeneration) => void,
) => {
  const result = structuredClone(record);
  const g = result.generations.find((x) => x.id === id);
  if (!g) throw Error('design-unknown-generation');
  change(g);
  return result;
};

/**
 * Reserves one evaluation of a generation: the record with a `started` row, to be saved before
 * anything is solved. At the evaluation limit nothing is reserved: the row says
 * `budget-exceeded` (`evaluation-limit`), is not counted, and is not written twice in a row.
 */
export function beginDesignAttempt(
  record: DesignRecord,
  base: OptimizationBase,
  generationId: string,
  attempt: { requestId: string; evaluationId: string; at: string },
): { record: DesignRecord; started: boolean } {
  if (!isDesignRequirementConfirmed(record)) throw Error('design-run-unconfirmed');
  const g = record.generations.find((x) => x.id === generationId);
  if (!g) throw Error('design-unknown-generation');
  if (record.generations.some((x) => x.evaluations.some((e) => e.id === attempt.evaluationId)))
    throw Error('design-evaluation-id');
  const inputHash = designInputHash(record, base, generationId);
  if (inputHash === undefined) throw Error('design-run-no-candidate');
  const over = evaluationsUsed(record) >= record.requirement.limits.evaluations;
  const last = g.evaluations.at(-1);
  if (over && last?.status === 'budget-exceeded' && last.reasons.includes('evaluation-limit'))
    return { record, started: false };
  const row = designEvaluation(record, g, {
    id: attempt.evaluationId,
    requestId: attempt.requestId,
    at: attempt.at,
    provenance: 'solved',
    inputHash,
    status: over ? 'budget-exceeded' : 'started',
    reasons: over ? ['evaluation-limit'] : [],
  });
  return {
    record: replaceGeneration(record, generationId, (x) => void x.evaluations.push(row)),
    started: !over,
  };
}

export type DesignOutcome =
  | {
      /** `evaluated`: the run is verified. `held`: a reference run, its values kept as such. */
      status: 'evaluated' | 'held';
      run: SimulationRunRecord;
      reasons?: string[];
    }
  | {
      status:
        | 'solve-failed'
        | 'geometry-rejected'
        | 'cancelled'
        | 'budget-exceeded'
        | 'host-failed';
      reasons: string[];
      environment?: DesignEvaluation['environment'];
    };

/**
 * Ends a `started` row, once: its final status, values and verdict. A row begun under judging
 * items that have changed since (the requirement was edited while it ran) ends as `cancelled`
 * (`requirement-changed`): its result would be judged against a requirement it was not solved
 * for.
 */
export function finishDesignAttempt(
  record: DesignRecord,
  base: OptimizationBase,
  evaluationId: string,
  outcome: DesignOutcome,
): DesignRecord {
  const g = record.generations.find((x) => x.evaluations.some((e) => e.id === evaluationId));
  const row = g?.evaluations.find((e) => e.id === evaluationId);
  if (!g || !row) throw Error('design-unknown-evaluation');
  if (row.status !== 'started') throw Error('design-attempt-finished');
  const stale =
    row.judged.judgingHash !== judgingHash(record) ||
    row.inputHash !== designInputHash(record, base, g.id);
  const head = {
    id: row.id,
    requestId: row.requestId,
    at: row.at,
    provenance: 'solved' as const,
    inputHash: row.inputHash,
  };
  let next: DesignEvaluation;
  if (stale) {
    // Its own `judged` stays: the row is history under the items it was begun for.
    next = { ...structuredClone(row), status: 'cancelled', reasons: ['requirement-changed'] };
  } else if (outcome.status === 'evaluated' || outcome.status === 'held') {
    const { run } = outcome;
    const final = run.levels.at(-1)?.metrics;
    const before = run.levels.at(-2)?.metrics;
    const study = base.analysis.studies.find((x) => x.id === record.base.studyId);
    const tolerance = study?.convergence.tolerance;
    // The change between the two finest levels, by the run's own calculation.
    const converged = (metric: 'max-displacement' | 'max-von-mises') => {
      const [a, b] = [before?.[metric], final?.[metric]];
      if (a === undefined || b === undefined || tolerance === undefined) return undefined;
      const change = convergenceChange(a, b);
      return { change, tolerance, pass: change <= tolerance };
    };
    next = designEvaluation(record, g, {
      ...head,
      status: outcome.status,
      reasons: outcome.reasons ?? [...run.reasons],
      run,
      environment: {
        kernelBuild: run.inputs.kernelBuild,
        mesherBuild: run.inputs.mesherBuild,
        solverBuild: run.inputs.solverBuild,
      },
      displacement: final?.['max-displacement'] ?? null,
      vonMises: final?.['max-von-mises'] ?? null,
      // A safety factor is read only from a stress the levels agree on.
      // Nor from one the levels agree on without having refined the mesh at its peak (#395).
      stressConverged:
        outcome.status === 'evaluated' ||
        (!!converged('max-von-mises')?.pass &&
          // Nor from a study that is missing a level it asked for (Codex on #421).
          ![...(outcome.reasons ?? []), ...outcome.run.reasons].some(
            (r) =>
              isUnrefinedPeakReason(r) ||
              isUnsolvedLevelReason(r) ||
              isUnsupportedJudgementReason(r),
          )),
      convergence: (['max-displacement', 'max-von-mises'] as const).flatMap((metric) => {
        const c = converged(metric);
        return c ? [{ metric, change: c.change, tolerance: c.tolerance }] : [];
      }),
    });
  } else {
    const { status, reasons } = outcome;
    const environment = 'environment' in outcome ? outcome.environment : undefined;
    next = designEvaluation(record, g, {
      ...head,
      status,
      reasons,
      environment: environment ?? null,
    });
  }
  return replaceGeneration(record, g.id, (x) => {
    x.evaluations[x.evaluations.findIndex((e) => e.id === evaluationId)] = next;
  });
}

/**
 * A new generation at the end of the record: its values within the ranges, its shape as the
 * Host's kernel made and `inspectDesignGeometry` judged it. The dimensions it changes are
 * listed against its parent (or the variables' initial values).
 */
export function addDesignGeneration(
  record: DesignRecord,
  base: OptimizationBase,
  input: Pick<DesignGeneration, 'id' | 'parent' | 'origin' | 'values' | 'geometry'> & {
    proposal?: DesignGeneration['proposal'];
    reasons?: Record<string, string>;
  },
): DesignRecord {
  if (!isDesignRequirementConfirmed(record)) throw Error('design-run-unconfirmed');
  if (record.generations.some((g) => g.id === input.id)) throw Error('design-generation-id');
  const parent = input.parent ? record.generations.find((g) => g.id === input.parent) : undefined;
  if (input.parent && !parent) throw Error('design-unknown-parent');
  const proposed = input.origin === 'ai-proposal' || input.origin === 'rule-proposal';
  if (proposed !== !!input.proposal) throw Error('design-generation-proposal');
  if (record.generations.length >= record.requirement.limits.generations)
    throw Error('design-generation-limit');
  const generation: DesignGeneration = {
    id: input.id,
    parent: input.parent,
    origin: input.origin,
    values: [...input.values],
    changes: [],
    ...(input.proposal ? { proposal: structuredClone(input.proposal) } : {}),
    cadContentHash: '',
    geometry: structuredClone(input.geometry),
    evaluations: [],
  };
  if (isDesignGenerationOutOfRange(record, generation)) throw Error('design-generation-range');
  const reasonOf = (id: string) =>
    input.reasons && Object.hasOwn(input.reasons, id) ? input.reasons[id]! : '';
  const from = parent?.values ?? record.variables.map((v) => v.initial);
  generation.changes = record.variables.flatMap((v, i) =>
    from[i] === input.values[i]
      ? []
      : [
          {
            parameterId: v.parameterId,
            from: from[i]!,
            to: input.values[i]!,
            unit: 'mm' as const,
            reason: reasonOf(v.parameterId),
          },
        ],
  );
  const result = structuredClone(record);
  result.generations.push(generation);
  const candidate = designCandidate(result, base, input.id);
  if (!candidate.ok && candidate.reason !== 'candidate') throw Error(`design-${candidate.reason}`);
  generation.cadContentHash = candidate.ok ? candidate.request.contentHash : '';
  result.generations[result.generations.length - 1] = generation;
  return result;
}
