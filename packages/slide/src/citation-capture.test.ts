import { describe, expect, it } from 'vitest';
import {
  defaultRepresentationRegistry,
  IMAGE_PNG_REPRESENTATION,
  QUANTITY_REPRESENTATION,
  quantityFormat,
  type CitationEnvelope,
  type ResolveRequest,
  type ResolveResult,
} from '@editor-platform/artifact-references/citations';
import { png } from '@editor-platform/artifact-references/testing/png';
import {
  captureSlideCitations,
  captureSlideCitationsByPage,
  displaySlideCitations,
  drawnExportDeck,
  drawnCitationObject,
  formatCitedQuantity,
  UNRESOLVED_CITATION_TEXT,
  type SlideCitationConnection,
} from './citation-capture';
import type { SlideContent } from './model';

const registry = defaultRepresentationRegistry();
const deck: SlideContent = {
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
          id: 'img',
          type: 'image',
          bounds: { x: 0, y: 0, width: 100, height: 50 },
          text: '',
          fill: '#fff',
          citation: { schemaVersion: 1, citationId: 'c1', handle: 'h1' },
        },
        {
          id: 'val',
          type: 'text',
          bounds: { x: 0, y: 60, width: 100, height: 30 },
          text: '',
          fill: '#000',
          citation: { schemaVersion: 1, citationId: 'c2', handle: 'h2' },
        },
      ],
    },
  ],
};
async function sha256(bytes: Uint8Array<ArrayBuffer>) {
  const d = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');
}
async function stored(request: ResolveRequest, bytes: Uint8Array<ArrayBuffer>, display: boolean) {
  const envelope: CitationEnvelope = {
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
    target: { kind: display ? 'artifact' : 'cell', version: 1, selector: {} },
    usage: display ? 'display' : 'value',
    purposes: display ? ['display', 'export'] : ['display', 'compute', 'export'],
    representation: display ? IMAGE_PNG_REPRESENTATION : QUANTITY_REPRESENTATION,
    projector: {
      package: { id: 'p', version: '1', integrity: `sha256:${'b'.repeat(64)}` },
      runtime: { kind: 'test', version: '1' },
      adapter: { name: 'a', version: 1 },
      recipe: { schema: 'r', version: 1, value: {} },
      requires: [],
    },
    projection: { digest: await sha256(bytes), bytes: bytes.length, reproducible: true },
    dependencies: [],
  };
  return envelope;
}
function connection(
  options: { fail?: string[]; decode?: (src: string) => Promise<void> } = {},
): SlideCitationConnection & { requests: ResolveRequest[] } {
  const requests: ResolveRequest[] = [];
  return {
    requests,
    destinationArtifactId: 'deck-1',
    version: () => ({ kind: 'editing', generation: 2 }),
    registry,
    resolver: {
      async resolve(request): Promise<ResolveResult> {
        requests.push(request);
        if (options.fail?.includes(request.handle)) return { ok: false, reason: 'unavailable' };
        const display = request.handle === 'h1';
        const bytes = new Uint8Array(
          display ? png(4, 2) : quantityFormat.encode({ amount: '12.5', scale: 1, unit: 'kg' }),
        );
        return { ok: true, envelope: await stored(request, bytes, display), bytes };
      },
      subscribe: () => () => undefined,
    },
    decodeImage: options.decode ?? (async () => undefined),
  };
}
const signal = () => new AbortController().signal;

