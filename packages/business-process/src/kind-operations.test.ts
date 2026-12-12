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
import { businessProcessKind } from '@editor-platform/business-process/kind';
import type { ProcessContent } from '@editor-platform/business-process-core';

const kind = businessProcessKind as unknown as PrepareKind<ProcessContent>;
const base = businessProcessKind.operations!.conformance!.content();
const prepare = async (operations: OperationRequest[], content = base) =>
  prepareOperations(
    kind,
    { content, base: { artifactId: 'k', contentHash: await contentHash(content) } },
    { id: 'p', summary: '', platform: 'oep@test', operations },
    reviewDiffOf(kind),
  );

describe('agent-operations-design O3c 業務プロセス operations', () => {
  it('declares the model edit batch and reviews with its own entries diff', () => {
    const registry = createKindRegistry([registerKind(businessProcessKind)]);
    expect(registry.operationsOf('business-process').map((d) => d.id)).toEqual(['process.edits']);
    expect(reviewDiffOf(kind).domain).toBe('business-process');
  });

  it('passes the shared conformance check on its own samples', async () => {
    expect(await kindConformanceProblems(kind)).toEqual([]);
  });

  it('reviews the example as changed properties of the named entry', async () => {
    const example = businessProcessKind.operations!.conformance!.example!(base, []);
    const ready = await prepare(example!.operations);
    if (ready.status !== 'ready' || ready.review.review.status !== 'ready') throw ready;
    expect(ready.review.review.changes.length).toBeGreaterThan(0);
    expect(ready.review.review.changes.every((c) => c.kind === 'property')).toBe(true);
  });

  it('refuses malformed batches and edits the model refuses, before any change', async () => {
    const raw = (edits: string): OperationRequest => ({
      id: 'process.edits',
      version: '1.0.0',
      input: { edits },
    });
    expect(await prepare([raw('not json')])).toMatchObject({ reason: 'invalid-input' });
    expect(await prepare([raw('[]')])).toMatchObject({ reason: 'invalid-input' });
    expect(await prepare([editBatchRequest('process.edits', [{ type: 'nope' }])])).toMatchObject({
      status: 'refused',
    });
  });
});
