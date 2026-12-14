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
import {
  createDesign,
  isDesignWithPaths,
  insertElement,
  type DesignContent,
} from '@editor-platform/design/model';

const kind = designKind as unknown as PrepareKind<DesignContent>;
const base = insertElement('rectangle', { id: 'box' }).apply(createDesign());
const op = (intents: unknown[]) => ({
  id: 'design.intents',
  version: '1.0.0',
  input: { intents: JSON.stringify(intents) },
});
describe('agent-operations-design O2 design.intents', () => {
  it('lists the declared operations and no content.patch', () => {
    const registry = createKindRegistry([registerKind(designKind)]);
    expect(registry.operationsOf('design').map((d) => d.id)).toEqual([
      'design.intents',
      'design.page-add',
      'design.panel-add',
      'design.dialogue-add',
      'design.dialogue-set',
    ]);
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

describe('native page operations', () => {
  const bounds = { x: 10, y: 10, width: 200, height: 120 };
  const add = (action: string, input: Record<string, unknown>) => ({
    id: 'design.' + action,
    version: '1.0.0',
    input,
  });
  const start = [
    add('page-add', { id: 'page', ...bounds }),
    add('panel-add', { id: 'panel', pageId: 'page', ...bounds }),
    add('dialogue-add', { id: 'line', parentId: 'panel', text: '台詞', ...bounds }),
    add('dialogue-set', { id: 'line', text: 'こんにちは' }),
  ];
  const run = async (content: DesignContent, operations: typeof start) =>
    prepareOperations(
      kind,
      { content, base: { artifactId: 'd', contentHash: await contentHash(content) } },
      { id: 'p', summary: '', platform: 'oep@test', operations },
      designCreativeProposalDiff,
    );
  it('keeps proposed panels inside the selected page in canvas coordinates', async () => {
    const panel = (rect: typeof bounds) => add('panel-add', { id: 'new', pageId: 'page', ...rect });
    const c = createDesign();
    expect((await run(c, [start[0], panel(bounds)])).status).toBe('ready');
    for (const outside of [{ x: 9 }, { y: 9 }, { width: 201 }, { height: 121 }, { x: 900 }]) {
      expect((await run(c, [start[0], panel({ ...bounds, ...outside })])).status).toBe('refused');
    }
  });
  it('refuses dialogue outside the page even through a panel or a pre-existing text target', async () => {
    for (const parentId of ['page', 'panel']) {
      const outside = add('dialogue-add', {
        id: 'outside',
        parentId,
        text: '台詞',
        ...bounds,
        x: 900,
      });
      expect((await run(createDesign(), [...start.slice(0, 2), outside])).status).toBe('refused');
    }
    const first = await run(createDesign(), start);
    if (first.status !== 'ready') throw Error(JSON.stringify(first));
    const outside = {
      ...first.result,
      elements: first.result.elements.map((e) =>
        e.id === 'line' ? { ...e, bounds: { ...bounds, x: 900 } } : e,
      ),
    };
    expect(isDesignWithPaths(outside)).toBe(true);
    expect((await run(outside, [add('dialogue-set', { id: 'line', text: '変更' })])).status).toBe(
      'refused',
    );
  });
  it('checks a clipping panel even when the dialogue fits on the page', async () => {
    const first = await run(createDesign(), start.slice(0, 2));
    if (first.status !== 'ready') throw Error(JSON.stringify(first));
    const clipped = {
      ...first.result,
      elements: first.result.elements.map((e) =>
        e.id === 'panel' ? { ...e, clipContent: true, bounds: { ...bounds, width: 100 } } : e,
      ),
    };
    expect(isDesignWithPaths(clipped)).toBe(true);
    expect((await run(clipped, [start[2]])).status).toBe('refused');
    const fits = add('dialogue-add', {
      id: 'line',
      parentId: 'panel',
      text: '台詞',
      ...bounds,
      width: 100,
    });
    expect((await run(clipped, [fits])).status).toBe('ready');
  });
  it.each(['hidden', 'locked'])(
    'respects %s from a shared style on the target or an ancestor',
    async (flag) => {
      const first = await run(createDesign(), start);
      if (first.status !== 'ready') throw Error(JSON.stringify(first));
      for (const id of ['page', 'panel', 'line']) {
        const styled = {
          ...first.result,
          styles: [{ id: 'protected', name: 'protected', appearance: { [flag]: true } }],
          elements: first.result.elements.map((e) =>
            e.id === id ? { ...e, styleId: 'protected' } : e,
          ),
        };
        expect(isDesignWithPaths(styled)).toBe(true);
        const change = add('dialogue-set', { id: 'line', text: '変更' });
        expect((await run(styled, [change])).status).toBe('refused');
        expect((await run(first.result, [change])).status).toBe('ready');
      }
    },
  );
  it('replays the same page, panel and text, guarding scope and locks after each operation', async () => {
    const c = createDesign();
    const first = await run(c, start);
    if (first.status !== 'ready') throw Error(JSON.stringify(first));
    expect(first.result.elements.find((e) => e.id === 'line')?.text).toBe('こんにちは');
    expect(first.result.pagination?.pages[0].panelIds).toEqual(['panel']);
    expect(await run(c, start)).toMatchObject({ status: 'ready', result: first.result });
    const frozen = {
      ...first.result,
      elements: first.result.elements.map((e) => (e.id === 'page' ? { ...e, locked: true } : e)),
    };
    expect((await run(frozen, [start[3]])).status).toBe('refused');
    expect((await run(first.result, [start[1]])).status).toBe('refused');
    expect((await run(first.result, [op([{ type: 'delete', ids: ['line'] }])])).status).toBe(
      'refused',
    );
    expect((await run(c, [start[0], start[2]])).status).toBe('refused');
    expect(c).toEqual(createDesign());
  });
});
