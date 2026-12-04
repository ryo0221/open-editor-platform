import { describe, expect, it } from 'vitest';
import { canonicalJson, contentHash } from '@editor-platform/artifact-core';
import {
  createLiveReference,
  type LiveReferenceProvider,
  type ReferenceSnapshot,
} from '@editor-platform/artifact-references';
import { containsCrossCitation } from '@editor-platform/artifact-references/citations';
import { EditorSession } from '@editor-platform/editor-core';
import { slideCitationObjects } from './citation-capture';
import { createSlideCitationDestination } from './citations';
import {
  arrangeObjects,
  createDeck,
  insertSlideCitation,
  isDeck,
  type SlideContent,
} from './model';

const source = {
  artifactId: 'plan',
  domain: 'finance',
  target: { kind: 'value' as const, targetId: 'base', metricId: 'npv' },
};
const provider: LiveReferenceProvider = {
  checkAccess() {},
  checkSnapshot() {},
  list: () => [{ ...source.target, label: 'NPV' }],
  resolve: (s) => ({ kind: 'value', value: (s.content as { value: number }).value }),
};
async function snapshot(): Promise<ReferenceSnapshot> {
  const content = { value: 1 };
  return {
    ...source,
    versionId: 'v1',
    revision: 1,
    content,
    contentHash: await contentHash(content),
    dependencies: [],
  };
}

/** Schema 1, schema 2 with packed fixed citations, and schema 3 with motion. */
async function fixtures(): Promise<[string, SlideContent][]> {
  const quote = await createLiveReference(source, await snapshot(), provider, {
    style: 'decimal',
    digits: 0,
    unit: '円',
  });
  const plain = createDeck();
  const session = new EditorSession(createDeck());
  session.execute(insertSlideCitation(session.content.slides[0].id, 'q1', quote));
  const motion: SlideContent = {
    ...createDeck(),
    schemaVersion: 3,
  };
  motion.slides[0] = { ...motion.slides[0], transition: { kind: 'fade', durationMs: 300 } };
  return [
    ['schema 1', { ...plain, schemaVersion: 1 }],
    ['schema 2 with liveSnapshots', session.content],
    ['schema 3', motion],
  ];
}

describe('O2f compatibility (C8): decks without cross citations keep their bytes and hash', () => {
  it('reads, lists and edits schema 1 to 3 as before', async () => {
    for (const [name, deck] of await fixtures()) {
      const bytes = canonicalJson(deck);
      const hash = await contentHash(deck);
      expect([name, isDeck(deck)]).toEqual([name, true]);
      if (name.startsWith('schema 2')) expect(deck.liveSnapshots).toBeDefined();
      expect(containsCrossCitation(deck)).toBe(false);
      const destination = createSlideCitationDestination();
      expect(destination.list(deck)).toEqual([]);
      destination.withoutCitations(deck);
      expect(slideCitationObjects(deck)).toEqual([]);
      // An ordinary edit keeps the schema (4 comes only with a cross citation).
      const page = deck.slides[0];
      if (page.objects.length) {
        const moved = arrangeObjects(page.id, [page.objects[0].id], 'x', 5).apply(deck);
        expect(moved.schemaVersion).toBe(deck.schemaVersion);
        expect(moved.liveSnapshots).toEqual(deck.liveSnapshots);
      }
      // Nothing above wrote to the content.
      expect(canonicalJson(deck)).toBe(bytes);
      expect(await contentHash(deck)).toBe(hash);
    }
  });
});
