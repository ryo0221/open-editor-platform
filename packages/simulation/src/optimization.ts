import type { CadTopologyTable } from '@editor-platform/cad-core';
import type { OptimizationRequest, EvaluationReply } from '@editor-platform/simulation-core';
import { runStudy, type RunEnvironment } from './run';
import { recordRunOp } from './run-record';

/** Use the candidate's own display table. runStudy resolves the original references anew. */
export async function evaluateOptimizationCandidate(
  request: OptimizationRequest,
  table: CadTopologyTable,
  environment: RunEnvironment,
): Promise<EvaluationReply> {
  const { analysis, cad, contentHash, studyId } = request;
  const run = await runStudy(analysis, cad, contentHash, studyId, table, environment);
  if (run.failure?.code === 'host') return { status: 'retryable' };
  if (run.status.status !== 'verified') return { status: 'unavailable' };
  const result = recordRunOp(analysis, run);
  return 'op' in result && result.op.type === 'recordRun'
    ? { status: 'success', run: result.op.run }
    : { status: 'unavailable' };
}
