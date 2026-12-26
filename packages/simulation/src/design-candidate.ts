import type { CadTopologyTable } from '@editor-platform/cad-core';
import {
  convergenceJudgement,
  type DesignOutcome,
  type OptimizationRequest,
  type SimulationDocument,
} from '@editor-platform/simulation-core';
import { runStudy, type RunEnvironment, type StudyRun } from './run';
import { recordRunOp } from './run-record';

/**
 * What one run of a design candidate leaves in the design record (execution-design.md §5.1,
 * §5.2). Unlike an optimization's reply, a reference run keeps its values (`held`), a failed
 * mesh or solve is told apart from it (`solve-failed`), and a Host failure stays one the Host
 * may try again (`host-failed`). `analysis` is the candidate's analysis, the one the run solved.
 *
 * A run is `held` unless its status is `verified`; under judgement 2 that includes a stress peak
 * that was not refined in place and a level left unsolved for the size limit (#395, `studyStatus`).
 * What the peaks of the last two levels say is kept beside the result under either judgement:
 * under judgement 1 as the limit of a verified result.
 */
export function designOutcome(analysis: SimulationDocument, run: StudyRun): DesignOutcome {
  const environment = {
    kernelBuild: run.builds.kernel,
    mesherBuild: run.builds.mesher,
    solverBuild: run.builds.solver,
  };
  const failed = (reasons: string[]): DesignOutcome => ({
    status: run.failure?.code === 'host' ? 'host-failed' : 'solve-failed',
    reasons,
    environment,
  });
  if (run.failure) return failed([run.failure.code]);
  const status = run.status.status;
  if (status !== 'verified' && status !== 'reference')
    return failed(run.status.reasons.length ? [...run.status.reasons] : ['failed']);
  // The same record a run by hand would keep, so a copy into a Study passes the existing checks.
  const made = recordRunOp(analysis, run);
  if (!('op' in made) || made.op.type !== 'recordRun') return failed(['no-result']);
  const kept = made.op.run.reasons;
  const held = status !== 'verified';
  // A held result of judgement 1 keeps the reasons it always had.
  const study = analysis.studies.find((s) => s.id === run.studyId);
  const noted = !held || (!!study && convergenceJudgement(study) === 2);
  const notes = noted ? (run.status.notes ?? []).filter((note) => !kept.includes(note)) : [];
  return {
    status: held ? 'held' : 'evaluated',
    run: made.op.run,
    ...(notes.length ? { reasons: [...kept, ...notes] } : {}),
  };
}

/**
 * Solves one candidate, once, with `runStudy` itself: the run is returned with its outcome, so
 * nothing it measured (levels, checks, reference values, the failure) is dropped and no second
 * run is needed to show them. It holds no loop; the order of the candidates is the Host's.
 */
export async function evaluateDesignCandidate(
  request: OptimizationRequest,
  table: CadTopologyTable,
  environment: RunEnvironment,
): Promise<{ outcome: DesignOutcome; run: StudyRun }> {
  const { analysis, cad, contentHash, studyId } = request;
  const run = await runStudy(analysis, cad, contentHash, studyId, table, environment);
  return { outcome: designOutcome(analysis, run), run };
}

/**
 * What an attempt that threw becomes. The generation's shape was inspected and found sound when
 * it was added, so a Worker that cannot make that shape again did not reject the geometry: the
 * analysis failed, and the cause is kept. Anything else is the Host's failure, which may be tried
 * again.
 */
export function designThrownOutcome(error: unknown): DesignOutcome {
  const message = error instanceof Error ? error.message : String(error);
  return message === 'candidate-geometry'
    ? { status: 'solve-failed', reasons: ['candidate-geometry'] }
    : { status: 'host-failed', reasons: [message.slice(0, 200) || 'host'] };
}
