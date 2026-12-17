import { cadCspBuild, distributionKey } from '../../../../../scripts/cad-kernel/distribution.mjs';
import { check } from '../../../failure.mjs';

const reviewKey = distributionKey(cadCspBuild);
const digest = /^sha256:[0-9a-f]{64}$/;

// The Host owns both the confirmation records and the metered evaluator.
export function cadReview({ records, evaluate }) {
  check(
    typeof records?.pending === 'function' &&
      typeof records.take === 'function' &&
      typeof evaluate === 'function',
    'invalid-review-configuration',
  );
  return {
    kind: 'cad',
    jobClass: 'heavy',
    reviewKey,
    async verifyResult({
      owner,
      actor,
      action,
      head,
      version,
      reviewKey: key,
      signal,
      requestId,
      proof,
    }) {
      if (
        !proof ||
        !requestId ||
        key !== reviewKey ||
        head.kind !== 'cad' ||
        !['accept', 'save', 'undo'].includes(action)
      )
        return false;
      const context = {
        owner,
        actor,
        proof,
        requestId,
        action,
        artifactId: head.artifactId,
        versionId: head.versionId,
        contentHash: version.contentHash,
        reviewKey,
      };
      if (!(await records.pending(context))) return false;

      // Consume only after admission, immediately before dispatch. Never
      // reinsert a spent confirmation, even if the worker fails.
      let review;
      async function authorize() {
        const row = await records.take(context);
        if (
          !row ||
          typeof row.geometryDigest !== 'string' ||
          !digest.test(row.geometryDigest) ||
          typeof row.modelHash !== 'string' ||
          !/^[0-9a-f]{64}$/.test(row.modelHash)
        )
          return false;
        review = row;
        return true;
      }
      const result = await evaluate(owner, version.content, signal, requestId, actor, authorize);
      return (
        !!review &&
        result?.reviewKey === reviewKey &&
        result.contentHash === context.contentHash &&
        result.modelHash === review.modelHash &&
        result.geometryDigest === review.geometryDigest
      );
    },
  };
}
