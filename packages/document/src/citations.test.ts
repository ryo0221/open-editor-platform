import { describe, expect, it } from 'vitest';
import { checkedCitationDestination } from '@editor-platform/artifact-references/citations';
import {
  createDocumentCitationDestination,
  documentCitationAccepts,
  documentCitationOperations,
  documentFigurePlace,
  documentValuePlace,
  type DocumentCitationPosition,
} from './citations';
import {
  contentToNode,
  documentPlugins,
  documentSchema,
  documentTextOffset,
  documentTextPosition,
  nodeToContent,
} from './engine';
import { EditorState, TextSelection } from 'prosemirror-state';
import { wrapInList } from 'prosemirror-schema-list';
import { splitBlock } from 'prosemirror-commands';
import { localDocumentCommand } from './local-engine-command';
import { documentTextEditCommand } from './text-access';
import { isDocument, migrateDocument, type DocumentContent } from './model';

const doc = (): DocumentContent => ({
  schemaVersion: 2,
  blocks: [
    { id: 'p1', type: 'paragraph', text: 'Mass is ', rich: [{ text: 'Mass is ' }] },
    { id: 'p2', type: 'paragraph', text: 'End', rich: [{ text: 'End', bold: true }] },
  ],
});
let where: DocumentCitationPosition = {};
const destination = () =>
  checkedCitationDestination(
    createDocumentCitationDestination(() => where),
    {
      accepts: documentCitationAccepts,
      operations: documentCitationOperations,
      validate: isDocument,
    },
  );

