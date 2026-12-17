import { describe, expect, it } from 'vitest';
import { contentHash } from '@editor-platform/artifact-core';
import {
  defaultOutline,
  inputHash,
  previewCapability,
  previewMatches,
  renderPreview,
  sanitizeSvg,
  type KindDisplay,
  type PreviewKind,
} from './index';

interface Doc {
  blocks: { id: string; text?: string }[];
}
const isDoc = (c: unknown): c is Doc =>
  !!c && typeof c === 'object' && Array.isArray((c as Doc).blocks);
const units: KindDisplay['units'] = [
  { id: 'block', label: { ja: '段落', en: 'paragraph' }, at: '/blocks' },
];
const doc: Doc = {
  blocks: [
    { id: 'a', text: '見出し' },
    { id: 'b', text: '本文\nの段落' },
    { id: 'c' },
    { id: 'd', text: '四つめ' },
  ],
};
const kindWith = (display: KindDisplay | undefined): PreviewKind => ({
  kind: 'doc',
  validate: isDoc,
  display,
});
const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="5" height="5" fill="red"/></svg>';

describe('renderPreview', () => {
  it('makes the default outline from the units and carries the content hash', async () => {
    const kind = kindWith({ family: 'document', units });
    expect(previewCapability(kind)).toBe('outline');
    const preview = await renderPreview(kind, doc);
    expect(preview).toEqual({
      status: 'ready',
      format: 'outline',
      body: { lines: [{ unit: 'block', text: '段落 4件：見出し、本文 の段落、c ほか' }], more: 0 },
      contentHash: await contentHash(doc),
      inputs: [],
    });
    expect(defaultOutline(kind.display, doc, 'en')[0].text).toBe(
      '4 paragraphs: 見出し, 本文 の段落, c, …',
    );
  });

  it('is unsupported without units or with preview none, and never throws', async () => {
    expect(await renderPreview(kindWith(undefined), doc)).toMatchObject({
      status: 'unsupported',
      reason: 'no-preview',
    });
    expect(
      await renderPreview(
        kindWith({ family: 'document', units, preview: { capability: 'none' } }),
        doc,
      ),
    ).toMatchObject({ status: 'unsupported', reason: 'no-preview' });
    expect(
      await renderPreview(kindWith({ family: 'document', units }), doc, { format: 'svg' }),
    ).toMatchObject({ status: 'unsupported', reason: 'format-unsupported' });
  });

  it('returns every failure as a value', async () => {
    const outline = (fn: () => unknown) =>
      kindWith({
        family: 'document',
        units,
        preview: { capability: 'outline', outline: fn as never },
      });
    const image = (fn: () => unknown) =>
      kindWith({ family: 'document', preview: { capability: 'image', image: fn as never } });
    const cases: [PreviewKind, unknown, string][] = [
      [kindWith({ family: 'document', units }), { nope: 1 }, 'invalid-content'],
      [
        {
          kind: 'doc',
          validate: () => {
            throw new Error('x');
          },
          display: { family: 'document', units },
        },
        doc,
        'invalid-content',
      ],
      [
        outline(() => {
          throw new Error('boom');
        }),
        doc,
        'threw',
      ],
      [outline(() => 'not lines'), doc, 'invalid-output'],
      [outline(() => [{ text: 1 }]), doc, 'invalid-output'],
      [image(() => 42), doc, 'invalid-output'],
      [
        image(() => '<svg xmlns="http://www.w3.org/2000/svg">' + 'x'.repeat(300_000) + '</svg>'),
        doc,
        'output-too-large',
      ],
      [image(() => '<html><script>alert(1)</script></html>'), doc, 'unsafe-svg'],
      [
        outline(() => {
          const until = Date.now() + 30;
          while (Date.now() < until);
          return ['slow'];
        }),
        doc,
        'time-limit',
      ],
    ];
    for (const [kind, content, reason] of cases) {
      const preview = await renderPreview(kind, content, { limits: { timeMs: 10 } });
      expect(preview, reason).toMatchObject({ status: 'failed', reason });
    }
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(await renderPreview(kindWith({ family: 'document', units }), cyclic)).toMatchObject({
      status: 'failed',
    });
  });

  it('clips, cleans and counts outline lines; a Host may only tighten limits', async () => {
    const kind = kindWith({
      family: 'document',
      units,
      preview: {
        capability: 'outline',
        outline: () => [
          ...Array.from({ length: 20 }, (_, i) => `line ${i}\u0007`),
          'y'.repeat(200),
        ],
      },
    });
    const preview = await renderPreview(kind, doc, { limits: { lines: 5, lineLength: 1000 } });
    if (preview.status !== 'ready' || preview.format !== 'outline') throw new Error('not ready');
    expect(preview.body.lines.map((l) => l.text)).toEqual([
      'line 0',
      'line 1',
      'line 2',
      'line 3',
      'line 4',
    ]);
    expect(preview.body.more).toBe(16);
    const long = await renderPreview(kind, doc, { limits: { lines: 100 } });
    if (long.status !== 'ready' || long.format !== 'outline') throw new Error('not ready');
    expect(long.body.lines).toHaveLength(12);
    expect([...long.body.lines.at(-1)!.text].length).toBeLessThanOrEqual(120);
  });

  it('passes only declared inputs and records their versions; previewMatches checks them', async () => {
    let seen: unknown;
    const kind = kindWith({
      family: 'design',
      preview: {
        capability: 'image',
        inputs: ['font'],
        image: (_c, inputs) => {
          seen = Object.keys(inputs);
          return SVG;
        },
      },
    });
    expect(await renderPreview(kind, doc)).toMatchObject({
      status: 'failed',
      reason: 'missing-input',
    });
    const fontHash = await inputHash('bytes');
    const inputs = {
      font: { version: 'v2', hash: fontHash, data: 'bytes' },
      secret: { version: 'v1', hash: '0'.repeat(64), data: 'token' },
    };
    const preview = await renderPreview(kind, doc, { inputs });
    expect(seen).toEqual(['font']);
    expect(preview).toMatchObject({
      status: 'ready',
      format: 'svg',
      inputs: [{ name: 'font', version: 'v2', hash: fontHash }],
    });
    const hash = await contentHash(doc);
    const font = { name: 'font', version: 'v2', hash: fontHash };
    expect(previewMatches(preview, { contentHash: hash, inputs: [font] })).toBe(true);
    expect(previewMatches(preview, { contentHash: 'other', inputs: [font] })).toBe(false);
    expect(
      previewMatches(preview, { contentHash: hash, inputs: [{ ...font, version: 'v3' }] }),
    ).toBe(false);
    expect(previewMatches(preview, { contentHash: hash })).toBe(false);
    expect(
      previewMatches(await renderPreview(kind, doc), { contentHash: hash, inputs: [font] }),
    ).toBe(false);
  });

  it("honours a zero line length, and calls an image kind's own outline", async () => {
    const kind = kindWith({ family: 'document', units });
    const none = await renderPreview(kind, doc, { limits: { lineLength: 0 } });
    expect(none).toMatchObject({ status: 'ready', body: { lines: [] } });
    const image = kindWith({
      family: 'design',
      preview: { capability: 'image', image: () => SVG, outline: () => ['own text'] },
    });
    expect(await renderPreview(image, doc, { format: 'outline' })).toMatchObject({
      status: 'ready',
      body: { lines: [{ text: 'own text' }] },
    });
  });

  it('hashes, validates and previews one owned copy of the content', async () => {
    const draft = { blocks: [{ id: 'a', text: 'old' }] };
    const pending = renderPreview(kindWith({ family: 'document', units }), draft);
    draft.blocks[0].text = 'new';
    const preview = await pending;
    if (preview.status !== 'ready' || preview.format !== 'outline') throw new Error('not ready');
    expect(preview.body.lines[0].text).toContain('old');
    expect(preview.contentHash).toBe(await contentHash({ blocks: [{ id: 'a', text: 'old' }] }));
  });

  it('owns the inputs with the content and checks each hash against its data', async () => {
    const seen: unknown[] = [];
    const kind = kindWith({
      family: 'design',
      preview: {
        capability: 'image',
        inputs: ['font', 'bytes'],
        image: (_c, inputs) => {
          seen.push(inputs.font.data, Array.from(inputs.bytes.data as Uint8Array));
          return SVG;
        },
      },
    });
    const font = { glyphs: 'old' };
    const bytes = new Uint8Array([1, 2, 3]);
    const files = {
      font: { version: 'v1', hash: await inputHash(font), data: font },
      bytes: { version: 'v1', hash: await inputHash(bytes), data: bytes },
    };
    const pending = renderPreview(kind, doc, { inputs: files });
    font.glyphs = 'new';
    bytes[0] = 9;
    expect(await pending).toMatchObject({ status: 'ready' });
    expect(seen).toEqual([{ glyphs: 'old' }, [1, 2, 3]]);
    // A hash that does not describe the data is refused, for JSON data and for bytes.
    expect(
      await renderPreview(kind, doc, {
        inputs: { ...files, font: { ...files.font, data: { glyphs: 'other' } } },
      }),
    ).toMatchObject({ status: 'failed', reason: 'input-mismatch' });
    expect(
      await renderPreview(kind, doc, {
        inputs: { ...files, bytes: { ...files.bytes, data: new Uint8Array([1, 2, 4]) } },
      }),
    ).toMatchObject({ status: 'failed', reason: 'input-mismatch' });
  });

  it('gives the same preview for the same input', async () => {
    const kind = kindWith({ family: 'document', units });
    expect(JSON.stringify(await renderPreview(kind, doc))).toBe(
      JSON.stringify(await renderPreview(kind, structuredClone(doc))),
    );
  });
});

