import type { CadDocument, CadEvaluation, CadTopologyTable } from '@editor-platform/cad-core';
import {
  addDesignGeneration,
  beginDesignAttempt,
  designCandidate,
  designStopReason,
  finishDesignAttempt,
  inspectDesignGeometry,
  nextDesignWork,
  proposedGeneration,
  proposerInput,
  recordRejectedProposal,
  stopDesignRun,
  validateProposal,
  type DesignGeneration,
  type DesignOutcome,
  type DesignProposer,
  type DesignRecord,
  type DesignRunRequest,
  type OptimizationRequest,
  type ResolvedDesignInputs,
  type StopReason,
} from '@editor-platform/simulation-core';
import {
  designOutcome,
  designThrownOutcome,
  type RunProgress,
  type StudyRun,
} from '@editor-platform/simulation';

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
  /**
   * Saves the record as its next version, when the stored record is still `from`, the one it was
   * made from; `false` when it was not saved.
   */
  save(record: DesignRecord, from: DesignRecord): Promise<boolean>;
  /**
   * Solves one candidate. Rejects with `candidate-geometry` when the kernel makes no body of it,
   * and with anything when `signal` aborts.
   */
  solve(
    request: OptimizationRequest,
    signal: AbortSignal,
    progress: (progress: RunProgress) => void,
  ): Promise<StudyRun>;
  /**
   * #308: the run of an evaluation that ended with a result, told right before the record with
   * that result is saved. Its fields are the Host's to keep for the 3D comparison; the record
   * holds none.
   */
  solved?(evaluationId: string, inputHash: string, run: StudyRun): void;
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
  /** Receives the run when one came back in time. */
  kept: { run?: StudyRun },
): Promise<DesignOutcome> {
  const say = (stage: DesignRunProgress['stage'], level?: number) =>
    ports.progress?.({ generationId: generation.id, stage, ...(level ? { level } : {}) });
  say('geometry');
  // A shape the inspection rejected is not analysed.
  if (generation.geometry.status !== 'ok')
    return { status: 'geometry-rejected', reasons: [...generation.geometry.reasons] };
  const candidate = designCandidate(record, resolved.base, generation.id);
  // The request was checked for this before the attempt began; a base that changed in between
  // is a failed analysis of a shape that was sound, not a rejected shape.
  if (!candidate.ok) return { status: 'solve-failed', reasons: ['candidate-unavailable'] };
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
    kept.run = run;
    const outcome = designOutcome(candidate.request.analysis, run);
    // The shape was inspected with one kernel build; a run on another did not solve that shape.
    if ('run' in outcome && outcome.run.inputs.kernelBuild !== generation.geometry.kernelBuild)
      return { status: 'solve-failed', reasons: ['kernel-build-changed'] };
    return outcome;
  } catch (e) {
    if (signal.aborted) return { status: 'cancelled', reasons: ['user'] };
    if (late) return { status: 'budget-exceeded', reasons: ['time-limit'] };
    return designThrownOutcome(e);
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
  /** Generations to leave alone this time (the loop's: the ones it already spent its tries on). */
  skip?: ReadonlySet<string>,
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
    if (skip?.has(generationId)) continue;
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
      if (begun.record !== now.record && !(await ports.save(begun.record, now.record)))
        return end('not-saved');
      if (!begun.started) return end('evaluation-limit');
      const generation = begun.record.generations.find((g) => g.id === generationId)!;
      const kept: { run?: StudyRun } = {};
      const outcome = await attempt(ports, begun.record, now.resolved, generation, signal, kept);
      // The record may have been saved again meanwhile (an edited requirement): end the row there.
      const latest = ports.read();
      if (!latest) return end('refused', 'unavailable');
      let finished: DesignRecord;
      try {
        finished = finishDesignAttempt(latest.record, latest.resolved.base, evaluationId, outcome);
      } catch (e) {
        return end('refused', e instanceof Error ? e.message : String(e));
      }
      const made = finished.generations
        .find((g) => g.id === generationId)
        ?.evaluations.find((e) => e.id === evaluationId);
      if (kept.run && made && (made.status === 'evaluated' || made.status === 'held'))
        ports.solved?.(evaluationId, made.inputHash, kept.run);
      if (!(await ports.save(finished, latest.record))) return end('not-saved');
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
  /** Where the Host keeps the volume its kernel measured, outside the record. */
  volumes: DesignVolumes,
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
    if (geometry.status === 'ok' && geometry.volumeMm3 !== null)
      volumes.set(contentHash, kernel.kernelBuild, geometry.volumeMm3);
  }
  return addDesignGeneration(record, resolved.base, { ...input, geometry });
}

