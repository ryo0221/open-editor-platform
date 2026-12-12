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
import { kpiTreeKind } from '@editor-platform/kpi-tree/kind';
import type { KpiContent } from '@editor-platform/kpi-tree-core';

const kind = kpiTreeKind as unknown as PrepareKind<KpiContent>;
const base = kpiTreeKind.operations!.conformance!.content();
const prepare = async (operations: OperationRequest[], content = base) =>
  prepareOperations(
    kind,
    { content, base: { artifactId: 'k', contentHash: await contentHash(content) } },
    { id: 'p', summary: '', platform: 'oep@test', operations },
    reviewDiffOf(kind),
  );

describe('agent-operations-design O3c KPIツリー operations', () => {
  it('declares the model edit batch and reviews with its own entries diff', () => {
    const registry = createKindRegistry([registerKind(kpiTreeKind)]);
    expect(registry.operationsOf('kpi-tree').map((d) => d.id)).toEqual(['kpi.edits']);
    expect(reviewDiffOf(kind).domain).toBe('kpi-tree');
  });

  it('passes the shared conformance check on its own samples', async () => {
    expect(await kindConformanceProblems(kind)).toEqual([]);
  });

  it('reviews the example as changed properties of the named entry', async () => {
    const example = kpiTreeKind.operations!.conformance!.example!(base, []);
    const ready = await prepare(example!.operations);
    if (ready.status !== 'ready' || ready.review.review.status !== 'ready') throw ready;
    expect(ready.review.review.changes.length).toBeGreaterThan(0);
    expect(ready.review.review.changes.every((c) => c.kind === 'property')).toBe(true);
  });

  it('refuses malformed batches and edits the model refuses, before any change', async () => {
    const raw = (edits: string): OperationRequest => ({
      id: 'kpi.edits',
      version: '1.0.0',
      input: { edits },
    });
    expect(await prepare([raw('not json')])).toMatchObject({ reason: 'invalid-input' });
    expect(await prepare([raw('[]')])).toMatchObject({ reason: 'invalid-input' });
    expect(await prepare([editBatchRequest('kpi.edits', [{ type: 'nope' }])])).toMatchObject({
      status: 'refused',
    });
  });

  it('reviews a collection reorder (remove and put back) as an order change', async () => {
    const link = base.displayLinks[0];
    if (!link || base.displayLinks.length < 2) throw new Error('sample needs two display links');
    const ready = await prepare([
      editBatchRequest('kpi.edits', [
        { type: 'remove', collection: 'displayLinks', id: link.id },
        { type: 'put', collection: 'displayLinks', item: link },
      ]),
    ]);
    if (ready.status !== 'ready' || ready.review.review.status !== 'ready') throw ready;
    expect(ready.review.review.changes).toEqual([
      expect.objectContaining({ elementId: '', property: 'order', kind: 'property' }),
    ]);
  });
});
