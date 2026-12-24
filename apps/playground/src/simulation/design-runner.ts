import type { CadDocument, CadEvaluation, CadTopologyTable } from '@editor-platform/cad-core';
import {
  addDesignGeneration,
  beginDesignAttempt,
  designCandidate,
  finishDesignAttempt,
  inspectDesignGeometry,
  nextDesignWork,
  type DesignGeneration,
  type DesignOutcome,
  type DesignRecord,
  type DesignRunRequest,
  type OptimizationRequest,
  type ResolvedDesignInputs,
} from '@editor-platform/simulation-core';
import { designOutcome, type RunProgress, type StudyRun } from '@editor-platform/simulation';

/**
 * #306: the Playground's design run (execution-design.md §5). The order of the generations, the
 * cancelling, the time allowed per evaluation, the one retry after a Host failure and the
 * progress are here; what is next and what an attempt writes are the package's pure transitions.
 * Every attempt is saved as `started` before it is solved, so a reload or a resume reads the
 * used evaluations from the record. The base CAD and analysis are only read.
 */
export interface DesignRunProgress {
  generationId: string;
  stage: 'geometry' | 'mesh' | 'solve' | 'checks' | 'judge';
  level?: number;
}
export interface DesignRunPorts {
  /** The saved record and its base as they are now; `undefined` once they cannot be written. */
  read(): { record: DesignRecord; resolved: ResolvedDesignInputs } | undefined;
  /** Saves the record as its next version; `false` when it was not saved. */
  save(record: DesignRecord): Promise<boolean>;
  /**
   * Solves one candidate. Rejects with `candidate-geometry` when the kernel makes no body of it,
   * and with anything when `signal` aborts.
   */
  solve(
    request: OptimizationRequest,
    signal: AbortSignal,
    progress: (progress: RunProgress) => void,
  ): Promise<StudyRun>;
  /** A new evaluation id, unique in the record. */
  id(): string;
  now(): string;
  progress?(progress: DesignRunProgress | undefined): void;
  /** The timer of the time limit (tests replace it). */
  timer?: { set(run: () => void, ms: number): unknown; clear(handle: unknown): void };
}
export interface DesignRunEnd {
  /**
   * `finished`: every generation of the request has an ended attempt. `cancelled`: the user
   * stopped it; nothing was started after. `evaluation-limit`: the record's evaluations are
   * used up. `refused`: there was nothing to run (`reason`). `not-saved`: a save failed.
   */
  status: 'finished' | 'cancelled' | 'evaluation-limit' | 'refused' | 'not-saved';
  reason?: string;
  /** The generations an attempt was ended for, in order. */
  attempted: string[];
}

const stages: Record<RunProgress['step'], DesignRunProgress['stage']> = {
  surface: 'geometry',
  mesh: 'mesh',
  mapping: 'mesh',
  solve: 'solve',
  checks: 'checks',
};
const globalTimer: NonNullable<DesignRunPorts['timer']> = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** One attempt of one generation: its outcome, never a throw. */
async function attempt(
  ports: DesignRunPorts,
  record: DesignRecord,
  resolved: ResolvedDesignInputs,
  generation: DesignGeneration,
  signal: AbortSignal,
): Promise<DesignOutcome> {
  const say = (stage: DesignRunProgress['stage'], level?: number) =>
    ports.progress?.({ generationId: generation.id, stage, ...(level ? { level } : {}) });
  say('geometry');
  // A shape the inspection rejected is not analysed.
  if (generation.geometry.status !== 'ok')
    return { status: 'geometry-rejected', reasons: [...generation.geometry.reasons] };
  const candidate = designCandidate(record, resolved.base, generation.id);
  if (!candidate.ok) return { status: 'geometry-rejected', reasons: [candidate.reason] };
  const timer = ports.timer ?? globalTimer;
  const limit = new AbortController();
  let late = false;
  const stop = () => limit.abort();
  signal.addEventListener('abort', stop);
  const handle = timer.set(() => {
    late = true;
    limit.abort();
  }, record.requirement.limits.secondsPerEvaluation * 1000);
  try {
    if (signal.aborted) return { status: 'cancelled', reasons: ['user'] };
    const run = await ports.solve(candidate.request, limit.signal, (p) =>
      say(stages[p.step], p.level),
    );
    // A result that arrives after the stop is not kept: the attempt ended when it was stopped.
    if (signal.aborted) return { status: 'cancelled', reasons: ['user'] };
    if (late) return { status: 'budget-exceeded', reasons: ['time-limit'] };
    say('judge');
    const outcome = designOutcome(candidate.request.analysis, run);
    // The shape was inspected with one kernel build; a run on another did not solve that shape.
    if ('run' in outcome && outcome.run.inputs.kernelBuild !== generation.geometry.kernelBuild)
      return { status: 'solve-failed', reasons: ['kernel-build-changed'] };
    return outcome;
  } catch (e) {
    if (signal.aborted) return { status: 'cancelled', reasons: ['user'] };
    if (late) return { status: 'budget-exceeded', reasons: ['time-limit'] };
    const message = e instanceof Error ? e.message : String(e);
    return message === 'candidate-geometry'
      ? { status: 'geometry-rejected', reasons: ['kernel-failed'] }
      : { status: 'host-failed', reasons: [message.slice(0, 200) || 'host'] };
  } finally {
    timer.clear(handle);
    signal.removeEventListener('abort', stop);
  }
}