/** The next free generation id (`G0`, `G1`, …; ids are never given again). */
export const nextGenerationId = (record: DesignRecord) =>
  `G${Math.max(-1, ...record.generations.map((g) => Number(/^G(\d+)$/.exec(g.id)?.[1] ?? -1))) + 1}`;

/**
 * The volumes this Host's kernel measured, by candidate CAD and kernel build (§2.6). They are
 * kept outside the record: a record is data that may have been changed, and its own volume
 * cannot be what its mass is checked against. Nothing is kept across a reload; a generation is
 * measured again (`reinspectDesignVolumes`) before it can be recommended or adopted.
 */
export interface DesignVolumes {
  get(cadContentHash: string, kernelBuild: string): number | undefined;
  set(cadContentHash: string, kernelBuild: string, volumeMm3: number): void;
}
export function designVolumes(): DesignVolumes {
  const kept = new Map<string, number>();
  const key = (hash: string, build: string) => `${build}\n${hash}`;
  return {
    get: (hash, build) => kept.get(key(hash, build)),
    set: (hash, build, volume) => void kept.set(key(hash, build), volume),
  };
}

/**
 * What the shared judgement needs besides the record. A generation's volume is the one this Host
 * measured for that CAD with the kernel build the record names; with none measured it is
 * unknown, and the judgement answers `volume-unverified`.
 */
export const resolvedDesignInputs = (
  record: DesignRecord,
  base: ResolvedDesignInputs['base'],
  volumes: DesignVolumes,
  adopted: ResolvedDesignInputs['adopted'] = [],
): ResolvedDesignInputs => ({
  base,
  volumeOf: (hash) => {
    const g = record.generations.find(
      (x) => x.cadContentHash === hash && x.geometry.status === 'ok',
    );
    return g?.geometry.kernelBuild ? volumes.get(hash, g.geometry.kernelBuild) : undefined;
  },
  adopted,
});

/**
 * Measures again the generations whose volume this Host does not hold (after a reload, or for a
 * record made elsewhere). Returns how many it measured. A shape the kernel no longer makes, or
 * makes on another build than the record names, stays unverified.
 */
export async function reinspectDesignVolumes(
  record: DesignRecord,
  base: ResolvedDesignInputs['base'],
  kernel: DesignShapePort,
  volumes: DesignVolumes,
  signal?: AbortSignal,
): Promise<number> {
  let measured = 0;
  for (const g of record.generations) {
    if (signal?.aborted) break;
    if (g.geometry.status !== 'ok' || g.geometry.kernelBuild !== kernel.kernelBuild) continue;
    if (g.cadContentHash === null) continue;
    if (volumes.get(g.cadContentHash, kernel.kernelBuild) !== undefined) continue;
    const candidate = designCandidate(record, base, g.id);
    if (!candidate.ok || candidate.request.contentHash !== g.cadContentHash) continue;
    const { cad, contentHash } = candidate.request;
    const made = await kernel.shape(cad, contentHash).catch(() => undefined);
    if (!made) continue;
    const geometry = inspectDesignGeometry(record, {
      evaluation: made.evaluation,
      bodyId: base.analysis.source.bodyId,
      topology: made.topology,
      reloaded: made.topology,
    });
    if (geometry.status !== 'ok' || geometry.volumeMm3 === null) continue;
    volumes.set(contentHash, kernel.kernelBuild, geometry.volumeMm3);
    measured++;
  }
  return measured;
}

/** Whether the saved record is still the one a slow step started from (read again, not held). */
import { sameDesignRecord } from './design-requirement';
export { sameDesignRecord };

