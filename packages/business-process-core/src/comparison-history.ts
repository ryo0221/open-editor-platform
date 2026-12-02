import { type ArtifactVersion } from '@editor-platform/artifact-core';
import { CalculationError } from '@editor-platform/calculation-core';
import { type Comparison } from './model';
import { assertProcessContent } from './validation';

export function comparisonIdentity(comparison: Comparison): string {
  return JSON.stringify([
    comparison.baselineVariantId,
    comparison.candidateVariantId,
    comparison.mode,
    comparison.cohortId,
  ]);
}

/**
 * Run against the authority's complete retained version history before publishing or committing.
 * Undo and restore only replace a draft; they do not erase a retained version's meaning.
 */
export function assertProcessComparisonHistory(
  candidate: unknown,
  retainedVersions: readonly Pick<ArtifactVersion<unknown>, 'content'>[],
): void {
  const identities = new Map<string, string>();
  for (const content of [...retainedVersions.map((version) => version.content), candidate]) {
    assertProcessContent(content);
    for (const comparison of content.comparisons) {
      const identity = comparisonIdentity(comparison);
      const previous = identities.get(comparison.id);
      if (previous !== undefined && previous !== identity)
        throw new CalculationError('comparison-identity-change', comparison.id);
      identities.set(comparison.id, identity);
    }
  }
}
