import {
  containsEmbeddedReference,
  containsLiveReference,
} from '@editor-platform/artifact-references';
import { containsCrossCitation } from '@editor-platform/artifact-references/citations';
import { fail } from '@editor-platform/collaboration-core';

/**
 * Shared editing has no citation issuer or resolver yet (design §8): a cross-artifact citation
 * in content or in an operation payload is refused like an embedded reference.
 */
export const containsSharedReference = (value: unknown, supportsLiveReferences = true) =>
  (supportsLiveReferences && containsLiveReference(value)) ||
  containsEmbeddedReference(value) ||
  containsCrossCitation(value);

export function assertNoSharedReference(value: unknown, supportsLiveReferences = true) {
  if (containsSharedReference(value, supportsLiveReferences))
    fail('invalid-operation', '参照埋め込みの共有編集は未対応です。ローカルで編集してください。');
}
