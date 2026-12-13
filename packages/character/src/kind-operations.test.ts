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
import type { CharacterDocument } from '@editor-platform/character-core';
import { characterKind } from '@editor-platform/character/kind';

const kind = characterKind as unknown as PrepareKind<CharacterDocument>;
const base = characterKind.operations!.conformance!.content();
const prepare = async (operations: OperationRequest[], content = base) =>
  prepareOperations(
    kind,
    { content, base: { artifactId: 'k', contentHash: await contentHash(content) } },
    { id: 'p', summary: '', platform: 'oep@test', operations },
    reviewDiffOf(kind),
  );

describe('agent-operations-design O4 Character operations', () => {
  it('declares one batch of typed operations and passes conformance', async () => {
    expect(characterKind.operations!.declarations.map((d) => d.id)).toEqual(['character.edits']);
    expect(await kindConformanceProblems(kind)).toEqual([]);
  });

  it('prepares the example as a reviewed change', async () => {
    const example = characterKind.operations!.conformance!.example!(base, []);
    const ready = await prepare(example!.operations);
    if (ready.status !== 'ready') throw ready;
    expect(ready.review.review.status).toBe('ready');
  });

  it('refuses new items as not-writable and malformed edits as invalid input', async () => {
    expect(
      await prepare([editBatchRequest('character.edits', [{ type: 'addPart', part: {} }])]),
    ).toMatchObject({
      status: 'refused',
      reason: 'not-writable',
    });
    expect(await prepare([editBatchRequest('character.edits', ['text'])])).toMatchObject({
      reason: 'invalid-input',
    });
  });
});
