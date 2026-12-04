import { describe, expect, it } from 'vitest';
import { canonicalJson, contentHash } from '@editor-platform/artifact-core';
import {
  createLiveReference,
  type LiveReferenceProvider,
  type ReferenceSnapshot,
} from '@editor-platform/artifact-references';
import { containsCrossCitation } from '@editor-platform/artifact-references/citations';
import { EditorSession } from '@editor-platform/editor-core';
import { insertDocumentCitation } from './citation-command';
import { documentCitationItems } from './citation-capture';
import { createDocumentCitationDestination } from './citations';
import { EditorState } from 'prosemirror-state';
import {
  captureDocumentUpdate,
  contentToNode,
  documentUpdateCommand,
  projectedSchemaVersion,
} from './engine';
import {
  createDocument,
  exportHtml,
  exportMarkdown,
  importMarkdown,
  isDocument,
  validDocumentCitations,
  type DocumentContent,
} from './model';

const source = {
  artifactId: 'plan',
  domain: 'finance',
  target: { kind: 'value' as const, targetId: 'base', metricId: 'npv' },
};
const provider: LiveReferenceProvider = {
  checkAccess() {},
  checkSnapshot() {},
  list: () => [
    { ...source.target, label: 'NPV' },
    { kind: 'figure', figureId: 'chart', label: '収支' },
  ],
  resolve: (s, t) =>
    t.kind === 'value'
      ? { kind: 'value', value: (s.content as { value: number }).value }
      : { kind: 'figure', label: '収支', src: 'data:image/png;base64,YQ==' },
};
async function snapshot(): Promise<ReferenceSnapshot> {
  const content = { value: 1000 };
  return {
    ...source,
    versionId: 'v1',
    revision: 1,
    content,
    contentHash: await contentHash(content),
    dependencies: [],
  };
}

/** A schema 1 document (as Markdown import makes it) and a schema 2 one with packed fixed citations. */
async function fixtures(): Promise<[string, DocumentContent][]> {
  const v1 = await snapshot();
  const value = await createLiveReference(source, v1, provider, {
    style: 'decimal',
    digits: 0,
    unit: '円',
  });
  const figure = await createLiveReference(
    { ...source, target: { kind: 'figure', figureId: 'chart' } },
    v1,
    provider,
  );
  const doc = createDocument();
  const [heading, paragraph] = doc.blocks;
  paragraph.text = '売上';
  const session = new EditorSession(doc);
  session.execute(
    insertDocumentCitation({ kind: 'text', blockId: paragraph.id, offset: 2 }, value, 'q1'),
  );
  session.execute(insertDocumentCitation({ kind: 'after', blockId: heading.id }, figure, 'f1'));
  return [
    ['schema 1', importMarkdown('# Plan\n\nBody text\n\n- one\n- two\n')],
    ['schema 2 with liveSnapshots', session.content],
  ];
}

describe('O2f compatibility (C8): documents without cross citations keep their bytes and hash', () => {
  it('reads, lists, projects and exports schema 1 and 2 as before', async () => {
    for (const [name, doc] of await fixtures()) {
      const bytes = canonicalJson(doc);
      const hash = await contentHash(doc);
      expect([name, doc.schemaVersion]).toEqual([name, name === 'schema 1' ? 1 : 2]);
      if (name !== 'schema 1') expect(doc.liveSnapshots).toBeDefined();
      expect(isDocument(doc)).toBe(true);
      expect(validDocumentCitations(doc)).toBe(true);
      expect(containsCrossCitation(doc)).toBe(false);
      // The citation destination finds nothing (its comparison form is only read).
      const destination = createDocumentCitationDestination();
      expect(destination.list(doc)).toEqual([]);
      destination.withoutCitations(doc);
      expect(documentCitationItems(doc)).toEqual([]);
      // The editor's projection keeps the schema (it moves to 3 only with a cross citation).
      expect(projectedSchemaVersion(doc, doc.blocks)).toBe(doc.schemaVersion);
      if (name !== 'schema 1') {
        const state = EditorState.create({ doc: contentToNode(doc) });
        const tr = state.tr.insertText('!', 2);
        const edited = documentUpdateCommand(doc, captureDocumentUpdate([tr]), {
          origin: 'local',
          transactionId: 'edit',
        }).apply(doc);
        expect(edited.schemaVersion).toBe(2);
        expect(edited.liveSnapshots).toEqual(doc.liveSnapshots);
      }
      exportHtml(doc);
      exportMarkdown(doc);
      // Nothing above wrote to the content.
      expect(canonicalJson(doc)).toBe(bytes);
      expect(await contentHash(doc)).toBe(hash);
    }
  });
});
