import type { CadTopologyTable } from '@editor-platform/cad-core';
import type {
  DesignOutcome,
  OptimizationRequest,
  SimulationDocument,
} from '@editor-platform/simulation-core';
import { runStudy, type RunEnvironment, type StudyRun } from './run';
import { recordRunOp } from './run-record';

/**
 * What one run of a design candidate leaves in the design record (execution-design.md §5.1,
 * §5.2). Unlike an optimization's reply, a reference run keeps its values (`held`), a failed
 * mesh or solve is told apart from it (`solve-failed`), and a Host failure stays one the Host
 * may try again (`host-failed`). `analysis` is the candidate's analysis, the one the run solved.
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
  return { status: status === 'verified' ? 'evaluated' : 'held', run: made.op.run };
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