describe('Slide citation capture (O2d-2)', () => {
  it('resolves every citation object for export, decoding images, with the object address', async () => {
    const decoded: string[] = [];
    const c = connection({ decode: async (src) => void decoded.push(src) });
    const drawings = await captureSlideCitations(deck, c, 'export', signal());
    const [img, val] = deck.slides[0].objects;
    expect(drawings.get(img)).toMatchObject({ status: 'ready', width: 4, height: 2 });
    expect(drawings.get(val)).toEqual({ status: 'ready', text: '12.5 kg' });
    expect(decoded).toHaveLength(1);
    expect(c.requests[0].destination).toEqual({
      artifactId: 'deck-1',
      citationId: 'c1',
      address: { kind: 'oep.slide.object', version: 1, value: { slideId: 's1', objectId: 'img' } },
      version: { kind: 'editing', generation: 2 },
    });
    expect(c.requests.every((r) => r.purpose === 'export')).toBe(true);
  });

  it('stops the export when one citation is not resolved, not decodable, or the context changed', async () => {
    await expect(
      captureSlideCitations(deck, connection({ fail: ['h2'] }), 'export', signal()),
    ).rejects.toThrow(/unavailable/);
    await expect(
      captureSlideCitations(
        deck,
        connection({ decode: () => Promise.reject(new Error('bad')) }),
        'export',
        signal(),
      ),
    ).rejects.toThrow(/復号/);
    await expect(
      captureSlideCitations(deck, connection(), 'export', signal(), () => false),
    ).rejects.toThrow();
  });

  it('on display, shows a placeholder for an unresolved citation and draws the others', async () => {
    const drawn = await displaySlideCitations(deck, connection({ fail: ['h1'] }), signal());
    expect(drawn.get('img')).toEqual({ status: 'unresolved' });
    expect(drawn.get('val')).toEqual({ status: 'ready', text: '12.5 kg' });
    const [img, val] = deck.slides[0].objects;
    expect(drawnCitationObject(img, drawn.get('img'))).toMatchObject({
      alt: UNRESOLVED_CITATION_TEXT,
    });
    expect(drawnCitationObject(img, drawn.get('img')).src).toBeUndefined();
    // An image with no source draws nothing: the placeholder is a framed box with its text.
    expect(drawnCitationObject(img, drawn.get('img'))).toMatchObject({
      type: 'shape',
      text: UNRESOLVED_CITATION_TEXT,
    });
    const shown = drawnCitationObject(val, drawn.get('val'));
    expect(shown.text).toBe('12.5 kg');
    expect(shown.citation).toBeUndefined();
  });

  it('refuses an answer that is not what the object draws (a value under an image object)', async () => {
    const swapped: SlideContent = structuredClone(deck);
    const [img, val] = swapped.slides[0].objects;
    // A native edit swapped the handles: the image object now names the value citation.
    [img.citation!.handle, val.citation!.handle] = [val.citation!.handle, img.citation!.handle];
    await expect(captureSlideCitations(swapped, connection(), 'export', signal())).rejects.toThrow(
      /合いません/,
    );
    const shown = await displaySlideCitations(swapped, connection(), signal());
    expect(shown.get('img')).toEqual({ status: 'unresolved' });
    expect(shown.get('val')).toEqual({ status: 'unresolved' });
  });

  it('formats quantities by unit', () => {
    expect(formatCitedQuantity({ amount: '1200', scale: 0, unit: 'currency:JPY:0' })).toBe(
      'JPY 1200',
    );
    expect(formatCitedQuantity({ amount: '3', scale: 0, unit: 'dimensionless' })).toBe('3');
  });
});

describe('Slide export pages (acceptance review: PPTX scope)', () => {
  // Page s1 resolves; s2 (hidden) and s3 (left out) hold citations that cannot be resolved, and
  // s1 also has a hidden object whose citation cannot be.
  const [img, val] = deck.slides[0].objects;
  const cite = (id: string, handle: string, extra = {}) => ({
    ...val,
    id,
    citation: { schemaVersion: 1 as const, citationId: `c-${id}`, handle },
    ...extra,
  });
  const scoped: SlideContent = {
    ...deck,
    slides: [
      {
        ...deck.slides[0],
        objects: [
          img,
          val,
          { id: 'g', type: 'group', bounds: val.bounds, text: '', fill: '#000', hidden: true },
          cite('in-hidden-group', 'bad', { groupId: 'g' }),
        ],
      },
      { id: 's2', title: 'Hidden', background: '#fff', hidden: true, objects: [cite('h', 'bad')] },
      { id: 's3', title: 'Other', background: '#fff', objects: [cite('o', 'bad')] },
    ],
  };
  it('resolves each page alone, skipping hidden objects, and lets the scope decide', async () => {
    const c = connection({ fail: ['bad'] });
    const pages = await captureSlideCitationsByPage(scoped, c, signal());
    expect(c.requests.map((r) => r.handle).sort()).toEqual(['bad', 'bad', 'h1', 'h2']);
    expect('slide' in pages.get('s1')!).toBe(true);
    expect('error' in pages.get('s2')!).toBe(true);
    expect('error' in pages.get('s3')!).toBe(true);
    // Only page s1, hidden pages left out: exported, with no ref anywhere in the drawn deck.
    const drawn = drawnExportDeck(scoped, pages, { pageIds: ['s1'], includeHiddenSlides: false });
    expect(JSON.stringify(drawn)).not.toContain('"citation"');
    expect(drawn.slides[0].objects[1].text).toBe('12.5 kg');
    expect(drawn.slides[2].objects[0].text).toBe(UNRESOLVED_CITATION_TEXT);
    // An output that emits a page that cannot be resolved stops.
    expect(() =>
      drawnExportDeck(scoped, pages, { pageIds: 'all', includeHiddenSlides: false }),
    ).toThrow('引用を解決できません');
    expect(() =>
      drawnExportDeck(scoped, pages, { pageIds: ['s1', 's2'], includeHiddenSlides: true }),
    ).toThrow('引用を解決できません');
  });
  it('marks every cited page as not drawable without a connection', async () => {
    const pages = await captureSlideCitationsByPage(scoped, undefined, signal());
    expect([...pages.values()].every((p) => 'error' in p)).toBe(true);
    expect(() =>
      drawnExportDeck(scoped, pages, { pageIds: ['s1'], includeHiddenSlides: false }),
    ).toThrow('引用の接続');
  });
});
