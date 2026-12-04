import { describe, expect, it, vi } from 'vitest';
import {
  defaultRepresentationRegistry,
  QUANTITY_REPRESENTATION,
  quantityFormat,
  type CitationEnvelope,
  type ResolveRequest,
  type ResolveResult,
} from '@editor-platform/artifact-references/citations';
import type { SlideCitationConnection } from './citation-capture';
import type { SlideContent } from './model';

const exportPages = vi.fn(async () => undefined);
vi.mock('@editor-platform/canvas-ui', async (original) => ({
  ...(await original<object>()),
  exportPages: (...args: unknown[]) => exportPages(...(args as [])),
}));
const { exportSlides } = await import('./view-export');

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
          id: 'val',
          type: 'text',
          bounds: { x: 0, y: 0, width: 400, height: 60 },
          text: '',
          fill: '#000',
          citation: { schemaVersion: 1, citationId: 'c1', handle: 'h1' },
        },
      ],
    },
  ],
};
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
const listeners = new Set<(c: { handles: 'all' }) => void>();
function connection(notifyDuringResolve: boolean): SlideCitationConnection {
  return {
    destinationArtifactId: 'deck-1',
    version: () => ({ kind: 'editing', generation: 1 }),
    registry: defaultRepresentationRegistry(),
    decodeImage: async () => undefined,
    resolver: {
      async resolve(request): Promise<ResolveResult> {
        const bytes = new Uint8Array(
          quantityFormat.encode({ amount: '12.5', scale: 1, unit: 'kg' }),
        );
        const result = { ok: true as const, envelope: await envelope(request, bytes), bytes };
        // Access changed after this answer was made.
        if (notifyDuringResolve) listeners.forEach((n) => n({ handles: 'all' }));
        return result;
      },
      subscribe(notify) {
        listeners.add(notify);
        return () => void listeners.delete(notify);
      },
    },
  };
}
const state = (citations: SlideCitationConnection) => ({
  current: { content: deck, slide: deck.slides[0], pages: ['s1'], citations },
});

describe('Slide export with citations (O2d-2)', () => {
  it('draws the resolved value into the exported page', async () => {
    exportPages.mockClear();
    await exportSlides(state(connection(false)), undefined, {
      format: 'svg',
      scope: 'all',
      scale: 1,
    });
    expect(exportPages).toHaveBeenCalledTimes(1);
    const [pages] = exportPages.mock.calls[0] as unknown as [{ svg: string }[]];
    expect(pages[0].svg).toContain('12.5 kg');
  });

  it('stops when the Host says the citations changed during the export', async () => {
    exportPages.mockClear();
    await expect(
      exportSlides(state(connection(true)), undefined, { format: 'svg', scope: 'all', scale: 1 }),
    ).rejects.toThrow();
    expect(exportPages).not.toHaveBeenCalled();
  });

  it('stops before the SVG/PNG download when a notice comes while the pages are rendered', async () => {
    exportPages.mockImplementationOnce((async (...args: unknown[]) => {
      listeners.forEach((n) => n({ handles: 'all' }));
      (args[5] as { beforeDownload(): void }).beforeDownload();
    }) as never);
    await expect(
      exportSlides(state(connection(false)), undefined, { format: 'png', scope: 'all', scale: 1 }),
    ).rejects.toThrow(/引用/);
  });
});