describe('Document as a citation destination (O2e)', () => {
  it('inserts a figure after a block and a value inside a paragraph, holding only the ref', () => {
    const d = destination();
    where = { afterBlockId: 'p1' };
    let content = d
      .insert(doc(), documentFigurePlace('fig'), { citationId: 'c1', handle: 'h1' })
      .apply(doc());
    where = { runIndex: 1 };
    content = d
      .insert(content, documentValuePlace('p1', 'v1'), { citationId: 'c2', handle: 'h2' })
      .apply(content);
    expect(content.schemaVersion).toBe(3);
    expect(content.blocks.map((b) => b.id)).toEqual(['p1', 'fig', 'p2']);
    expect(content.blocks[1]).toEqual({
      id: 'fig',
      type: 'image',
      text: '',
      citation: { schemaVersion: 1, citationId: 'c1', handle: 'h1' },
    });
    expect(content.blocks[0].rich).toEqual([
      { text: 'Mass is ' },
      {
        text: '',
        citedValue: { id: 'v1', citation: { schemaVersion: 1, citationId: 'c2', handle: 'h2' } },
      },
    ]);
    // In document order.
    expect(d.list(content).map((h) => [h.citationId, h.place.placement])).toEqual([
      ['c2', 'inline'],
      ['c1', 'object'],
    ]);
    // The rest is untouched.
    expect(content.blocks[2]).toEqual(doc().blocks[1]);
  });

  it('refuses a taken place, a value outside a paragraph or heading, or another address kind', () => {
    const d = destination();
    expect(d.checkPlace(doc(), documentFigurePlace('p1'))).toEqual([
      'the block ID is already used',
    ]);
    expect(d.checkPlace(doc(), documentValuePlace('nope', 'v'))).toEqual([
      'no such paragraph or heading',
    ]);
    expect(
      d.checkPlace(doc(), {
        address: { kind: 'oep.slide.object', version: 1, value: {} },
        placement: 'object',
      }),
    ).toEqual(['place not accepted by this Editor']);
  });

  it('updates in place, moves a value within its block, and to another block only with a new handle', () => {
    const d = destination();
    where = { runIndex: 0 };
    let content = d
      .insert(doc(), documentValuePlace('p1', 'v1'), { citationId: 'c1', handle: 'h1' })
      .apply(doc());
    content = d.update(content, 'c1', 'h2').apply(content);
    expect(d.list(content)[0].handle).toBe('h2');
    where = { runIndex: 2 };
    content = d.move(content, 'c1', documentValuePlace('p1', 'v1')).apply(content);
    expect(content.blocks[0].rich?.map((s) => (s.citedValue ? '#' : s.text))).toEqual([
      'Mass is ',
      '#',
    ]);
    expect(() => d.move(content, 'c1', documentValuePlace('p2', 'v1'))).toThrow(/new handle/);
    content = d.move(content, 'c1', documentValuePlace('p2', 'v1'), 'h3').apply(content);
    expect(content.blocks[0].rich).toEqual([{ text: 'Mass is ' }]);
    expect(d.list(content)[0]).toMatchObject({
      handle: 'h3',
      place: documentValuePlace('p2', 'v1'),
    });
    // A value never becomes a figure.
    expect(() => d.move(content, 'c1', documentFigurePlace('x'), 'h4').apply(content)).toThrow();
  });

  it('removes and duplicates, joining the runs a removed value split', () => {
    const d = destination();
    const base: DocumentContent = {
      ...doc(),
      blocks: [{ id: 'p1', type: 'paragraph', text: 'ab', rich: [{ text: 'ab' }] }],
    };
    where = { runIndex: 1 };
    let content = d
      .insert(base, documentValuePlace('p1', 'v1'), { citationId: 'c1', handle: 'h1' })
      .apply(base);
    content = d
      .duplicate(content, 'c1', documentValuePlace('p1', 'v2'), { citationId: 'c2', handle: 'h2' })
      .apply(content);
    expect(d.list(content).map((h) => h.citationId)).toEqual(['c1', 'c2']);
    content = d.remove(content, 'c1').apply(content);
    content = d.remove(content, 'c2').apply(content);
    expect(content.blocks[0].rich).toEqual([{ text: 'ab' }]);
  });

  it('accepts citations only in schema 3, once per ID, handle and place, on image figures and plain runs', () => {
    const d = destination();
    where = {};
    const content = d
      .insert(doc(), documentFigurePlace('fig'), { citationId: 'c1', handle: 'h1' })
      .apply(doc());
    expect(isDocument(content)).toBe(true);
    expect(isDocument({ ...content, schemaVersion: 2 })).toBe(false);
    const drawn = structuredClone(content);
    drawn.blocks[2].src = 'data:image/png;base64,AAAA';
    expect(isDocument(drawn)).toBe(false);
    const twice = structuredClone(content);
    twice.blocks.push({ ...twice.blocks[2], id: 'fig2' });
    expect(isDocument(twice)).toBe(false);
    const styled = structuredClone(doc()) as DocumentContent;
    styled.schemaVersion = 3;
    styled.blocks[0].rich = [
      {
        text: '',
        bold: true,
        citedValue: { id: 'v', citation: { schemaVersion: 1, citationId: 'c', handle: 'h' } },
      },
    ];
    expect(isDocument(styled)).toBe(false);
    // A schema 3 document stays as it is (no schema 1 migration).
    expect(migrateDocument(content)).toBe(content);
  });

  it('survives the editor engine round trip', () => {
    const d = destination();
    where = { runIndex: 1 };
    let content = d
      .insert(doc(), documentValuePlace('p1', 'v1'), { citationId: 'c1', handle: 'h1' })
      .apply(doc());
    where = {};
    content = d
      .insert(content, documentFigurePlace('fig'), { citationId: 'c2', handle: 'h2' })
      .apply(content);
    const back = nodeToContent(contentToNode(content), content);
    expect(back.schemaVersion).toBe(3);
    expect(d.list(back)).toEqual(d.list(content));
  });

  it('inserts a value into a paragraph that has no runs of its own', () => {
    const d = destination();
    const sparse: DocumentContent = {
      schemaVersion: 2,
      blocks: [{ id: 'p', type: 'paragraph', text: 'Hello' }],
    };
    where = {};
    const content = d
      .insert(sparse, documentValuePlace('p', 'v1'), { citationId: 'c1', handle: 'h1' })
      .apply(sparse);
    expect(content.blocks[0].rich?.map((s) => (s.citedValue ? '#' : s.text))).toEqual([
      'Hello',
      '#',
    ]);
  });

  it('keeps inline IDs unique in the whole document', () => {
    const d = destination();
    where = {};
    const content = d
      .insert(doc(), documentValuePlace('p1', 'v1'), { citationId: 'c1', handle: 'h1' })
      .apply(doc());
    expect(d.checkPlace(content, documentValuePlace('p2', 'v1'))).toEqual([]);
    const clash = structuredClone(content);
    clash.blocks[1].rich = [
      ...(clash.blocks[1].rich ?? []),
      {
        text: '',
        citedValue: { id: 'v1', citation: { schemaVersion: 1, citationId: 'c2', handle: 'h2' } },
      },
    ];
    expect(isDocument(clash)).toBe(false);
  });

  it('never lets an inline ID take a list item, list or cell paragraph ID', () => {
    const d = destination();
    const base: DocumentContent = {
      schemaVersion: 2,
      blocks: [
        {
          id: 'l',
          type: 'bulleted-list',
          text: 'a',
          items: [{ id: 'item1', rich: [{ text: 'a' }], paragraphId: 'para1' }],
        },
        { id: 'p', type: 'paragraph', text: 'x', rich: [{ text: 'x' }] },
      ],
    };
    where = {};
    for (const id of ['item1', 'para1', 'l'])
      expect(d.checkPlace(base, documentValuePlace('p', id))).not.toEqual([]);
    const content = d
      .insert(base, documentValuePlace('p', 'v1'), { citationId: 'c1', handle: 'h1' })
      .apply(base);
    const clash = structuredClone(content);
    clash.blocks[1].rich!.find((s) => s.citedValue)!.citedValue!.id = 'item1';
    expect(isDocument(clash)).toBe(false);
  });

  it('refuses an editor change that would carry a cited value into a list', () => {
    const d = destination();
    const base: DocumentContent = {
      schemaVersion: 2,
      blocks: [{ id: 'p', type: 'paragraph', text: 'x', rich: [{ text: 'x' }] }],
    };
    where = {};
    const content = d
      .insert(base, documentValuePlace('p', 'v1'), { citationId: 'c1', handle: 'h1' })
      .apply(base);
    const node = contentToNode(content);
    const state = EditorState.create({ doc: node });
    const tr = state.tr.setSelection(TextSelection.create(node, 1));
    const wrapped = state.apply(tr);
    let next: EditorState | undefined;
    wrapInList(documentSchema.nodes.bullet_list)(wrapped, (t) => (next = wrapped.apply(t)));
    expect(next).toBeDefined();
    expect(() =>
      localDocumentCommand(content, next!.doc, { origin: 'local', transactionId: 't1' }),
    ).toThrow(/リストや表/);
  });

  it('refuses splitting a paragraph so that a cited value would change its address', () => {
    const d = destination();
    const base: DocumentContent = {
      schemaVersion: 2,
      blocks: [{ id: 'p', type: 'paragraph', text: 'ab', rich: [{ text: 'ab' }] }],
    };
    where = { textOffset: 2 };
    const content = d
      .insert(base, documentValuePlace('p', 'v1'), { citationId: 'c1', handle: 'h1' })
      .apply(base);
    const node = contentToNode(content);
    const split = (pos: number) => {
      const state = EditorState.create({
        doc: node,
        plugins: documentPlugins(),
        selection: TextSelection.create(node, pos),
      });
      let next: EditorState | undefined;
      splitBlock(state, (t) => (next = state.applyTransaction(t).state));
      return () =>
        localDocumentCommand(content, next!.doc, { origin: 'local', transactionId: 't1' });
    };
    // Before the value: the value goes to the new paragraph (another block ID).
    expect(split(2)).toThrow(/分割・結合/);
    // After it: the value stays in the paragraph it was issued for.
    expect(split(4)).not.toThrow();
  });

  it('never lets a cited figure take an ID the engine derives', () => {
    const d = destination();
    where = {};
    expect(d.checkPlace(doc(), documentFigurePlace('item1:text'))).not.toEqual([]);
    const content = d
      .insert(doc(), documentFigurePlace('fig'), { citationId: 'c1', handle: 'h1' })
      .apply(doc());
    const clash = structuredClone(content);
    clash.blocks.find((b) => b.citation)!.id = 'item1:text';
    expect(isDocument(clash)).toBe(false);
  });

  it('stores opaque citation IDs and handles as the shared contract allows', () => {
    const d = destination();
    where = {};
    const content = d
      .insert(doc(), documentValuePlace('p1', 'v1'), { citationId: 'cit:1', handle: 'host:h1' })
      .apply(doc());
    expect(isDocument(content)).toBe(true);
  });

  it('maps plain-text offsets past a cited value', () => {
    const d = destination();
    const base: DocumentContent = {
      schemaVersion: 2,
      blocks: [{ id: 'p', type: 'paragraph', text: 'aaaa', rich: [{ text: 'aaaa' }] }],
    };
    where = { runIndex: 0 };
    const content = d
      .insert(base, documentValuePlace('p', 'v1'), { citationId: 'c1', handle: 'h1' })
      .apply(base);
    const paragraph = contentToNode(content).firstChild!;
    // Plain-text offset 1 is after the first "a": the atom (one position, no text) comes first.
    expect(documentTextPosition(paragraph, 1)).toBe(2);
    expect(documentTextOffset(paragraph, 2)).toBe(1);
  });

  it('inserts a value at a plain-text offset, splitting the run there', () => {
    const d = destination();
    const base: DocumentContent = {
      schemaVersion: 2,
      blocks: [{ id: 'p', type: 'paragraph', text: 'abcd', rich: [{ text: 'abcd', bold: true }] }],
    };
    where = { textOffset: 2 };
    const content = d
      .insert(base, documentValuePlace('p', 'v1'), { citationId: 'c1', handle: 'h1' })
      .apply(base);
    expect(content.blocks[0].rich!.map((s) => (s.citedValue ? '#' : s.text))).toEqual([
      'ab',
      '#',
      'cd',
    ]);
    expect(content.blocks[0].rich![2].bold).toBe(true);
  });

  it('puts a new value on the caret side of a cited value at the same offset', () => {
    const d = destination();
    const base: DocumentContent = {
      schemaVersion: 2,
      blocks: [{ id: 'p', type: 'paragraph', text: 'ab', rich: [{ text: 'ab' }] }],
    };
    where = { textOffset: 1 };
    const one = d
      .insert(base, documentValuePlace('p', 'v1'), { citationId: 'c1', handle: 'h1' })
      .apply(base);
    const order = (c: DocumentContent) => c.blocks[0].rich!.map((s) => s.citedValue?.id ?? s.text);
    where = { textOffset: 1, valuesBefore: 1 };
    const after = d
      .insert(one, documentValuePlace('p', 'v2'), { citationId: 'c2', handle: 'h2' })
      .apply(one);
    expect(order(after)).toEqual(['a', 'v1', 'v2', 'b']);
    where = { textOffset: 1, valuesBefore: 0 };
    const before = d
      .insert(one, documentValuePlace('p', 'v2'), { citationId: 'c2', handle: 'h2' })
      .apply(one);
    expect(order(before)).toEqual(['a', 'v2', 'v1', 'b']);
  });

  it('keeps a cited value when the text next to it is edited', () => {
    const d = destination();
    const base: DocumentContent = {
      schemaVersion: 2,
      blocks: [{ id: 'p', type: 'paragraph', text: 'aaaa', rich: [{ text: 'aaaa' }] }],
    };
    where = { runIndex: 0 };
    const content = d
      .insert(base, documentValuePlace('p', 'v1'), { citationId: 'c1', handle: 'h1' })
      .apply(base);
    const edit = (start: number, end: number, expected: string, text: string) =>
      documentTextEditCommand(content, [{ segmentId: 'p', start, end, expected, text }]).apply(
        content,
      ).blocks[0].rich!;
    // Replacing the first character keeps the citation before it.
    expect(edit(0, 1, 'a', 'b')).toEqual([
      {
        citedValue: { id: 'v1', citation: { schemaVersion: 1, citationId: 'c1', handle: 'h1' } },
        text: '',
      },
      { text: 'baaa' },
    ]);
    // Inserting at offset 0 does not remove it either.
    expect(edit(0, 0, '', 'x')[0].citedValue?.id).toBe('v1');
  });
});