/**
 * Evaluates the generations `request` asks for, one after another. A Host failure is tried once
 * more as a new attempt (each one counts). After a cancel no further generation is started.
 */
export async function runDesignGenerations(
  ports: DesignRunPorts,
  request: DesignRunRequest,
  signal: AbortSignal,
): Promise<DesignRunEnd> {
  const attempted: string[] = [];
  const end = (status: DesignRunEnd['status'], reason?: string): DesignRunEnd => {
    ports.progress?.(undefined);
    return { status, ...(reason ? { reason } : {}), attempted };
  };
  const first = ports.read();
  if (!first) return end('refused', 'unavailable');
  const work = nextDesignWork(first.record, first.resolved, request);
  if (!work.ok) return end('refused', work.reason);
  for (const generationId of work.generationIds) {
    for (let tries = 0; tries < 2; tries++) {
      if (signal.aborted) return end('cancelled');
      const now = ports.read();
      if (!now) return end('refused', 'unavailable');
      const evaluationId = ports.id();
      let begun: ReturnType<typeof beginDesignAttempt>;
      try {
        begun = beginDesignAttempt(now.record, now.resolved.base, generationId, {
          requestId: request.requestId,
          evaluationId,
          at: ports.now(),
        });
      } catch (e) {
        // The requirement was edited or the generation left the ranges while the run went on.
        return end('refused', e instanceof Error ? e.message : String(e));
      }
      if (begun.record !== now.record && !(await ports.save(begun.record))) return end('not-saved');
      if (!begun.started) return end('evaluation-limit');
      const generation = begun.record.generations.find((g) => g.id === generationId)!;
      const outcome = await attempt(ports, begun.record, now.resolved, generation, signal);
      // The record may have been saved again meanwhile (an edited requirement): end the row there.
      const latest = ports.read();
      if (!latest) return end('refused', 'unavailable');
      let finished: DesignRecord;
      try {
        finished = finishDesignAttempt(latest.record, latest.resolved.base, evaluationId, outcome);
      } catch (e) {
        return end('refused', e instanceof Error ? e.message : String(e));
      }
      if (!(await ports.save(finished))) return end('not-saved');
      attempted.push(generationId);
      if (outcome.status === 'cancelled') return end('cancelled');
      if (outcome.status !== 'host-failed') break;
    }
  }
  return end('finished');
}

export interface DesignShapePort {
  /** The kernel's evaluation of this CAD and the analysed body's pick table from it. */
  shape(
    cad: CadDocument,
    contentHash: string,
  ): Promise<{ evaluation: CadEvaluation; topology: CadTopologyTable | undefined }>;
  kernelBuild: string;
}

/**
 * The record with one more generation, its shape made and inspected by the Host's kernel
 * (§4.2): once as it is and once read back from its saved form, so a face that does not come
 * back the same is found before anything is solved on it.
 */
export async function addInspectedGeneration(
  record: DesignRecord,
  resolved: ResolvedDesignInputs,
  kernel: DesignShapePort,
  input: Pick<DesignGeneration, 'id' | 'parent' | 'origin' | 'values'> & {
    proposal?: DesignGeneration['proposal'];
    reasons?: Record<string, string>;
  },
): Promise<DesignRecord> {
  const rejected = (reasons: string[]): DesignGeneration['geometry'] => ({
    status: 'rejected',
    reasons,
    volumeMm3: null,
    kernelBuild: kernel.kernelBuild,
    faces: record.protectedRefs.map(({ role }) => ({ role, resolved: false })),
  });
  // The candidate CAD comes from the record with the generation in it; its shape is not known yet.
  const draft = addDesignGeneration(record, resolved.base, {
    ...input,
    geometry: rejected(['not-inspected']),
  });
  const candidate = designCandidate(draft, resolved.base, input.id);
  let geometry: DesignGeneration['geometry'];
  if (!candidate.ok) geometry = rejected(['kernel-failed']);
  else {
    const { cad, contentHash } = candidate.request;
    const made = await kernel.shape(cad, contentHash);
    const again = await kernel.shape(JSON.parse(JSON.stringify(cad)) as CadDocument, contentHash);
    geometry = {
      ...inspectDesignGeometry(record, {
        evaluation: made.evaluation,
        bodyId: resolved.base.analysis.source.bodyId,
        topology: made.topology,
        reloaded: again.topology,
      }),
      kernelBuild: kernel.kernelBuild,
    };
  }
  return addDesignGeneration(record, resolved.base, { ...input, geometry });
}

/** The next free generation id (`G0`, `G1`, …; ids are never given again). */
export const nextGenerationId = (record: DesignRecord) =>
  `G${Math.max(-1, ...record.generations.map((g) => Number(/^G(\d+)$/.exec(g.id)?.[1] ?? -1))) + 1}`;

/** What the shared judgement needs besides the record: the volumes come from the inspections. */
export const resolvedDesignInputs = (
  record: DesignRecord,
  base: ResolvedDesignInputs['base'],
  adopted: ResolvedDesignInputs['adopted'] = [],
): ResolvedDesignInputs => ({
  base,
  volumeOf: (hash) =>
    record.generations.find((g) => g.cadContentHash === hash && g.geometry.status === 'ok')
      ?.geometry.volumeMm3 ?? undefined,
  adopted,
});

/** Whether the saved record is still the one a slow step started from (read again, not held). */
export const sameDesignRecord = (now: DesignRecord | undefined, then: DesignRecord): boolean =>
  !!now && JSON.stringify(now) === JSON.stringify(then);