describe('sanitizeSvg', () => {
  const clean = (svg: string) => {
    const result = sanitizeSvg(svg);
    if (!result.ok) throw new Error(result.reason);
    return result.svg;
  };
  it('keeps shapes and drops scripts, events, styles, foreign HTML, images and outside links', () => {
    const out = clean(
      `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" onload="alert(1)" viewBox="0 0 10 10">
        <script>alert(1)</script>
        <style>rect{fill:url(https://x)}</style>
        <foreignObject><div xmlns="http://www.w3.org/1999/xhtml"><img src="x" onerror="alert(1)"/></div></foreignObject>
        <image href="https://evil.example/a.png"/>
        <a href="javascript:alert(1)"><rect width="1" height="1"/></a>
        <animate attributeName="href" to="javascript:alert(1)"/>
        <defs><linearGradient id="g"><stop offset="0" stop-color="red"/></linearGradient></defs>
        <rect width="5" height="5" fill="url(#g)" style="fill:red" onclick="x()"/>
        <rect width="5" height="5" fill="url(https://evil.example/#g)"/>
        <use href="#g"/><use xlink:href="https://evil.example/s.svg#a"/>
        <marker id="m"><circle r="1"/></marker><path d="M0 0L1 1L2 2" marker-mid="url(#m)"/>
        <text x="1" y="2">a &lt; b &amp; c</text>
        <a href="javascript:x()"><text>hidden link</text></a>
        <foreignObject><svg xmlns="http://www.w3.org/2000/svg"><text>hidden svg</text></svg></foreignObject>
        <rect width="1" height="1" fill="expression(alert(1))" stroke="javascript:x"/>
        <!-- comment --><?pi data?>
      </svg>`,
    );
    for (const bad of [
      'script',
      'alert',
      'style',
      'foreignObject',
      'image',
      'evil',
      'onload',
      'onclick',
      '<a',
      'animate',
      '<!--',
      '<?',
    ])
      expect(out, bad).not.toContain(bad);
    expect(out.match(/<svg/g)).toHaveLength(1);
    expect(out).toContain('fill="url(#g)"');
    expect(out).not.toContain('<use');
    // Nothing that repeats other elements where it is drawn (use, marker) survives.
    expect(out).not.toMatch(/marker/);
    expect(out).toContain('a &lt; b &amp; c');
    expect(out.startsWith('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">')).toBe(
      true,
    );
  });

  it('fails on a document type, a root that is not SVG, malformed XML and too much nesting', () => {
    for (const svg of [
      '<!DOCTYPE svg [<!ENTITY x "y">]><svg xmlns="http://www.w3.org/2000/svg">&x;</svg>',
      '<!DOCTYPE svg><svg xmlns="http://www.w3.org/2000/svg"/>',
      '<html xmlns="http://www.w3.org/1999/xhtml"/>',
      '<svg>no namespace</svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><g></svg>',
      '',
      '<svg xmlns="http://www.w3.org/2000/svg">' + '<g>'.repeat(70) + '</g>'.repeat(70) + '</svg>',
    ])
      expect(sanitizeSvg(svg).ok, svg.slice(0, 40)).toBe(false);
    const many = '<svg xmlns="http://www.w3.org/2000/svg">' + '<rect/>'.repeat(10_001) + '</svg>';
    expect(sanitizeSvg(many).ok).toBe(false);
  });

  it('refuses CSS escapes and writes href once', () => {
    const out = clean(
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><rect fill="u\\72l(https://evil.example/a.svg#g)" stroke="red"/><linearGradient id="h" xlink:href="#p" href="#q"/></svg>',
    );
    expect(out).not.toContain('evil');
    expect(out).toContain('stroke="red"');
    expect(out.match(/href=/g)).toHaveLength(1);
    expect(out).toContain('href="#q"');
    expect(clean(out)).toBe(out);
  });

  it('gives a fixed point: sanitizing the output again changes nothing', () => {
    const once = clean(SVG);
    expect(clean(once)).toBe(once);
  });
});
