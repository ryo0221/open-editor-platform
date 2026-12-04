/**
 * The pinned Data projection renderer in the browser (O2d-3): the same resvg-wasm and fixed Office
 * fonts the PPTX/DOCX workers use, never system fonts. Their digests go into every envelope's
 * `requires`, so a different renderer or font gives a different projector identity.
 */
import { prepareOfficeFonts, type OfficeFontManifest } from '@editor-platform/office-adapters';
import { createOfficeSvgRenderer } from '@editor-platform/office-adapters/raster';
import type { DataCitationRenderer } from '@editor-platform/structured-data/citation-source';
import wasmUrl from '@resvg/resvg-wasm/index_bg.wasm?url';

const MAX_FONT = 24 * 1024 * 1024;

async function fetched(url: string | URL, what: string) {
  const response = await fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`${what} could not be loaded`);
  return new Uint8Array(await response.arrayBuffer());
}
async function sha256(bytes: Uint8Array<ArrayBuffer>) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function browserDataCitationRenderer(
  manifestUrl = new URL('/office-fonts/manifest.json', location.href).href,
): Promise<DataCitationRenderer> {
  const manifest = JSON.parse(
    new TextDecoder().decode(await fetched(manifestUrl, 'The fixed Office font manifest')),
  ) as OfficeFontManifest;
  if (!Array.isArray(manifest.faces) || !manifest.faces.length)
    throw new Error('Invalid Office font manifest');
  const files = await Promise.all(
    manifest.faces.map(async (face) => {
      const bytes = await fetched(new URL(face.file, manifestUrl), 'A fixed Office font');
      if (bytes.length > MAX_FONT) throw new Error('Office font file is too large');
      return bytes;
    }),
  );
  // Checks every file against the manifest's sha256.
  const fonts = await prepareOfficeFonts(manifest, files);
  const wasm = await fetched(wasmUrl, 'The image renderer');
  const render = await createOfficeSvgRenderer(wasm, fonts);
  return Object.freeze({
    async render(svg: string, width: number, height: number, signal: AbortSignal) {
      return render(svg, width, height, signal).bytes;
    },
    requires: Object.freeze([
      Object.freeze({ name: 'resvg-wasm', digest: await sha256(wasm) }),
      ...manifest.faces.map((face) =>
        Object.freeze({ name: `font:${manifest.family}:${face.weight}`, digest: face.sha256 }),
      ),
    ]),
  });
}

/** Decodes the pixels for real (16.2-3): a PNG that does not decode is not drawn. */
export async function decodeCitedImage(src: string, signal: AbortSignal): Promise<void> {
  const blob = await (await fetch(src, { signal })).blob();
  const bitmap = await createImageBitmap(blob);
  bitmap.close();
}
