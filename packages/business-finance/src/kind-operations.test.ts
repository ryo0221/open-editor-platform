import { describe, expect, it } from 'vitest';
import { contentHash } from '@editor-platform/artifact-core';
import { createKindRegistry, registerKind } from '@editor-platform/artifact-kinds';
import {
  editBatchRequest,
  kindConformanceProblems,
  prepareOperations,
  reviewDiffOf,
  type OperationRequest,
  type PrepareKind,
} from '@editor-platform/artifact-kinds/operations';
import { businessFinanceKind } from '@editor-platform/business-finance/kind';
import type { FinanceContent } from '@editor-platform/business-finance-core';

const kind = businessFinanceKind as unknown as PrepareKind<FinanceContent>;
const base = businessFinanceKind.operations!.conformance!.content();
const prepare = async (operations: OperationRequest[], content = base) =>
  prepareOperations(
    kind,
    { content, base: { artifactId: 'k', contentHash: await contentHash(content) } },
    { id: 'p', summary: '', platform: 'oep@test', operations },
    reviewDiffOf(kind),
  );

describe('agent-operations-design O3c 事業収支 operations', () => {
  it('declares the model edit batch and reviews with its own entries diff', () => {
    const registry = createKindRegistry([registerKind(businessFinanceKind)]);
    expect(registry.operationsOf('business-finance').map((d) => d.id)).toEqual(['finance.edits']);
    expect(reviewDiffOf(kind).domain).toBe('business-finance');
  });

  it('passes the shared conformance check on its own samples', async () => {
    expect(await kindConformanceProblems(kind)).toEqual([]);
  });

  it('reviews the example as changed properties of the named entry', async () => {
    const example = businessFinanceKind.operations!.conformance!.example!(base, []);
    const ready = await prepare(example!.operations);
    if (ready.status !== 'ready' || ready.review.review.status !== 'ready') throw ready;
    expect(ready.review.review.changes.length).toBeGreaterThan(0);
    expect(ready.review.review.changes.every((c) => c.kind === 'property')).toBe(true);
  });

  it('refuses malformed batches and edits the model refuses, before any change', async () => {
    const raw = (edits: string): OperationRequest => ({
      id: 'finance.edits',
      version: '1.0.0',
      input: { edits },
    });
    expect(await prepare([raw('not json')])).toMatchObject({ reason: 'invalid-input' });
    expect(await prepare([raw('[]')])).toMatchObject({ reason: 'invalid-input' });
    expect(await prepare([editBatchRequest('finance.edits', [{ type: 'nope' }])])).toMatchObject({
      status: 'refused',
    });
  });
});
