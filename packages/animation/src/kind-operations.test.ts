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
import { createAnimationLayer2, type AnimationContent2 } from '@editor-platform/animation-core/v2';
import { animationKind } from '@editor-platform/animation/kind';
import { animationChangeProblems } from './kind-operations';

const kind = animationKind as unknown as PrepareKind<AnimationContent2>;
const base = animationKind.operations!.conformance!.content();
const prepare = async (operations: OperationRequest[], content = base) =>
  prepareOperations(
    kind,
    { content, base: { artifactId: 'k', contentHash: await contentHash(content) } },
    { id: 'p', summary: '', platform: 'oep@test', operations },
    reviewDiffOf(kind),
  );

describe('agent-operations-design O4 Animation operations', () => {
  it('declares one batch of typed operations and passes conformance', async () => {
    expect(animationKind.operations!.declarations.map((d) => d.id)).toEqual(['animation.edits']);
    expect(await kindConformanceProblems(kind)).toEqual([]);
  });

  it('prepares the example as a reviewed change', async () => {
    const example = animationKind.operations!.conformance!.example!(base, []);
    const ready = await prepare(example!.operations);
    if (ready.status !== 'ready') throw ready;
    expect(ready.review.review.status).toBe('ready');
  });

  it('refuses new entities and unknown edits before running anything, and model refusals', async () => {
    expect(await prepare([editBatchRequest('animation.edits', ['text'])])).toMatchObject({
      reason: 'invalid-input',
    });
    for (const edit of [
      { type: 'layer.insert', compositionId: 'root', layer: {} },
      { type: 'content.set', field: 'assets', value: [] },
      { type: 'nope' },
      { type: 'layer.patch', compositionId: 'root', id: 'box', patch: { locked: true } },
      {
        type: 'track.put',
        compositionId: 'root',
        track: { ...base.compositions[0].tracks[0], id: 'new' },
      },
    ])
      expect(await prepare([editBatchRequest('animation.edits', [edit])])).toMatchObject({
        status: 'refused',
        reason: 'not-writable',
      });
    expect(
      await prepare([
        editBatchRequest('animation.edits', [
          { type: 'layer.remove', compositionId: 'root', id: 'missing' },
        ]),
      ]),
    ).toMatchObject({ status: 'refused' });
  });

  it('retimes keys and changes a track in one batch', async () => {
    const track = base.compositions[0].tracks[0];
    const ready = await prepare([
      editBatchRequest('animation.edits', [
        {
          type: 'keys.move',
          compositionId: 'root',
          keys: [{ trackId: 'box-x', keyId: 'k2' }],
          delta: 24000,
        },
        {
          type: 'track.put',
          compositionId: 'root',
          track: {
            ...track,
            keys: [track.keys[0], { ...track.keys[1], tick: 264000, value: 500 }],
          },
        },
      ]),
    ]);
    if (ready.status !== 'ready') throw ready;
    expect(ready.result.compositions[0].tracks[0].keys[1]).toMatchObject({
      tick: 264000,
      value: 500,
    });
  });

  it('leaves layers under a locked group out of the example', async () => {
    const content = structuredClone(base) as AnimationContent2;
    const root = content.compositions[0];
    root.layers.unshift({ ...createAnimationLayer2('group', 'g', root.duration), locked: true });
    root.layers.push({ ...createAnimationLayer2('rect', 'child', root.duration), parentId: 'g' });
    const example = animationKind.operations!.conformance!.example!(content, ['child']);
    const ready = await prepare(example!.operations, content);
    if (ready.status !== 'ready') throw ready;
    expect(
      (ready.result as AnimationContent2).compositions[0].layers.find((l) => l.id === 'box')!.name,
    ).toBe('Box (agent)');
  });

  it('checks each edit after the ones before it: a removed track cannot come back as new', async () => {
    const track = (base as AnimationContent2).compositions[0].tracks[0];
    expect(
      await prepare([
        editBatchRequest('animation.edits', [
          { type: 'track.remove', compositionId: 'root', id: track.id },
          { type: 'track.put', compositionId: 'root', track: { ...track, property: 'y' } },
        ]),
      ]),
    ).toMatchObject({ status: 'refused', reason: 'not-writable' });
  });

  it('keeps public inputs, sources and assets: removing the layer they hang on is refused (Ryo on #188)', async () => {
    const content = structuredClone(base) as AnimationContent2;
    const root = content.compositions[0];
    root.layers.push({ ...createAnimationLayer2('rect', 'plain', root.duration), name: 'Plain' });
    content.publicInputs.push({
      id: 'x',
      name: 'Box x',
      kind: 'number',
      default: 80,
      min: 0,
      max: 640,
      target: { compositionId: 'root', layerId: 'box', property: 'y' },
    });
    expect(animationKind.validate(content)).toBe(true);
    expect(
      await prepare(
        [
          editBatchRequest('animation.edits', [
            { type: 'layer.remove', compositionId: 'root', id: 'box' },
          ]),
        ],
        content,
      ),
    ).toMatchObject({ status: 'refused', reason: 'not-writable' });
    // A layer nothing hangs on is still removable.
    const ready = await prepare(
      [
        editBatchRequest('animation.edits', [
          { type: 'layer.remove', compositionId: 'root', id: 'plain' },
        ]),
      ],
      content,
    );
    expect(ready.status).toBe('ready');
    const before = structuredClone(content);
    for (const field of ['sources', 'assets'] as const) {
      const after = structuredClone(content);
      (after[field] as unknown[]) = [];
      (before[field] as unknown[]) = [{ id: 'kept' }];
      expect(animationChangeProblems(before, after)).toEqual([
        `the animation's ${field} stay with people (this change would drop or alter them)`,
      ]);
      before[field] = content[field] as never;
    }
  });
});
