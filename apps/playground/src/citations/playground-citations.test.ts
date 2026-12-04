import { describe, expect, it } from 'vitest';
import { contentHash, MemoryStorage } from '@editor-platform/artifact-core';
import { png } from '@editor-platform/artifact-references/testing/png';
import type { EditorCommand } from '@editor-platform/editor-core';
import {
  captureSlideCitations,
  placeSlideCitation,
  type SlideCitationInserter,
  type SlideContent,
} from '@editor-platform/slide';
import type { StructuredData } from '@editor-platform/structured-data';
import {
  captureDocumentCitations,
  placeDocumentCitation,
  type DocumentContent,
} from '@editor-platform/document';
import type { StoredArtifact } from '../model';
import type { StoredCitation, StoredCitationOperation } from './local-host';
import { playgroundCitations } from './playground-citations';

const data: StructuredData = {
  schemaVersion: 4,
  columns: [
    { id: 'name', name: 'Part', type: 'text' },
    { id: 'mass', name: 'Mass', type: 'number', unit: 'kg' },
  ],
  rows: [{ id: 'r1', values: { name: 'Bolt', mass: 12.5 } }],
};
const deck: SlideContent = {
  schemaVersion: 2,
  width: 960,
  height: 540,
  slides: [{ id: 's1', title: 'One', background: '#fff', objects: [] }],
};

async function setup(
  options: { unsavedData?: boolean; renderer?: () => boolean; document?: DocumentContent } = {},
) {
  const dataRecord = {
    id: 'data-1',
    kind: 'data',
    name: 'Parts',
    draft: { content: data },
    versions: [{ versionId: 'v1', contentHash: await contentHash(data), content: data }],
  } as unknown as StoredArtifact;
  let deckRecord = {
    id: 'deck-1',
    kind: options.document ? 'document' : 'slide',
    name: 'Deck',
    draft: { content: options.document ?? deck },
    versions: [],
  } as unknown as StoredArtifact;
  // The open session of the deck: its content and revision.
  const session = { content: (options.document ?? deck) as SlideContent, sequence: 0 };
  const apply = (command: EditorCommand<SlideContent>) => {
    session.content = command.apply(session.content);
    session.sequence++;
    return true;
  };
  const stores = {
    citations: new MemoryStorage<StoredCitation>(),
    operations: new MemoryStorage<StoredCitationOperation>(),
  };
  let n = 0;
  const deps: Parameters<typeof playgroundCitations>[0] = {
    records: () => [dataRecord, deckRecord],
    // What storage holds: the deck's saved versions, and Data unless its write failed.
    saved: () => (options.unsavedData ? [deckRecord] : [dataRecord, deckRecord]),
    editing: (id) =>
      id === 'deck-1'
        ? { content: () => session.content, revision: `s:${session.sequence}` }
        : undefined,
    renderer: async () => {
      if (options.renderer && !options.renderer()) throw new Error('fonts unavailable');
      return {
        render: async (_svg, w, h) => png(Math.min(w, 32), Math.min(h, 32)),
        requires: [{ name: 'resvg-wasm', digest: 'a'.repeat(64) }],
      };
    },
    stores: () => stores,
    decodeImage: async () => undefined,
    newHandle: () => `h${++n}`,
    exclusive: (f) => f(),
  };
  const citations = playgroundCitations(deps);
  const save = async (versionId: string) => {
    deckRecord = {
      ...deckRecord,
      versions: [
        ...deckRecord.versions,
        { versionId, contentHash: await contentHash(session.content), content: session.content },
      ],
    } as StoredArtifact;
    await citations.retain('deck-1', versionId);
  };
  return { citations, session, apply, stores, save, deps };
}

