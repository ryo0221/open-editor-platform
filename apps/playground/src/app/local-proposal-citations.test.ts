import { describe, expect, it, vi } from 'vitest';
import type { DocumentContent } from '@editor-platform/document/model';
import { command, type EditorCommand } from '@editor-platform/editor-core';
import type { SlideContent } from '@editor-platform/slide/model';
import { createLocalSession, type Content } from '../model';
import { applyLocalProposal, proposalCitationRefusal, reviewLocalProposal } from './local-proposal';
import { savedExtensionReferences } from './reference-source';

const ref = (n: number) => ({ schemaVersion: 1 as const, citationId: `c${n}`, handle: `h${n}` });
const doc = (): DocumentContent => ({
  schemaVersion: 3,
  blocks: [
    {
      id: 'p1',
      type: 'paragraph',
      text: 'Mass is ',
      rich: [{ text: 'Mass is ' }, { text: '', citedValue: { id: 'v1', citation: ref(1) } }],
    },
    { id: 'fig', type: 'image', text: '', citation: ref(2) },
    { id: 'p2', type: 'paragraph', text: 'After' },
  ],
});
const deck = (): SlideContent => ({
  schemaVersion: 4,
  width: 960,
  height: 540,
  slides: [
    {
      id: 's1',
      title: 'One',
      background: '#fff',
      objects: [
        {
          id: 't1',
          type: 'text',
          bounds: { x: 10, y: 10, width: 200, height: 40 },
          text: 'Title',
          fill: '#000',
        },
        {
          id: 'img',
          type: 'image',
          bounds: { x: 10, y: 60, width: 200, height: 100 },
          text: '',
          fill: '#000',
          citation: ref(1),
        },
      ],
    },
  ],
});

function setup(kind: 'document' | 'slide') {
  const session = createLocalSession(kind === 'document' ? doc() : deck());
  const draft = () => ({
    kind,
    content: session.content,
    base: { artifactId: 'destination', versionId: 'saved', revision: session.revision },
  });
  const review = (apply: (content: Content) => Content) =>
    reviewLocalProposal(draft(), {
      id: 'host-proposal',
      summary: '提案',
      baseLocalRevision: session.revision,
      commands: [command('proposal', '提案', apply) as EditorCommand<Content>],
    });
  const execute = vi.fn((cmd: EditorCommand<Content>) => {
    session.execute(cmd);
    return true;
  });
  return { session, draft, review, execute };
}

const edit =
  <T>(f: (content: T) => void) =>
  (content: Content) => {
    const copy = structuredClone(content) as T;
    f(copy);
    return copy as Content;
  };

describe('O2f proposals refuse a change to a cross-artifact citation (design §8, C13)', () => {
  it.each([
    [
      'remove a cited value',
      edit<DocumentContent>((d) => {
        d.blocks[0].rich = [{ text: 'Mass is ' }];
      }),
    ],
    [
      'remove a cited figure',
      edit<DocumentContent>((d) => {
        d.blocks.splice(1, 1);
      }),
    ],
    [
      'copy a cited figure (same handle twice)',
      edit<DocumentContent>((d) => {
        d.blocks.push({ ...structuredClone(d.blocks[1]), id: 'fig2' });
      }),
    ],
    [
      'insert a new citation',
      edit<DocumentContent>((d) => {
        d.blocks.push({ id: 'fig3', type: 'image', text: '', citation: ref(3) });
      }),
    ],
    [
      'swap a handle',
      edit<DocumentContent>((d) => {
        d.blocks[1].citation = { ...ref(2), handle: 'other' };
      }),
    ],
    [
      'move a cited value to another paragraph',
      edit<DocumentContent>((d) => {
        d.blocks[0].rich = [{ text: 'Mass is ' }];
        d.blocks[2].rich = [
          { text: 'After' },
          { text: '', citedValue: { id: 'v1', citation: ref(1) } },
        ];
      }),
    ],
  ])('document: %s', (name, apply) => {
    const { session, review } = setup('document');
    const before = session.content;
    // A copy is already invalid native content (one citation ID twice).
    expect(() => review(apply)).toThrow(
      name.startsWith('copy') ? '引用の形式' : proposalCitationRefusal,
    );
    expect(session.content).toEqual(before);
    expect(session.canUndo).toBe(false);
  });

  it.each([
    [
      'remove a cited object',
      edit<SlideContent>((d) => {
        d.slides[0].objects.pop();
      }),
    ],
    [
      'copy a cited object',
      edit<SlideContent>((d) => {
        d.slides[0].objects.push({ ...structuredClone(d.slides[0].objects[1]), id: 'img2' });
      }),
    ],
    [
      'swap a handle',
      edit<SlideContent>((d) => {
        d.slides[0].objects[1].citation = { ...ref(1), handle: 'other' };
      }),
    ],
  ])('slide: %s', (name, apply) => {
    const { review } = setup('slide');
    expect(() => review(apply)).toThrow(
      name.startsWith('copy') ? '引用の形式' : proposalCitationRefusal,
    );
  });

  it('lets a proposal edit the content around a citation it leaves as it is', async () => {
    // Slide proposals describe only citation changes (other Slide edits are 'no-change'), so the
    // Document is where an edit next to a held citation goes through.
    const { session, draft, review, execute } = setup('document');
    const proposal = review(
      edit<DocumentContent>((d) => {
        d.blocks[2].text = 'After, edited';
        d.blocks.splice(1, 0, { id: 'p0', type: 'paragraph', text: 'New' });
      }),
    );
    expect(proposal.review.status).toBe('ready');
    const connection = savedExtensionReferences('destination');
    expect(await applyLocalProposal(proposal, draft, connection, execute)).toBe(true);
    expect((session.content as DocumentContent).blocks.map((b) => b.id)).toEqual([
      'p1',
      'p0',
      'fig',
      'p2',
    ]);
    expect(session.canUndo).toBe(true);
  });
});
