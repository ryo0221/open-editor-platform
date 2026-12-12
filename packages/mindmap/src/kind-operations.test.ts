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
import { mindmapKind } from '@editor-platform/mindmap/kind';
import { createMindmap, type MindmapContent } from '@editor-platform/mindmap-core';

const kind = mindmapKind as unknown as PrepareKind<MindmapContent>;
const base = createMindmap('Plan');
const edit = (steps: unknown[]): OperationRequest => ({
  id: 'edit-branch',
  version: '1.1.0',
  input: { steps },
});
const prepare = async (operations: OperationRequest[]) =>
  prepareOperations(
    kind,
    { content: base, base: { artifactId: 'm', contentHash: await contentHash(base) } },
    { id: 'p', summary: '', platform: 'oep@test', operations },
    reviewDiffOf(kind),
  );
const NEW = `n-${'a'.repeat(32)}`;

describe('agent-operations-design O3a Mind Map operations', () => {
  it('declares the existing edit-branch proposal and reviews with the structural diff', () => {
    const registry = createKindRegistry([registerKind(mindmapKind)]);
    expect(registry.operationsOf('mindmap').map((d) => `${d.id}@${d.version}`)).toEqual([
      'edit-branch@1.1.0',
    ]);
    expect(reviewDiffOf(kind).domain).toBe('structure');
  });

  it('passes the shared conformance check on its own samples', async () => {
    expect(await kindConformanceProblems(kind)).toEqual([]);
  });

  it('shows an added branch keyed by its node ID', async () => {
    const ready = await prepare([
      edit([{ kind: 'add', parentId: base.rootId, id: NEW, text: 'Idea' }]),
    ]);
    if (ready.status !== 'ready' || ready.review.review.status !== 'ready') throw ready;
    expect(ready.review.review.changes.map((c) => c.property)).toContain(`/nodes/${NEW}`);
  });

  it('refuses branches without a fixed ID and steps on missing nodes before any change', async () => {
    expect(
      await prepare([edit([{ kind: 'add', parentId: base.rootId, text: 'Idea' }])]),
    ).toMatchObject({ reason: 'invalid-input', message: expect.stringContaining('step 0 (add)') });
    expect(
      await prepare([edit([{ kind: 'rename', id: `n-${'b'.repeat(32)}`, text: 'x' }])]),
    ).toMatchObject({ status: 'refused' });
  });
});