describe('Playground citations (O2d-3)', () => {
  it('lists saved Data, issues a value citation into the deck, resolves it, and keeps it on save', async () => {
    const t = await setup();
    const connection = t.citations.connection('deck-1', { insert: true });
    const inserter = connection.inserter as SlideCitationInserter;
    expect(inserter.sources()).toEqual([{ artifactId: 'data-1', label: 'Parts' }]);
    const choices = await inserter.targets('data-1', new AbortController().signal);
    const cell = choices.find((c) => c.usage === 'value')!;
    expect(cell.label).toMatch(/^セルの値: /);
    expect(choices.some((c) => c.usage === 'display')).toBe(true);
    const objectId = await placeSlideCitation({
      slideId: 's1',
      sourceArtifactId: 'data-1',
      choice: cell,
      connection: { ...connection, inserter },
      content: () => t.session.content,
      apply: t.apply,
      signal: new AbortController().signal,
    });
    const object = t.session.content.slides[0].objects.find((o) => o.id === objectId)!;
    expect(t.session.content.schemaVersion).toBe(4);
    expect(object.citation?.handle).toBe('h1');
    const drawn = await captureSlideCitations(
      t.session.content,
      connection,
      'export',
      new AbortController().signal,
    );
    expect(drawn.get(object)).toEqual({ status: 'ready', text: '12.5 kg' });
    expect(await t.citations.preflight('deck-1', t.session.content)).toEqual([]);
    await t.save('d1');
    expect(await t.stores.citations.get('h1')).toMatchObject({
      state: 'committed',
      versions: ['d1'],
    });
  });

  it('discards the handle when the deck changed while it was issued', async () => {
    const t = await setup();
    const connection = t.citations.connection('deck-1', { insert: true });
    const inserter = connection.inserter!;
    const [first] = await inserter.targets('data-1', new AbortController().signal);
    const racing: SlideCitationInserter = {
      ...inserter,
      async issue(request, signal) {
        const issued = await inserter.issue(request, signal);
        // Another edit lands after the handle is issued, before it is placed.
        t.session.sequence++;
        return issued;
      },
    };
    await expect(
      placeSlideCitation({
        slideId: 's1',
        sourceArtifactId: 'data-1',
        choice: first,
        connection: { ...connection, inserter: racing },
        content: () => t.session.content,
        apply: t.apply,
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow(/デッキが変わりました/);
    expect(t.session.content.slides[0].objects).toEqual([]);
    expect(await t.stores.citations.list()).toEqual([]);
  });

  it('refuses to save a deck whose citation ID and handle are not the pair issued', async () => {
    const t = await setup();
    const connection = t.citations.connection('deck-1', { insert: true });
    const inserter = connection.inserter!;
    const choices = await inserter.targets('data-1', new AbortController().signal);
    const signal = new AbortController().signal;
    for (const choice of [choices[0], choices.find((c) => c.usage === 'value')!])
      await placeSlideCitation({
        slideId: 's1',
        sourceArtifactId: 'data-1',
        choice,
        connection: { ...connection, inserter },
        content: () => t.session.content,
        apply: t.apply,
        signal,
      });
    const swapped = structuredClone(t.session.content);
    const [a, b] = swapped.slides[0].objects;
    [a.citation!.handle, b.citation!.handle] = [b.citation!.handle, a.citation!.handle];
    expect(await t.citations.preflight('deck-1', swapped)).toHaveLength(2);
  });

  it('offers only Data versions that reached storage', async () => {
    const t = await setup({ unsavedData: true });
    const inserter = t.citations.connection('deck-1', { insert: true }).inserter!;
    expect(inserter.sources()).toEqual([]);
    expect(await inserter.targets('data-1', new AbortController().signal)).toEqual([]);
  });

  it('resolves retained citations when the projector cannot load', async () => {
    let load = true;
    const t = await setup({ renderer: () => load });
    const connection = t.citations.connection('deck-1', { insert: true });
    const inserter = connection.inserter!;
    const cell = (await inserter.targets('data-1', new AbortController().signal)).find(
      (c) => c.usage === 'value',
    )!;
    await placeSlideCitation({
      slideId: 's1',
      sourceArtifactId: 'data-1',
      choice: cell,
      connection: { ...connection, inserter },
      content: () => t.session.content,
      apply: t.apply,
      signal: new AbortController().signal,
    });
    // A fresh tab where the renderer or fonts fail to load.
    load = false;
    const other = playgroundCitations({
      ...t.deps,
      renderer: async () => {
        throw new Error('fonts unavailable');
      },
    });
    const drawn = await captureSlideCitations(
      t.session.content,
      other.connection('deck-1', { insert: false }),
      'display',
      new AbortController().signal,
    );
    expect([...drawn.values()]).toEqual([{ status: 'ready', text: '12.5 kg' }]);
  });
});

describe('Playground citations into a Document (O2e-2)', () => {
  it('issues a value at the caret and a figure after a block, exports them, and keeps them on save', async () => {
    const doc: DocumentContent = {
      schemaVersion: 2,
      blocks: [{ id: 'p', type: 'paragraph', text: 'Mass ', rich: [{ text: 'Mass ' }] }],
    };
    const t = await setup({ document: doc });
    const session = t.session as unknown as { content: DocumentContent; sequence: number };
    const apply = (command: EditorCommand<DocumentContent>) => {
      session.content = command.apply(session.content);
      session.sequence++;
      return true;
    };
    const connection = t.citations.document('deck-1', { insert: true });
    const inserter = connection.inserter!;
    const choices = await inserter.targets('data-1', new AbortController().signal);
    const signal = new AbortController().signal;
    const place = (usage: 'value' | 'display', caret: object) =>
      placeDocumentCitation({
        caret: { inText: true, ...caret },
        sourceArtifactId: 'data-1',
        choice: choices.find((c) => c.usage === usage)!,
        connection: { ...connection, inserter },
        content: () => session.content,
        apply,
        signal,
      });
    const inline = await place('value', { blockId: 'p', textOffset: 5 });
    const figure = await place('display', { blockId: 'p' });
    expect(session.content.schemaVersion).toBe(3);
    expect(session.content.blocks.map((b) => b.id)).toEqual(['p', figure]);
    expect(session.content.blocks[0].rich?.[1].citedValue?.id).toBe(inline);
    const exported = await captureDocumentCitations(session.content, connection, signal);
    expect(exported.blocks[0].text).toBe('Mass 12.5 kg');
    expect(exported.blocks[1].src).toMatch(/^data:image\/png/);
    expect(await t.citations.preflight('deck-1', session.content)).toEqual([]);
    await t.save('d1');
    expect(await t.stores.citations.get('h1')).toMatchObject({
      state: 'committed',
      versions: ['d1'],
    });
  });
});
