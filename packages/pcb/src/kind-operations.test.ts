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
import type { PcbDocument } from '@editor-platform/pcb-core';
import { pcbKind } from '@editor-platform/pcb/kind';

const kind = pcbKind as unknown as PrepareKind<PcbDocument>;
const base = pcbKind.operations!.conformance!.content();
const prepare = async (operations: OperationRequest[], content = base) =>
  prepareOperations(
    kind,
    { content, base: { artifactId: 'k', contentHash: await contentHash(content) } },
    { id: 'p', summary: '', platform: 'oep@test', operations },
    reviewDiffOf(kind),
  );

describe('agent-operations-design O4 Circuit board operations', () => {
  it('declares one batch of typed operations and passes conformance', async () => {
    expect(pcbKind.operations!.declarations.map((d) => d.id)).toEqual(['pcb.edits']);
    expect(await kindConformanceProblems(kind)).toEqual([]);
  });

  it('prepares the example as a reviewed change', async () => {
    const example = pcbKind.operations!.conformance!.example!(base, []);
    const ready = await prepare(example!.operations);
    if (ready.status !== 'ready') throw ready;
    expect(ready.review.review.status).toBe('ready');
  });

  it('refuses new entities and unknown edits before running anything, and model refusals', async () => {
    expect(await prepare([editBatchRequest('pcb.edits', ['text'])])).toMatchObject({
      reason: 'invalid-input',
    });
    for (const edit of [{ type: 'setNets', nets: [] }, { type: 'nope' }])
      expect(await prepare([editBatchRequest('pcb.edits', [edit])])).toMatchObject({
        status: 'refused',
        reason: 'not-writable',
      });
    // A locked component stays where it is and is not deleted, as in the ordinary editor.
    const locked = structuredClone(base);
    const component = locked.components[0];
    component.locked = true;
    for (const edit of [
      {
        type: 'update',
        collection: 'components',
        entity: { ...component, at: [component.at[0] + 1, component.at[1]] },
      },
      { type: 'update', collection: 'components', entity: { ...component, locked: false } },
      { type: 'delete', ids: [component.id] },
    ])
      expect(await prepare([editBatchRequest('pcb.edits', [edit])], locked)).toMatchObject({
        status: 'refused',
        reason: 'not-writable',
      });
    const renamed = await prepare(
      [
        editBatchRequest('pcb.edits', [
          { type: 'update', collection: 'components', entity: { ...component, value: 'x' } },
        ]),
      ],
      locked,
    );
    expect(renamed.status).toBe('ready');
    expect(
      await prepare([editBatchRequest('pcb.edits', [{ type: 'delete', ids: ['missing'] }])]),
    ).toMatchObject({ status: 'refused' });
  });
});
