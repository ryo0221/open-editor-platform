import { describe, expect, it } from 'vitest';
import { contentHash } from '@editor-platform/artifact-core';
import { createKindRegistry, registerKind } from '@editor-platform/artifact-kinds';
import {
  kindConformanceProblems,
  prepareOperations,
  reviewDiffOf,
  type OperationRequest,
  type PrepareKind,
} from '@editor-platform/artifact-kinds/operations';
import { documentKind } from '@editor-platform/document/kind';
import { importMarkdown, type DocumentContent } from '@editor-platform/document/model';
import { documentProposalDiff } from '@editor-platform/document/proposal-diff';

const kind = documentKind as unknown as PrepareKind<DocumentContent>;
const base = documentKind.operations!.conformance!.content();
const op = (id: string, input: Record<string, unknown>): OperationRequest => ({
  id,
  version: '1.0.0',
  input,
});
const prepare = async (operations: OperationRequest[], content = base) =>
  prepareOperations(
    kind,
    { content, base: { artifactId: 'd', contentHash: await contentHash(content) } },
    { id: 'p', summary: '', platform: 'oep@test', operations },
    reviewDiffOf(kind),
  );
const texts = (d: unknown) => (d as DocumentContent).blocks.map((b) => [b.id, b.text]);

describe('agent-operations-design O3b Document operations', () => {
  it('declares engine operations and reviews with the Document diff', () => {
    const registry = createKindRegistry([registerKind(documentKind)]);
    expect(registry.operationsOf('document').map((d) => d.id)).toEqual([
      'text.replace',
      'block.insert',
      'block.delete',
      'block.move',
    ]);
    expect(reviewDiffOf(kind)).toBe(documentProposalDiff);
  });

  it('passes the shared conformance check on its own samples', async () => {
    expect(await kindConformanceProblems(kind)).toEqual([]);
  });

  it('replaces, inserts, moves and deletes through the engine', async () => {
    const ready = await prepare([
      op('text.replace', { segment: 'body', start: 6, end: 14, expected: 'the plan', text: 'it' }),
      op('block.insert', { id: 'h2', after: 'title', type: 'heading', level: 2, text: 'Goals' }),
      op('block.move', { block: 'body', delta: -1 }),
    ]);
    if (ready.status !== 'ready') throw ready;
    expect(texts(ready.result)).toEqual([
      ['title', 'Plan'],
      ['body', 'Draft it.'],
      ['h2', 'Goals'],
    ]);
    const gone = await prepare([op('block.delete', { block: 'body' })]);
    if (gone.status !== 'ready') throw gone;
    expect(texts(gone.result)).toEqual([['title', 'Plan']]);
  });

  it('refuses stale text, ranges outside the element, taken IDs and impossible moves', async () => {
    const replace = (input: Record<string, unknown>) =>
      prepare([
        op('text.replace', {
          segment: 'body',
          start: 0,
          end: 5,
          expected: 'Draft',
          text: 'X',
          ...input,
        }),
      ]);
    expect(await replace({ expected: 'Other' })).toMatchObject({ status: 'refused' });
    expect(await replace({ end: 500 })).toMatchObject({ status: 'refused' });
    expect(await replace({ segment: 'nope' })).toMatchObject({ status: 'refused' });
    expect(await replace({ start: 6, end: 2 })).toMatchObject({ reason: 'invalid-input' });
    expect(
      await prepare([op('block.insert', { id: 'body', type: 'paragraph', text: 'x' })]),
    ).toMatchObject({ reason: 'invalid-input' });
    expect(await prepare([op('block.move', { block: 'title', delta: -1 })])).toMatchObject({
      status: 'refused',
    });
    expect(
      await prepare([op('block.delete', { block: 'only' })], {
        schemaVersion: 2,
        blocks: [{ id: 'only', type: 'paragraph', text: '' }],
      }),
    ).toMatchObject({ status: 'refused' });
  });

  it('the demo example uppercases the selected range, else the first text element', () => {
    const example = documentKind.operations!.conformance!.example!;
    expect(
      example(
        base,
        ['body'],
        [{ artifactId: 'd', elementId: 'body', region: { type: 'text', start: 0, end: 5 } }],
      )?.operations,
    ).toEqual([
      op('text.replace', { segment: 'body', start: 0, end: 5, expected: 'Draft', text: 'DRAFT' }),
    ]);
    expect(example(base, [])?.operations).toEqual([
      op('text.replace', { segment: 'title', start: 0, end: 4, expected: 'Plan', text: 'PLAN' }),
    ]);
  });

  it('refuses IDs used anywhere in the engine document, and keeps formatting runs in the example', async () => {
    const imported = importMarkdown('# Plan\n\n- One\n- Two');
    const listed: DocumentContent = {
      ...imported,
      blocks: imported.blocks.map((b, n) =>
        n === 0 ? { ...b, id: 'title', rich: [{ text: 'Pl', bold: true }, { text: 'an' }] } : b,
      ),
    };
    const nested = [
      ...(await import('@editor-platform/document/text')).documentText(listed).segments,
    ].map((s) => s.id);
    expect(nested.filter((id) => !listed.blocks.some((b) => b.id === id)).length).toBe(2);
    for (const id of nested.filter((id) => id !== 'title'))
      expect(
        await prepare([op('block.insert', { id, type: 'paragraph', text: 'x' })], listed),
      ).toMatchObject({ reason: 'invalid-input' });
    const example = documentKind.operations!.conformance!.example!(listed, ['title']);
    expect(example?.operations).toEqual([
      op('text.replace', { segment: 'title', start: 2, end: 4, expected: 'an', text: 'AN' }),
      op('text.replace', { segment: 'title', start: 0, end: 2, expected: 'Pl', text: 'PL' }),
    ]);
    const ready = await prepare(example!.operations, listed);
    if (ready.status !== 'ready') throw ready;
    expect((ready.result as DocumentContent).blocks[0].rich).toEqual([
      { text: 'PL', bold: true },
      { text: 'AN' },
    ]);
  });
});
