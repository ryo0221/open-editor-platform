import { describe, expect, it } from 'vitest';
import { contentHash } from '@editor-platform/artifact-core';
import {
  editBatchRequest,
  kindConformanceProblems,
  prepareOperations,
  reviewDiffOf,
  type OperationRequest,
  type PrepareKind,
} from '@editor-platform/artifact-kinds/operations';
import type { BimDocument } from '@editor-platform/bim-core';
import { bimKind } from '@editor-platform/bim/kind';

const kind = bimKind as unknown as PrepareKind<BimDocument>;
const base = bimKind.operations!.conformance!.content();
const prepare = async (operations: OperationRequest[], content = base) =>
  prepareOperations(
    kind,
    { content, base: { artifactId: 'k', contentHash: await contentHash(content) } },
    { id: 'p', summary: '', platform: 'oep@test', operations },
    reviewDiffOf(kind),
  );

describe('agent-operations-design O4 Building operations', () => {
  it('declares one batch of typed operations and passes conformance', async () => {
    expect(bimKind.operations!.declarations.map((d) => d.id)).toEqual(['bim.edits']);
    expect(await kindConformanceProblems(kind)).toEqual([]);
  });

  it('prepares the example as a reviewed change', async () => {
    const example = bimKind.operations!.conformance!.example!(base, []);
    const ready = await prepare(example!.operations);
    if (ready.status !== 'ready') throw ready;
    expect(ready.review.review.status).toBe('ready');
  });

  it('refuses new entities and unknown edits before running anything, and model refusals', async () => {
    expect(await prepare([editBatchRequest('bim.edits', ['text'])])).toMatchObject({
      reason: 'invalid-input',
    });
    for (const edit of [{ type: 'insert', entities: {} }, { type: 'nope' }])
      expect(await prepare([editBatchRequest('bim.edits', [edit])])).toMatchObject({
        status: 'refused',
        reason: 'not-writable',
      });
    // Cameras are not an open collection, even replaced by an existing ID.
    expect(
      await prepare([
        editBatchRequest('bim.edits', [
          { type: 'update', collection: 'cameras', entity: { id: 'c' } },
        ]),
      ]),
    ).toMatchObject({ status: 'refused', reason: 'not-writable' });
    expect(
      await prepare([editBatchRequest('bim.edits', [{ type: 'delete', ids: ['missing'] }])]),
    ).toMatchObject({ status: 'refused' });
  });
});
