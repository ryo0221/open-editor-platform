import { runResult, type ResultSource, type StudyRun } from '@editor-platform/simulation';

/**
 * The fields of the design evaluations this page solved (#308, 解析結果の場): kept in memory by
 * the Host, by evaluation id, with the input hash they were solved for. The record holds no
 * field. Only the newest few are kept; an evaluation whose fields are gone (an older one, or any
 * after a reload) is shown again once it is evaluated again.
 */
export interface DesignFieldStore {
  keep(evaluationId: string, inputHash: string, run: StudyRun): void;
  get(evaluationId: string): { inputHash: string; fields: ResultSource } | undefined;
}
export function designFieldStore(bodyId: () => string, limit = 12): DesignFieldStore {
  const kept = new Map<string, { inputHash: string; fields: ResultSource }>();
  return {
    keep(evaluationId, inputHash, run) {
      if (!run.fields) return;
      let fields: ResultSource;
      try {
        fields = runResult(run.fields, bodyId());
      } catch {
        // Fields that cannot be shown are not kept; the evaluation itself is unaffected.
        return;
      }
      kept.delete(evaluationId);
      kept.set(evaluationId, { inputHash, fields });
      for (const oldest of kept.keys()) {
        if (kept.size <= limit) break;
        kept.delete(oldest);
      }
    },
    get: (evaluationId) => kept.get(evaluationId),
  };
}