/** A proposer the user chose, with the name the record keeps for it. */
export interface DesignProposerChoice {
  origin: 'ai-proposal' | 'rule-proposal';
  name: string;
  propose: DesignProposer;
}
export interface DesignLoopEnd extends DesignRunEnd {
  /** Why the loop stopped, when it is a reason the record keeps (§6.3). */
  stop?: StopReason;
}
/**
 * #307: the design loop (§6.3). The generations there are evaluated; then, until a reason to
 * stop holds, the proposer is asked, its output is checked, a proposal that passes becomes a
 * generation whose shape the Host's kernel inspects, and it is evaluated. A refused proposal is
 * kept with its reasons. A proposer that fails or has nothing stops the loop: another proposer
 * is never used in its place.
 */
export async function runDesignLoop(
  ports: DesignRunPorts & { shapes: DesignShapePort; volumes: DesignVolumes },
  proposer: DesignProposerChoice,
  requestId: string,
  signal: AbortSignal,
): Promise<DesignLoopEnd> {
  const attempted: string[] = [];
  const stopWith = async (
    reason: StopReason,
    status: DesignRunEnd['status'] = 'finished',
  ): Promise<DesignLoopEnd> => {
    const now = ports.read();
    if (!now) return { status: 'refused', reason: 'unavailable', attempted };
    if (!(await ports.save(stopDesignRun(now.record, reason, ports.now()), now.record)))
      return { status: 'not-saved', attempted };
    return { status, attempted, stop: reason };
  };
  // A loop that starts again is not stopped any more: the old reason goes with the first save.
  const begin = ports.read();
  if (begin?.record.stop) {
    const { stop: _stopped, ...running } = structuredClone(begin.record);
    if (!(await ports.save(running, begin.record))) return { status: 'not-saved', attempted };
  }
  // Volumes read back from a saved record are measured again first: until then its results are
  // not verified, and a proposer is given no numbers of them.
  if (begin)
    await reinspectDesignVolumes(
      begin.record,
      begin.resolved.base,
      ports.shapes,
      ports.volumes,
      signal,
    );
  // Told when the user stops the loop, so a proposer that never answers does not hold it.
  const stopped = new Promise<'stopped'>((resolve) => {
    if (signal.aborted) resolve('stopped');
    else signal.addEventListener('abort', () => resolve('stopped'), { once: true });
  });
  for (;;) {
    // A generation this loop already spent its tries on (a Host failure and its one retry, a
    // time limit) is not tried again on every round: that is left to an explicit resume.
    const ran = await runDesignGenerations(
      ports,
      { requestId, mode: 'resume' },
      signal,
      new Set(attempted),
    );
    attempted.push(...ran.attempted);
    if (ran.status === 'cancelled') return stopWith('cancelled', 'cancelled');
    if (ran.status === 'evaluation-limit') return stopWith('evaluation-limit', 'evaluation-limit');
    if (ran.status !== 'finished') return { ...ran, attempted };
    const at = ports.read();
    if (!at) return { status: 'refused', reason: 'unavailable', attempted };
    const stop = designStopReason(at.record, at.resolved);
    if (stop) return stopWith(stop);
    if (signal.aborted) return stopWith('cancelled', 'cancelled');
    const raw = await Promise.race([
      proposer.propose(proposerInput(at.record, at.resolved), signal).catch(() => null),
      stopped,
    ]);
    if (raw === 'stopped' || signal.aborted) return stopWith('cancelled', 'cancelled');
    if (raw === null || raw === undefined) return stopWith('proposer-unavailable');
    const check = validateProposal(at.record, at.resolved, raw);
    const next = check.ok
      ? await addInspectedGeneration(
          at.record,
          at.resolved,
          ports.shapes,
          { id: nextGenerationId(at.record), ...proposedGeneration(check.proposal, proposer) },
          ports.volumes,
        )
      : recordRejectedProposal(at.record, {
          at: ports.now(),
          parent: check.parent,
          proposer: proposer.name,
          reasons: check.reasons,
        });
    // The proposal was made for the record as it was: the save refuses a record that moved, and
    // the comparison only names why (a requirement edited meanwhile).
    if (!(await ports.save(next, at.record)))
      return sameDesignRecord(ports.read()?.record, at.record)
        ? { status: 'not-saved', attempted }
        : { status: 'refused', reason: 'design-run-unconfirmed', attempted };
  }
}
