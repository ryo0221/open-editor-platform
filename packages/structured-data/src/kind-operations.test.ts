import { describe, expect, it } from 'vitest';
import { contentHash } from '@editor-platform/artifact-core';
import { createKindRegistry, registerKind } from '@editor-platform/artifact-kinds';
import {
  kindConformanceProblems,
  prepareOperations,
  reviewDiffOf,
  type PrepareKind,
} from '@editor-platform/artifact-kinds/operations';
import { dataKind } from '@editor-platform/structured-data/kind';
import type { StructuredData } from '@editor-platform/structured-data/model';
import { dataProposalDiff } from '@editor-platform/structured-data/proposal-diff';

const kind = dataKind as unknown as PrepareKind<StructuredData>;
const base = dataKind.operations!.conformance!.content();
const op = (id: string, input: Record<string, string>) => ({ id, version: '1.0.0', input });
const prepare = async (operations: ReturnType<typeof op>[], content = base) =>
  prepareOperations(
    kind,
    { content, base: { artifactId: 'd', contentHash: await contentHash(content) } },
    { id: 'p', summary: '', platform: 'oep@test', operations },
    reviewDiffOf(kind),
  );

describe('agent-operations-design O3a Structured Data operations', () => {
  it('declares record and field operations, no content.patch, and reviews with the Data diff', () => {
    const registry = createKindRegistry([registerKind(dataKind)]);
    expect(registry.operationsOf('data').map((d) => d.id)).toEqual([
      'record.add',
      'record.set-field',
      'record.delete',
      'column.add',
    ]);
    expect(reviewDiffOf(kind)).toBe(dataProposalDiff);
  });

  it('passes the shared conformance check on its own samples', async () => {
    expect(await kindConformanceProblems(kind)).toEqual([]);
  });

  it('shows the change as record fields and applies typed values', async () => {
    const ready = await prepare([
      op('record.add', { id: 'r2' }),
      op('record.set-field', { record: 'r2', field: 'name', text: 'Build' }),
    ]);
    if (ready.status !== 'ready' || ready.review.review.status !== 'ready') throw ready;
    expect(ready.result.rows.map((r) => r.id)).toEqual(['r1', 'r2']);
    expect(ready.review.review.changes.map((c) => [c.elementId, c.kind])).toContainEqual([
      'r2',
      'added',
    ]);
  });

  it('refuses taken IDs, missing records, unknown or read-only fields and values the field rejects', async () => {
    expect(await prepare([op('record.add', { id: 'r1' })])).toMatchObject({
      reason: 'invalid-input',
    });
    expect(
      await prepare([op('record.set-field', { record: 'nope', field: 'name', text: 'x' })]),
    ).toMatchObject({ status: 'refused', index: 0 });
    expect(
      await prepare([op('record.set-field', { record: 'r1', field: 'nope', text: 'x' })]),
    ).toMatchObject({ status: 'refused' });
    expect(
      await prepare([op('record.set-field', { record: 'r1', field: 'status', text: 'Unknown' })]),
    ).toMatchObject({ status: 'refused' });
    expect(await prepare([op('record.delete', { record: 'nope' })])).toMatchObject({
      status: 'refused',
    });
    expect(
      await prepare([op('column.add', { id: 'name', name: 'Again', type: 'text' })]),
    ).toMatchObject({ reason: 'invalid-input' });
  });

  it('deletes like the Editor: incoming relations are cleared, required relations refuse', async () => {
    const linked = (required: boolean): StructuredData => ({
      schemaVersion: 2,
      columns: [
        { id: 'name', name: 'Task', type: 'text' },
        { id: 'after', name: 'After', type: 'relation', required },
      ],
      rows: [
        { id: 'r1', values: { name: 'Design', after: null } },
        { id: 'r2', values: { name: 'Build', after: 'r1' } },
      ],
    });
    const ready = await prepare([op('record.delete', { record: 'r1' })], linked(false));
    if (ready.status !== 'ready') throw ready;
    expect((ready.result as StructuredData).rows).toEqual([
      { id: 'r2', values: { name: 'Build', after: null } },
    ]);
    expect(await prepare([op('record.delete', { record: 'r1' })], linked(true))).toMatchObject({
      status: 'refused',
    });
    expect(
      await prepare(
        [op('record.set-field', { record: 'r1', field: 'after', text: 'missing' })],
        linked(false),
      ),
    ).toMatchObject({ status: 'refused' });
  });
});
