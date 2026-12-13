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
import type { LadderDocument } from '@editor-platform/ladder-core';
import { ladderKind } from '@editor-platform/ladder/kind';

const kind = ladderKind as unknown as PrepareKind<LadderDocument>;
const base = ladderKind.operations!.conformance!.content();
const prepare = async (operations: OperationRequest[], content = base) =>
  prepareOperations(
    kind,
    { content, base: { artifactId: 'k', contentHash: await contentHash(content) } },
    { id: 'p', summary: '', platform: 'oep@test', operations },
    reviewDiffOf(kind),
  );

describe('agent-operations-design O4 Ladder operations', () => {
  it('declares one batch of typed operations and passes conformance', async () => {
    expect(ladderKind.operations!.declarations.map((d) => d.id)).toEqual(['ladder.edits']);
    expect(await kindConformanceProblems(kind)).toEqual([]);
  });

  it('prepares the example as a reviewed change', async () => {
    const example = ladderKind.operations!.conformance!.example!(base, []);
    const ready = await prepare(example!.operations);
    if (ready.status !== 'ready') throw ready;
    expect(ready.review.review.status).toBe('ready');
  });

  it('refuses new entities and unknown edits before running anything, and model refusals', async () => {
    expect(await prepare([editBatchRequest('ladder.edits', ['text'])])).toMatchObject({
      reason: 'invalid-input',
    });
    for (const edit of [
      { type: 'insertRung', rung: {}, index: 0 },
      { type: 'batch', ops: [] },
      { type: 'nope' },
    ])
      expect(await prepare([editBatchRequest('ladder.edits', [edit])])).toMatchObject({
        status: 'refused',
        reason: 'not-writable',
      });
    expect(
      await prepare([
        editBatchRequest('ladder.edits', [{ type: 'deleteRungs', ids: ['missing'] }]),
      ]),
    ).toMatchObject({ status: 'refused' });
    expect(
      await prepare([
        editBatchRequest('ladder.edits', [
          { type: 'updateRungs', rungs: [{ ...base.rungs[0], id: 'new' }] },
        ]),
      ]),
    ).toMatchObject({ status: 'refused', reason: 'not-writable' });
  });
});
