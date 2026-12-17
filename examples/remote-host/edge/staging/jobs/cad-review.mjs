import { cadCspBuild, distributionKey } from '../../../../../scripts/cad-kernel/distribution.mjs';
import { check } from '../../../failure.mjs';

const reviewKey = distributionKey(cadCspBuild);
const digest = /^sha256:[0-9a-f]{64}$/;

// Both callbacks belong to the Host. The first reads a trusted observation
// keyed to this review. The second independently evaluates the final model.
export function cadReview({ observed, evaluate }) {
  check(
    typeof observed === 'function' && typeof evaluate === 'function',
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
      const review = await observed({
        owner,
        actor,
        proof,
        requestId,
        action,
        artifactId: head.artifactId,
        versionId: head.versionId,
        contentHash: version.contentHash,
        reviewKey,
      });
      if (
        !review ||
        typeof review.geometryDigest !== 'string' ||
        !digest.test(review.geometryDigest) ||
        typeof review.modelHash !== 'string' ||
        !/^[0-9a-f]{64}$/.test(review.modelHash)
      )
        return false;
      const { modelHash, geometryDigest } = review;
      const result = await evaluate(owner, version.content, signal, requestId, actor);
      return (
        result?.reviewKey === reviewKey &&
        result.contentHash === version.contentHash &&
        result.modelHash === modelHash &&
        result.geometryDigest === geometryDigest
      );
    },
  };
}
