import { describe, expect, it } from 'vitest';
import {
  defaultRepresentationRegistry,
  QUANTITY_REPRESENTATION,
  quantityFormat,
  type CitationEnvelope,
  type ResolveRequest,
  type ResolveResult,
} from '@editor-platform/artifact-references/citations';
import {
  captureDocumentCitations,
  displayDocumentCitations,
  documentCitationItems,
  UNRESOLVED_CITATION_TEXT,
  type DocumentCitationConnection,
} from './citation-capture';
import { contentToNode } from './engine';
import { isDocument, type DocumentContent } from './model';
import { withoutCopiedCitations } from './view-editor';
import { Slice } from 'prosemirror-model';

const ref = (n: number) => ({ schemaVersion: 1 as const, citationId: `c${n}`, handle: `h${n}` });
const content = (hidden = false): DocumentContent => ({
  schemaVersion: 3,
  blocks: [
    {
      id: 'p',
      type: 'paragraph',
      text: 'Mass ',
      rich: [{ text: 'Mass ' }, { text: '', citedValue: { id: 'v1', citation: ref(1) } }],
    },
    { id: 'fig', type: 'image', citation: ref(2), text: '', ...(hidden ? { hidden } : {}) },
  ],
});

async function envelope(request: ResolveRequest, bytes: Uint8Array<ArrayBuffer>) {
  const d = await crypto.subtle.digest('SHA-256', bytes);
  const digest = Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');
  const e: CitationEnvelope = {
    schemaVersion: 1,
    citationId: request.destination.citationId,
    handle: request.handle,
    destination: {
      artifactId: request.destination.artifactId,
      address: request.destination.address,
    },
    source: {
      domain: 'data',
      artifactId: 'data-1',
      versionId: 'v1',
      revision: 1,
      contentHash: 'a'.repeat(64),
    },
    target: { kind: 'cell', version: 1, selector: {} },
    usage: 'value',
    purposes: ['display', 'compute', 'export'],
    representation: QUANTITY_REPRESENTATION,
    projector: {
      package: { id: 'p', version: '1', integrity: `sha256:${'b'.repeat(64)}` },
      runtime: { kind: 'test', version: '1' },
      adapter: { name: 'a', version: 1 },
      recipe: { schema: 'r', version: 1, value: {} },
      requires: [],
    },
    projection: { digest, bytes: bytes.length, reproducible: true },
    dependencies: [],
  };
  return e;
}
/** Answers values only; a figure is refused (as a Host that lost access would). */
function connection(asked: string[] = []): DocumentCitationConnection {
  return {
    destinationArtifactId: 'doc-1',
    version: () => ({ kind: 'editing', generation: 1 }),
    registry: defaultRepresentationRegistry(),
    decodeImage: async () => undefined,
    resolver: {
      async resolve(request): Promise<ResolveResult> {
        asked.push(request.destination.citationId);
        if (request.destination.address.kind !== 'oep.document.inline')
          return { ok: false, reason: 'unavailable' };
        const bytes = new Uint8Array(
          quantityFormat.encode({ amount: '12.5', scale: 1, unit: 'kg' }),
        );
        return { ok: true, envelope: await envelope(request, bytes), bytes };
      },
      subscribe: () => () => undefined,
    },
  };
}

describe('Document citation drawing (O2e-2)', () => {
  it('lists every held citation by its block or inline ID', () => {
    expect(isDocument(content())).toBe(true);
    expect(documentCitationItems(content()).map((i) => [i.key, i.draws])).toEqual([
      ['v1', 'value'],
      ['fig', 'image'],
    ]);
  });

  it('shows a placeholder for a citation that is not resolved, and the value for one that is', async () => {
    const drawn = await displayDocumentCitations(
      content(),
      connection(),
      new AbortController().signal,
    );
    expect(drawn.get('v1')).toEqual({ status: 'ready', text: '12.5 kg' });
    expect(drawn.get('fig')).toEqual({ status: 'unresolved' });
  });

  it('exports the value as plain text, with no citation left', async () => {
    const asked: string[] = [];
    const out = await captureDocumentCitations(
      content(true),
      connection(asked),
      new AbortController().signal,
    );
    // The hidden figure is not emitted, so it is not resolved.
    expect(asked).toEqual(['c1']);
    expect(out.schemaVersion).toBe(2);
    expect(out.blocks[0].rich).toEqual([{ text: 'Mass ' }, { text: '12.5 kg' }]);
    expect(out.blocks[0].text).toBe('Mass 12.5 kg');
    expect(JSON.stringify(out)).not.toContain('citation');
  });

  it('stops an export when any citation is not usable, or there is no connection', async () => {
    const signal = new AbortController().signal;
    await expect(captureDocumentCitations(content(), connection(), signal)).rejects.toThrow(
      /引用を解決できません/,
    );
    await expect(captureDocumentCitations(content(), undefined, signal)).rejects.toThrow(
      /引用の接続/,
    );
    expect(UNRESOLVED_CITATION_TEXT).toMatch(/引用/);
  });

  it('drops citations from a copied slice but keeps them when moving', () => {
    const doc = contentToNode(content());
    const slice = new Slice(doc.content, 0, 0);
    const copied = withoutCopiedCitations(slice, false);
    let held = 0;
    copied.content.descendants((node) => {
      if (node.type.name === 'cited_value' || node.attrs.block?.citation) held++;
    });
    expect(held).toBe(0);
    expect(withoutCopiedCitations(slice, true)).toBe(slice);
  });
});
