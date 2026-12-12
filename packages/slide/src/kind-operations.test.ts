import { describe, expect, it } from 'vitest';
import { contentHash } from '@editor-platform/artifact-core';
import { createKindRegistry, registerKind } from '@editor-platform/artifact-kinds';
import {
  kindConformanceProblems,
  prepareOperations,
  reviewDiffOf,
  structuralDiff,
  type OperationRequest,
  type PrepareKind,
} from '@editor-platform/artifact-kinds/operations';
import { slideKind } from '@editor-platform/slide/kind';
import type { SlideContent } from '@editor-platform/slide/model';

const kind = slideKind as unknown as PrepareKind<SlideContent>;
const base = slideKind.operations!.conformance!.content();
const op = (id: string, input: Record<string, unknown>): OperationRequest => ({
  id,
  version: '1.0.0',
  input,
});
const prepare = async (operations: OperationRequest[], content = base) =>
  prepareOperations(
    kind,
    { content, base: { artifactId: 's', contentHash: await contentHash(content) } },
    { id: 'p', summary: '', platform: 'oep@test', operations },
    reviewDiffOf(kind),
  );

describe('agent-operations-design O3b Slide Deck operations', () => {
  it('declares page and object operations and reviews with the shared structural diff', () => {
    const registry = createKindRegistry([registerKind(slideKind)]);
    expect(registry.operationsOf('slide').map((d) => d.id)).toEqual([
      'slide.add',
      'slide.set-title',
      'object.add',
      'object.set-text',
      'object.move',
      'object.delete',
    ]);
    expect(reviewDiffOf(kind).domain).toBe(structuralDiff().domain);
  });

  it('passes the shared conformance check on its own samples', async () => {
    expect(await kindConformanceProblems(kind)).toEqual([]);
  });

  it('adds pages and objects with their IDs, sets text, moves and deletes', async () => {
    const ready = await prepare([
      op('slide.add', { id: 's2', title: 'Next' }),
      op('object.add', {
        slide: 's2',
        id: 'box',
        type: 'shape',
        text: '',
        x: 10,
        y: 20,
        width: 30,
        height: 40,
      }),
      op('object.set-text', { slide: 's1', object: 'headline', text: 'Plan (agent)' }),
      op('object.move', { slide: 's2', object: 'box', dx: 5, dy: 5 }),
    ]);
    if (ready.status !== 'ready') throw ready;
    const after = ready.result as SlideContent;
    expect(after.slides.map((s) => [s.id, s.title, s.objects.map((o) => o.id)])).toEqual([
      ['s1', 'Intro', ['headline']],
      ['s2', 'Next', ['box']],
    ]);
    expect(after.slides[0].objects[0].text).toBe('Plan (agent)');
    expect(after.slides[1].objects[0].bounds).toEqual({ x: 15, y: 25, width: 30, height: 40 });
    const gone = await prepare([op('object.delete', { slide: 's1', object: 'headline' })]);
    if (gone.status !== 'ready') throw gone;
    expect((gone.result as SlideContent).slides[0].objects).toEqual([]);
  });

  it('keeps the deck rules: locked objects, wrong slides, taken IDs refuse', async () => {
    const locked: SlideContent = {
      ...base,
      slides: base.slides.map((s) => ({
        ...s,
        objects: s.objects.map((o) => ({ ...o, locked: true })),
      })),
    };
    for (const operation of [
      op('object.set-text', { slide: 's1', object: 'headline', text: 'x' }),
      op('object.move', { slide: 's1', object: 'headline', dx: 1, dy: 0 }),
      op('object.delete', { slide: 's1', object: 'headline' }),
    ])
      expect(await prepare([operation], locked)).toMatchObject({ status: 'refused' });
    expect(
      await prepare([op('object.move', { slide: 'nope', object: 'headline', dx: 1, dy: 0 })]),
    ).toMatchObject({ status: 'refused' });
    expect(await prepare([op('slide.add', { id: 'headline', title: 'x' })])).toMatchObject({
      reason: 'invalid-input',
    });
    expect(await prepare([op('slide.set-title', { slide: 'nope', title: 'x' })])).toMatchObject({
      status: 'refused',
    });
  });
});
