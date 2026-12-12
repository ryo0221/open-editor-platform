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
import { whiteboardKind } from '@editor-platform/whiteboard/kind';
import { makeWhiteboardNode, type WhiteboardContent } from '@editor-platform/whiteboard/model';
import { whiteboardProposalDiff } from '@editor-platform/whiteboard/proposal-diff';

const kind = whiteboardKind as unknown as PrepareKind<WhiteboardContent>;
const base = whiteboardKind.operations!.conformance!.content();
const op = (id: string, input: Record<string, unknown>): OperationRequest => ({
  id,
  version: '1.0.0',
  input,
});
const prepare = async (operations: OperationRequest[]) =>
  prepareOperations(
    kind,
    { content: base, base: { artifactId: 'w', contentHash: await contentHash(base) } },
    { id: 'p', summary: '', platform: 'oep@test', operations },
    reviewDiffOf(kind),
  );

describe('agent-operations-design O3a Whiteboard operations', () => {
  it('declares node and connector operations and reviews with the Whiteboard diff', () => {
    const registry = createKindRegistry([registerKind(whiteboardKind)]);
    expect(registry.operationsOf('whiteboard').map((d) => d.id)).toEqual([
      'node.add',
      'node.move',
      'node.set-text',
      'node.delete',
      'edge.add',
    ]);
    expect(reviewDiffOf(kind)).toBe(whiteboardProposalDiff);
  });

  it('passes the shared conformance check on its own samples', async () => {
    expect(await kindConformanceProblems(kind)).toEqual([]);
  });

  it('shows a move in board px', async () => {
    const ready = await prepare([op('node.move', { node: 'idea', dx: 80, dy: 40 })]);
    if (ready.status !== 'ready' || ready.review.review.status !== 'ready') throw ready;
    expect(ready.review.review.changes).toEqual([
      expect.objectContaining({ elementId: 'idea', kind: 'move', units: 'board-px' }),
    ]);
  });

  it('refuses taken IDs, missing nodes, self connections and unknown node kinds', async () => {
    expect(
      await prepare([op('node.add', { id: 'idea', kind: 'sticky', text: 'x', x: 0, y: 0 })]),
    ).toMatchObject({ reason: 'invalid-input' });
    expect(await prepare([op('node.set-text', { node: 'nope', text: 'x' })])).toMatchObject({
      status: 'refused',
      index: 0,
    });
    expect(await prepare([op('edge.add', { id: 'e', from: 'idea', to: 'idea' })])).toMatchObject({
      status: 'refused',
    });
    expect(
      await prepare([op('node.add', { id: 'n', kind: 'image', text: 'x', x: 0, y: 0 })]),
    ).toMatchObject({ reason: 'invalid-input' });
  });

  it('keeps the board rules: locked or hidden nodes refuse, frames are not offered', async () => {
    const locked: WhiteboardContent = {
      ...base,
      nodes: base.nodes.map((n) => ({ ...n, locked: true })),
    };
    const run = async (operation: OperationRequest) =>
      prepareOperations(
        kind,
        { content: locked, base: { artifactId: 'w', contentHash: await contentHash(locked) } },
        { id: 'p', summary: '', platform: 'oep@test', operations: [operation] },
        reviewDiffOf(kind),
      );
    for (const operation of [
      op('node.move', { node: 'idea', dx: 1, dy: 1 }),
      op('node.set-text', { node: 'idea', text: 'x' }),
      op('node.delete', { node: 'idea' }),
    ])
      expect(await run(operation)).toMatchObject({ status: 'refused' });
    expect(
      await prepare([op('node.add', { id: 'f', kind: 'frame', text: '', x: 0, y: 0 })]),
    ).toMatchObject({ reason: 'invalid-input' });
    const ok = await prepare([op('node.set-text', { node: 'idea', text: 'Changed' })]);
    if (ok.status !== 'ready') throw ok;
    expect((ok.result as WhiteboardContent).nodes[0].text).toBe('Changed');
  });

  it('adds and moves like the Surface: Section membership follows the node, nested selections move once', async () => {
    const node = base.nodes[0];
    const sectioned: WhiteboardContent = {
      ...base,
      sections: [
        {
          id: 's1',
          title: 'A',
          background: '#fff',
          bounds: { x: 0, y: 0, width: 600, height: 600 },
        },
        {
          id: 's2',
          title: 'B',
          background: '#fff',
          bounds: { x: 2000, y: 0, width: 600, height: 600 },
        },
      ],
      nodes: [{ ...node, sectionId: 's1', bounds: { ...node.bounds, x: 100, y: 100 } }],
    };
    const ready = await prepareOperations(
      kind,
      { content: sectioned, base: { artifactId: 'w', contentHash: await contentHash(sectioned) } },
      {
        id: 'p',
        summary: '',
        platform: 'oep@test',
        operations: [op('node.move', { node: node.id, dx: 2000, dy: 0 })],
      },
      reviewDiffOf(kind),
    );
    if (ready.status !== 'ready') throw ready;
    expect((ready.result as WhiteboardContent).nodes[0].sectionId).toBe('s2');
    const added = await prepareOperations(
      kind,
      { content: sectioned, base: { artifactId: 'w', contentHash: await contentHash(sectioned) } },
      {
        id: 'p',
        summary: '',
        platform: 'oep@test',
        operations: [op('node.add', { id: 'in-b', kind: 'sticky', text: 'B', x: 2100, y: 100 })],
      },
      reviewDiffOf(kind),
    );
    if (added.status !== 'ready') throw added;
    expect((added.result as WhiteboardContent).nodes.at(-1)?.sectionId).toBe('s2');

    const sticky = (id: string, groupId?: string) => ({ ...node, id, groupId });
    const nested: WhiteboardContent = {
      ...base,
      nodes: [
        { ...makeWhiteboardNode('group'), id: 'outer' },
        { ...makeWhiteboardNode('group'), id: 'inner', groupId: 'outer' },
        sticky('leaf', 'inner'),
      ],
    };
    const example = whiteboardKind.operations!.conformance!.example!(nested, ['outer', 'leaf']);
    expect(example?.operations.map((o) => o.input)).toEqual([{ node: 'outer', dx: 80, dy: 40 }]);
  });
});
