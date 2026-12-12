import { describe, expect, it } from 'vitest';
import { contentHash } from '@editor-platform/artifact-core';
import { createKindRegistry, registerKind } from '@editor-platform/artifact-kinds';
import {
  kindConformanceProblems,
  reviewDiffOf,
  prepareOperations,
  type PrepareKind,
} from '@editor-platform/artifact-kinds/operations';
import { designCreativeProposalDiff } from '@editor-platform/design/creative-proposal-diff';
import { designKind } from '@editor-platform/design/kind';
import { createDesign, insertElement, type DesignContent } from '@editor-platform/design/model';

const kind = designKind as unknown as PrepareKind<DesignContent>;
const base = insertElement('rectangle', { id: 'box' }).apply(createDesign());
const op = (intents: unknown[]) => ({
  id: 'design.intents',
  version: '1.0.0',
  input: { intents: JSON.stringify(intents) },
});
describe('agent-operations-design O2 design.intents', () => {
  it('lists the declared operation and no content.patch', () => {
    const registry = createKindRegistry([registerKind(designKind)]);
    expect(registry.operationsOf('design').map((d) => d.id)).toEqual(['design.intents']);
  });

  it('passes the shared conformance check on its own samples and the Design domain diff', async () => {
    expect(reviewDiffOf(kind)).toBe(designCreativeProposalDiff);
    expect(await kindConformanceProblems(kind)).toEqual([]);
  });

  it('refuses intents that would get random IDs, and Design rule failures, before any change', async () => {
    const run = async (operations: ReturnType<typeof op>[]) =>
      prepareOperations(
        kind,
        { content: base, base: { artifactId: 'd', contentHash: await contentHash(base) } },
        { id: 'p', summary: '', platform: 'oep@test', operations },
        designCreativeProposalDiff,
      );
    expect(await run([op([{ type: 'insert', elementType: 'text' }])])).toMatchObject({
      reason: 'invalid-input',
      message: 'intent 0 (insert) needs options.id',
    });
    expect(
      await run([op([{ type: 'update', id: 'missing', patch: { name: 'x' } }])]),
    ).toMatchObject({
      status: 'refused',
      index: 0,
    });
    expect(await run([op([{ type: 'nope' }])])).toMatchObject({ reason: 'invalid-input' });
  });
});
