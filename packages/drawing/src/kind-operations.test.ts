import { describe, expect, it } from 'vitest';
import { contentHash } from '@editor-platform/artifact-core';
import {
  editBatchRequest,
  kindConformanceProblems,
  prepareOperations,
  recheckPrepared,
  reviewDiffOf,
  type OperationRequest,
  type PrepareKind,
} from '@editor-platform/artifact-kinds/operations';
import type { DrawingDocument } from '@editor-platform/drawing-core';
import { drawingKind } from '@editor-platform/drawing/kind';

const kind = drawingKind as unknown as PrepareKind<DrawingDocument>;
const base = drawingKind.operations!.conformance!.content();
const prepare = async (operations: OperationRequest[], content = base) =>
  prepareOperations(
    kind,
    { content, base: { artifactId: 'k', contentHash: await contentHash(content) } },
    { id: 'p', summary: '', platform: 'oep@test', operations },
    reviewDiffOf(kind),
  );

describe('agent-operations-design O4 Drawing operations', () => {
  it('declares one batch of typed operations and passes conformance', async () => {
    expect(drawingKind.operations!.declarations.map((d) => d.id)).toEqual(['drawing.edits']);
    expect(await kindConformanceProblems(kind)).toEqual([]);
  });

  it('prepares the example as a reviewed change', async () => {
    const example = drawingKind.operations!.conformance!.example!(base, []);
    const ready = await prepare(example!.operations);
    if (ready.status !== 'ready') throw ready;
    expect(ready.review.review.status).toBe('ready');
  });

  it('refuses new entities and unknown edits before running anything, and model refusals', async () => {
    expect(await prepare([editBatchRequest('drawing.edits', ['text'])])).toMatchObject({
      reason: 'invalid-input',
    });
    for (const edit of [
      { type: 'addView', view: {} },
      { type: 'nope' },
      {
        type: 'updateSheet',
        sheet: { ...base.sheets[0], title: { ...base.sheets[0].title, approvedBy: 'AI' } },
      },
      { type: 'updateSheet', sheet: { ...base.sheets[0], revisions: [] } },
      { type: 'updateAnnotation', annotation: { ...base.annotations[0], id: 'other' } },
      { type: 'move', ids: ['note-1'], delta: [1] },
    ])
      expect(await prepare([editBatchRequest('drawing.edits', [edit])])).toMatchObject({
        status: 'refused',
        reason: 'not-writable',
      });
    expect(
      await prepare([editBatchRequest('drawing.edits', [{ type: 'delete', ids: ['missing'] }])]),
    ).toMatchObject({ status: 'refused' });
    // Deleting every sheet is the model's own refusal.
    expect(
      await prepare([
        editBatchRequest('drawing.edits', [{ type: 'delete', ids: ['sheet-1', 'sheet-2'] }]),
      ]),
    ).toMatchObject({ status: 'refused' });
  });

  it('moves a note and changes the title on the sheet', async () => {
    const sheet = { ...base.sheets[0], title: { ...base.sheets[0].title, title: '地板' } };
    const ready = await prepare([
      editBatchRequest('drawing.edits', [
        { type: 'move', ids: ['note-1'], delta: [5, 0] },
        { type: 'updateSheet', sheet },
      ]),
    ]);
    if (ready.status !== 'ready') throw ready;
    expect(ready.result.annotations[0].at).toEqual([35, 60]);
    expect(ready.result.sheets[0].title.title).toBe('地板');
  });

  it('keeps the human record through any edit: deleting a sheet that holds it is refused (Ryo on #188)', async () => {
    expect(
      await prepare([editBatchRequest('drawing.edits', [{ type: 'delete', ids: ['sheet-1'] }])]),
    ).toMatchObject({ status: 'refused', reason: 'not-writable' });
    // A sheet without a checker, approver or revisions may go.
    const ready = await prepare([
      editBatchRequest('drawing.edits', [{ type: 'delete', ids: ['sheet-2'] }]),
    ]);
    expect(ready.status).toBe('ready');
    // Adding an approver to an empty sheet is refused too.
    const sheet = base.sheets[1];
    expect(
      await prepare([
        editBatchRequest('drawing.edits', [
          { type: 'updateSheet', sheet: { ...sheet, title: { ...sheet.title, approvedBy: 'AI' } } },
        ]),
      ]),
    ).toMatchObject({ status: 'refused', reason: 'not-writable' });
  });

  it('compares the revision table by content, not key order: a rename prepares and rechecks', async () => {
    const sheet = base.sheets[0];
    const reordered = sheet.revisions.map(({ by, description, date, mark, id }) => ({
      by,
      description,
      date,
      mark,
      id,
    }));
    const content = { ...base, sheets: [{ ...sheet, revisions: reordered }, base.sheets[1]] };
    const renamed = { ...content.sheets[0], name: '地板（改）', revisions: sheet.revisions };
    const ready = await prepare(
      [editBatchRequest('drawing.edits', [{ type: 'updateSheet', sheet: renamed }])],
      content,
    );
    if (ready.status !== 'ready') throw ready;
    const base2 = { artifactId: 'k', contentHash: await contentHash(content) };
    const recheck = await recheckPrepared(
      kind,
      ready.record,
      { content, base: base2 },
      'oep@test',
      reviewDiffOf(kind),
    );
    expect(recheck.ok).toBe(true);
  });
});
