import { designFieldArchive, readDesignFields, saveDesignFields } from './design-field-archive';
import { DisplayStore, displayBudget } from './display-store';
import { runResult, type ResultSource, type StudyRun } from '@editor-platform/simulation';

/**
 * The fields of the design evaluations this page solved (#308, 解析結果の場): kept in memory by
 * the Host, by evaluation id, with the input hash they were solved for. The record holds no
 * field. Only the newest few are kept.
 *
 * #373: with an analysis id they are also stored in the browser's saved results
 * (`design-field-archive.ts`), and `restore` reads one back for the evaluation and input it was
 * stored under: after going to the CAD and back, or a reload, nothing is solved again. An
 * evaluation with no stored fields that fit is shown again once it is evaluated again.
 */
export interface DesignFieldStore {
  keep(evaluationId: string, inputHash: string, run: StudyRun): void;
  get(evaluationId: string): { inputHash: string; fields: ResultSource } | undefined;
  /** The fields held, or the stored ones of exactly this evaluation and input. */
  restore(
    evaluationId: string,
    inputHash: string,
  ): Promise<{ inputHash: string; fields: ResultSource } | undefined>;
}
export function designFieldStore(
  bodyId: () => string,
  limit = 4,
  /** The analysis the evaluations belong to: with it, fields are stored in the browser. */
  analysisId?: string,
): DesignFieldStore {
  const kept = new DisplayStore<{ inputHash: string; fields: ResultSource }>(
    limit,
    displayBudget() / 2,
  );
  return {
    keep(evaluationId, inputHash, run) {
      kept.delete(evaluationId);
      if (!run.fields) return;
      let fields: ResultSource;
      try {
        fields = runResult(run.fields, bodyId());
      } catch {
        // Fields that cannot be shown are not kept; the evaluation itself is unaffected.
        return;
      }
      kept.set(evaluationId, { inputHash, fields });
      if (analysisId === undefined) return;
      // Storing is beside the run: a failure leaves the evaluation as it is, shown from memory.
      // No saved results in this browser (a private or old context) is a failure of this kind.
      void saveDesignFields(designFieldArchive(), {
        analysisId,
        evaluationId,
        inputHash,
        fields,
      }).catch(() => undefined);
    },
    get: (evaluationId) => kept.get(evaluationId),
    async restore(evaluationId, inputHash) {
      const held = kept.get(evaluationId);
      if (held || analysisId === undefined) return held;
      const fields = await readDesignFields(designFieldArchive(), {
        analysisId,
        evaluationId,
        inputHash,
      }).catch(() => undefined);
      if (!fields) return undefined;
      const restored = { inputHash, fields };
      kept.set(evaluationId, restored);
      return restored;
    },
  };
}
