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
import type { ConstructionDocument } from '@editor-platform/construction-core';
import { constructionKind } from '@editor-platform/construction/kind';

const kind = constructionKind as unknown as PrepareKind<ConstructionDocument>;
const base = constructionKind.operations!.conformance!.content();
const prepare = async (operations: OperationRequest[], content = base) =>
  prepareOperations(
    kind,
    { content, base: { artifactId: 'k', contentHash: await contentHash(content) } },
    { id: 'p', summary: '', platform: 'oep@test', operations },
    reviewDiffOf(kind),
  );

describe('agent-operations-design O4 Construction schedule operations', () => {
  it('declares one batch of typed operations and passes conformance', async () => {
    expect(constructionKind.operations!.declarations.map((d) => d.id)).toEqual([
      'construction.edits',
    ]);
    expect(await kindConformanceProblems(kind)).toEqual([]);
  });

  it('prepares the example as a reviewed change', async () => {
    const example = constructionKind.operations!.conformance!.example!(base, []);
    const ready = await prepare(example!.operations);
    if (ready.status !== 'ready') throw ready;
    expect(ready.review.review.status).toBe('ready');
  });

  it('refuses new items as not-writable and malformed edits as invalid input', async () => {
    expect(
      await prepare([
        editBatchRequest('construction.edits', [{ type: 'putCrane', crane: { id: 'new-crane' } }]),
      ]),
    ).toMatchObject({
      status: 'refused',
      reason: 'not-writable',
    });
    expect(await prepare([editBatchRequest('construction.edits', ['text'])])).toMatchObject({
      reason: 'invalid-input',
    });
  });
});
