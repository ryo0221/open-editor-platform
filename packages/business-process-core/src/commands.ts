import { canonicalJson, clone, type ArtifactVersion } from '@editor-platform/artifact-core';
import { assertJson, CalculationError, record } from '@editor-platform/calculation-core';
import { immutableCommand, withCommandReads } from '@editor-platform/editor-core';
import { type Comparison, type ProcessContent, type ProcessVariant } from './model';
import { assertProcessContent } from './validation';
import { assertProcessComparisonHistory, comparisonIdentity } from './comparison-history';

export type ProcessEdit =
  | { type: 'putVariant'; variant: ProcessVariant }
  | { type: 'removeVariant'; id: string }
  | { type: 'putComparison'; comparison: Comparison }
  | { type: 'removeComparison'; id: string };

const variantIds = (variant: ProcessVariant) =>
  [variant, ...variant.lanes, ...variant.nodes, ...variant.edges, ...variant.routes].map(
    (x) => x.id,
  );

function editProcess(content: ProcessContent, input: ProcessEdit): ProcessContent {
  const next = clone(content);
  switch (input.type) {
    case 'putVariant': {
      record(input, ['type', 'variant']);
      const variant = clone(input.variant);
      // Validate the shape independently before looking up IDs in a data-only command.
      assertProcessContent({
        ...content,
        variants: [...content.variants.filter((v) => v.id !== variant?.id), variant],
      });
      const index = next.variants.findIndex((v) => v.id === variant.id);
      if (index === -1) next.variants.push(variant);
      else {
        const keptIds = new Set(variantIds(variant));
        next.retiredIds.push(...variantIds(next.variants[index]).filter((id) => !keptIds.has(id)));
        next.variants[index] = variant;
      }
      break;
    }
    case 'removeVariant': {
      record(input, ['type', 'id']);
      if (
        next.comparisons.some(
          (c) => c.baselineVariantId === input.id || c.candidateVariantId === input.id,
        )
      )
        throw new CalculationError('variant-in-use');
      const variant = next.variants.find((v) => v.id === input.id);
      if (!variant) throw new CalculationError('missing-variant');
      next.variants = next.variants.filter((v) => v.id !== input.id);
      next.retiredIds.push(...variantIds(variant));
      break;
    }
    case 'putComparison': {
      record(input, ['type', 'comparison']);
      const comparison = clone(input.comparison);
      assertProcessContent({
        ...content,
        comparisons: [...content.comparisons.filter((c) => c.id !== comparison?.id), comparison],
      });
      const index = next.comparisons.findIndex((c) => c.id === comparison.id);
      if (index === -1) next.comparisons.push(comparison);
      else {
        const existing = next.comparisons[index];
        if (comparisonIdentity(existing) !== comparisonIdentity(comparison))
          throw new CalculationError('comparison-identity-change', existing.id);
        next.comparisons[index] = comparison;
      }
      break;
    }
    case 'removeComparison': {
      record(input, ['type', 'id']);
      if (!next.comparisons.some((c) => c.id === input.id))
        throw new CalculationError('missing-comparison');
      next.comparisons = next.comparisons.filter((c) => c.id !== input.id);
      next.retiredIds.push(input.id);
      break;
    }
    default:
      throw new CalculationError('unknown-edit');
  }
  assertProcessContent(next);
  return next;
}

/** Prepare a data-only edit as a native EditorSession command with a conservative content read-set. */
export function prepareProcessEdit(
  snapshot: unknown,
  edits: unknown,
  retainedVersions?: readonly Pick<ArtifactVersion<unknown>, 'content'>[],
) {
  assertProcessContent(snapshot);
  assertJson(edits);
  if (!Array.isArray(edits) || !edits.length || edits.length > 64)
    throw new CalculationError('invalid-edit-batch');
  let result = snapshot;
  for (const input of edits) {
    record(input, ['type'], ['variant', 'comparison', 'id']);
    result = editProcess(result, input as ProcessEdit);
  }
  if (retainedVersions) assertProcessComparisonHistory(result, retainedVersions);
  const base = canonicalJson(snapshot);
  return withCommandReads(
    immutableCommand<ProcessContent>('business-process.edit', 'Edit business process', (live) => {
      if (canonicalJson(live) !== base) throw new CalculationError('stale-edit');
      return clone(result);
    }),
    { content: ['*'] },
  );
}
