import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { canonicalJson } from '@editor-platform/artifact-core';
import {
  IMAGE_PNG_REPRESENTATION,
  QUANTITY_REPRESENTATION,
  RepresentationRegistry,
  allowedPurposes,
  acceptedCitationsProblems,
  captureCitations,
  citationEnvelopeProblems,
  defaultRepresentationRegistry,
  imagePngFormat,
  issueRequestProblems,
  issuedPurposes,
  captureLimits,
  matchCitation,
  parseCitationEnvelope,
  projectorIdentityProblems,
  providedCitationsProblems,
  quantityFormat,
  resolveRequestProblems,
  useQuantity,
  verifyProjection,
  type AcceptedCitation,
  type CitationEnvelope,
  type ProvidedCitation,
  type ResolveRequest,
  type ResolveResult,
} from './citations';

const hex = (c: string) => c.repeat(64);
async function sha256(bytes: Uint8Array) {
  const d = await crypto.subtle.digest('SHA-256', bytes.slice());
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');
}
const crcTable = Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
function chunk(type: string, data: Uint8Array) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  let c = 0xffffffff;
  for (let i = 4; i < 8 + data.length; i++) c = crcTable[(c ^ out[i]) & 255] ^ (c >>> 8);
  view.setUint32(8 + data.length, (c ^ 0xffffffff) >>> 0);
  return out;
}
function png(width = 2, height = 1, extra: Uint8Array[] = []) {
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  ihdr.set([8, 6, 0, 0, 0], 8);
  const raw = new Uint8Array(height * (1 + width * 4));
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    ...extra,
    chunk('IDAT', new Uint8Array(deflateSync(raw))),
    chunk('IEND', new Uint8Array()),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const address = { kind: 'sheet-cell', version: 1, value: { sheet: 's1', cell: 'B2' } };
const provides: ProvidedCitation[] = [
  {
    target: { kind: 'artifact', version: 1 },
    usage: 'display',
    representation: IMAGE_PNG_REPRESENTATION,
    maxProjectionBytes: 2_000_000,
    reproducible: true,
  },
  {
    target: { kind: 'cell', version: 1 },
    usage: 'value',
    representation: QUANTITY_REPRESENTATION,
    maxProjectionBytes: 1024,
    reproducible: true,
  },
];
const accepts: AcceptedCitation[] = [
  {
    usage: 'display',
    representation: IMAGE_PNG_REPRESENTATION,
    destination: { address: { kind: 'slide-frame', version: 1 }, placement: 'object' },
  },
  {
    usage: 'value',
    representation: QUANTITY_REPRESENTATION,
    destination: {
      address: { kind: 'sheet-cell', version: 1 },
      placement: 'input',
      dimensions: ['m'],
    },
  },
];
const quantityBytes = quantityFormat.encode({ amount: '12', unit: 'mm', scale: 0 });
async function envelopeFor(bytes: Uint8Array, over: Partial<CitationEnvelope> = {}) {
  return {
    schemaVersion: 1,
    citationId: 'c-12',
    handle: 'h-0001',
    destination: { artifactId: 'estimate-1', address },
    source: {
      domain: 'cad',
      artifactId: 'part-7',
      versionId: 'v3',
      revision: 3,
      contentHash: hex('a'),
    },
    target: { kind: 'cell', version: 1, selector: { dimension: 'd-4' } },
    usage: 'value',
    purposes: ['display', 'compute', 'export'],
    representation: QUANTITY_REPRESENTATION,
    projector: {
      package: { id: 'cad', version: '1.2.0', integrity: `sha256:${hex('b')}` },
      runtime: { kind: 'quickjs', version: '0.32.0' },
      adapter: { name: 'dimension', version: 1 },
      recipe: { schema: 'cad-dimension', version: 1, value: { unit: 'mm' } },
      requires: [],
    },
    projection: { digest: await sha256(bytes), bytes: bytes.length, reproducible: true },
    dependencies: [],
    ...over,
  } as CitationEnvelope;
}
const request = (over: Partial<ResolveRequest> = {}): ResolveRequest => ({
  handle: 'h-0001',
  destination: {
    artifactId: 'estimate-1',
    citationId: 'c-12',
    address,
    version: { kind: 'editing', generation: 4 },
  },
  purpose: 'compute',
  ...over,
});
const registry = defaultRepresentationRegistry();

describe('C1 envelope, projector identity and tuples', () => {
  it('accepts a valid envelope and returns a frozen detached copy', async () => {
    const input = await envelopeFor(quantityBytes);
    expect(citationEnvelopeProblems(input)).toEqual([]);
    const parsed = parseCitationEnvelope(input);
    expect(parsed).toEqual(input);
    expect(parsed).not.toBe(input);
    expect(Object.isFrozen(parsed.source)).toBe(true);
  });
  it('refuses unknown fields, bad IDs, digests, byte counts and non-canonical JSON', async () => {
    const base = await envelopeFor(quantityBytes);
    const bad: unknown[] = [
      { ...base, extra: 1 },
      { ...base, schemaVersion: 2 },
      { ...base, citationId: '' },
      { ...base, handle: 'x'.repeat(513) },
      { ...base, handle: 7 },
      { ...base, citationId: '__proto__' },
      { ...base, projection: { ...base.projection, digest: 'ABC' } },
      { ...base, projection: { ...base.projection, bytes: -1 } },
      { ...base, projection: { ...base.projection, bytes: 1.5 } },
      { ...base, usage: 'execute' },
      { ...base, source: { ...base.source, revision: 0 } },
      { ...base, source: { ...base.source, contentHash: 'nothex' } },
      { ...base, target: { ...base.target, selector: { x: Number.NaN } } },
      { ...base, target: { ...base.target, selector: Object.assign([1], { length: 3 }) } },
      {
        ...base,
        destination: { ...base.destination, address: { kind: 'a', version: 0, value: 1 } },
      },
      { ...base, representation: { ...base.representation, extra: true } },
      { ...base, dependencies: [{ source: base.source, target: base.target }] },
      { ...base, target: { ...base.target, selector: JSON.parse('{"__proto__":{"x":1}}') } },
      Object.defineProperty({ ...base }, 'handle', { get: () => 'h', enumerable: true }),
      { ...base, target: { ...base.target, selector: new Date() } },
    ];
    for (const value of bad) expect(citationEnvelopeProblems(value)).not.toEqual([]);
  });
  it('checks the projector identity closely (C5: integrity, recipe, requires)', async () => {
    const { projector } = await envelopeFor(quantityBytes);
    expect(projectorIdentityProblems(projector)).toEqual([]);
    expect(
      projectorIdentityProblems({
        ...projector,
        package: { ...projector.package, integrity: hex('b') },
      }),
    ).not.toEqual([]);
    expect(
      projectorIdentityProblems({
        ...projector,
        requires: [
          { name: 'font', digest: hex('c') },
          { name: 'font', digest: hex('d') },
        ],
      }),
    ).not.toEqual([]);
    expect(
      projectorIdentityProblems({ ...projector, recipe: { schema: 'r', version: 1 } }),
    ).not.toEqual([]);
  });
  it('checks resolve and issue requests', async () => {
    expect(resolveRequestProblems(request())).toEqual([]);
    expect(
      resolveRequestProblems(
        request({
          destination: { ...request().destination, version: { kind: 'saved', versionId: 'v9' } },
        }),
      ),
    ).toEqual([]);
    expect(resolveRequestProblems(request({ purpose: 'run' as never }))).not.toEqual([]);
    expect(
      resolveRequestProblems({
        ...request(),
        destination: { ...request().destination, version: { kind: 'editing', generation: -1 } },
      }),
    ).not.toEqual([]);
    const env = await envelopeFor(quantityBytes);
    const issue = {
      operationId: 'op-1',
      destination: {
        artifactId: 'estimate-1',
        citationId: 'c-12',
        address,
        base: { generation: 4 },
      },
      source: env.source,
      target: env.target,
      usage: env.usage,
      representation: env.representation,
    };
    expect(issueRequestProblems(issue)).toEqual([]);
    expect(issueRequestProblems({ ...issue, operationId: '' })).not.toEqual([]);
    expect(issueRequestProblems({ ...issue, handle: 'h' })).not.toEqual([]);
  });
  it('validates provides and accepts as tuples', () => {
    expect(providedCitationsProblems(provides)).toEqual([]);
    expect(acceptedCitationsProblems(accepts)).toEqual([]);
    expect(providedCitationsProblems([...provides, provides[0]])).toContain(
      'provides[2]: duplicate tuple',
    );
    expect(providedCitationsProblems([])).not.toEqual([]);
    expect(providedCitationsProblems([{ ...provides[0], maxProjectionBytes: 0 }])).not.toEqual([]);
    // Dimensions belong to quantities only, and must be known units.
    expect(
      acceptedCitationsProblems([
        { ...accepts[0], destination: { ...accepts[0].destination, dimensions: ['m'] } },
      ]),
    ).not.toEqual([]);
    expect(
      acceptedCitationsProblems([
        { ...accepts[1], destination: { ...accepts[1].destination, dimensions: ['furlong'] } },
      ]),
    ).not.toEqual([]);
    expect(
      acceptedCitationsProblems([
        { ...accepts[0], destination: { ...accepts[0].destination, placement: 'anywhere' } },
      ]),
    ).not.toEqual([]);
  });
});

describe('C15 usage × purpose', () => {
  it('follows the default table and can only be narrowed', () => {
    expect(allowedPurposes('display')).toEqual(['display', 'export']);
    expect(allowedPurposes('value')).toEqual(['display', 'compute', 'export']);
    expect(allowedPurposes('link')).toEqual(['display', 'edit']);
    expect(allowedPurposes('derive')).toEqual(['edit']);
    expect(allowedPurposes('value', ['compute'], undefined)).toEqual(['compute']);
    expect(allowedPurposes('display', ['display', 'compute' as never])).toEqual(['display']);
  });
  it('refuses a tuple that tries to widen the purposes', () => {
    expect(
      providedCitationsProblems([{ ...provides[0], purposes: ['display', 'compute'] }]),
    ).not.toEqual([]);
    expect(acceptedCitationsProblems([{ ...accepts[1], purposes: ['compute'] }])).toEqual([]);
  });
  it('does not let a display projection be used for compute or edit', async () => {
    const bytes = png();
    const env = await envelopeFor(bytes, {
      usage: 'display',
      purposes: ['display', 'export'],
      representation: IMAGE_PNG_REPRESENTATION,
      destination: {
        artifactId: 'estimate-1',
        address: { kind: 'slide-frame', version: 1, value: 'f1' },
      },
    });
    const req = (purpose: ResolveRequest['purpose']) =>
      request({
        purpose,
        destination: { ...request().destination, address: env.destination.address },
      });
    for (const purpose of ['compute', 'edit'] as const)
      expect(
        await verifyProjection({ request: req(purpose), envelope: env, bytes, accepts, registry }),
      ).toEqual({ ok: false, reason: 'unsupported-purpose' });
    const shown = await verifyProjection<{ width: number; src: string }>({
      request: req('display'),
      envelope: env,
      bytes,
      accepts,
      registry,
    });
    expect(shown.ok && shown.value.width).toBe(2);
    expect(shown.ok && shown.value.src.startsWith('data:image/png;base64,')).toBe(true);
    // The Host's own restriction is intersected too.
    expect(
      await verifyProjection({
        request: req('export'),
        envelope: env,
        bytes,
        accepts,
        registry,
        hostPurposes: ['display'],
      }),
    ).toEqual({ ok: false, reason: 'unsupported-purpose' });
  });
});

describe('C2・C3 matching', () => {
  const wanted = {
    target: { kind: 'cell', version: 1 },
    usage: 'value' as const,
    representation: QUANTITY_REPRESENTATION,
    address: { kind: 'sheet-cell', version: 1 },
    unit: 'mm',
  };
  it('matches the same tuple on both sides', () => {
    const m = matchCitation(provides, accepts, wanted, registry);
    expect(m.ok && m.provided).toBe(provides[1]);
  });
  it('refuses derive when only display is declared, without falling back to an image', () => {
    expect(
      matchCitation(
        provides,
        accepts,
        {
          ...wanted,
          target: { kind: 'artifact', version: 1 },
          usage: 'derive',
          representation: IMAGE_PNG_REPRESENTATION,
          address: { kind: 'slide-frame', version: 1 },
        },
        registry,
      ),
    ).toEqual({ ok: false, reason: 'capability' });
  });
  it('refuses a wrong address kind or version, dimension, or an undeclared target kind/version', () => {
    for (const w of [
      { ...wanted, address: { kind: 'sheet-cell', version: 2 } },
      { ...wanted, address: { kind: 'slide-frame', version: 1 } },
      { ...wanted, unit: 'kg' },
      { ...wanted, unit: undefined },
      { ...wanted, target: { kind: 'cell', version: 2 } },
      { ...wanted, target: { kind: 'row', version: 1 } },
    ])
      expect(matchCitation(provides, accepts, w, registry)).toEqual({
        ok: false,
        reason: 'capability',
      });
  });
  it('refuses a representation the registry does not know', () => {
    const unknown = { namespace: 'oep', name: 'image-svg', version: 1 };
    expect(
      matchCitation(
        [{ ...provides[0], representation: unknown }],
        [{ ...accepts[0], representation: unknown }],
        {
          ...wanted,
          target: { kind: 'artifact', version: 1 },
          usage: 'display',
          representation: unknown,
          address: { kind: 'slide-frame', version: 1 },
        },
        registry,
      ),
    ).toEqual({ ok: false, reason: 'capability' });
  });
});

describe('C10 verified projection (14.1)', () => {
  it('decodes the value only from bytes that match the envelope', async () => {
    const env = await envelopeFor(quantityBytes);
    const result = await verifyProjection({
      request: request(),
      envelope: env,
      bytes: quantityBytes,
      accepts,
      registry,
    });
    expect(result).toEqual({
      ok: true,
      envelope: env,
      value: { amount: '12', unit: 'mm', scale: 0 },
    });
    expect(result.ok && Object.isFrozen(result.value)).toBe(true);
    expect(result.ok && Object.isFrozen(result.envelope.projector.recipe)).toBe(true);
  });
  it('fails when bytes differ but the digest string is the stored one (12 mm saved, 20 mm sent)', async () => {
    const env = await envelopeFor(quantityBytes);
    const other = quantityFormat.encode({ amount: '20', unit: 'mm', scale: 0 });
    expect(
      await verifyProjection({
        request: request(),
        envelope: env,
        bytes: other,
        accepts,
        registry,
      }),
    ).toEqual({ ok: false, reason: 'unavailable' });
  });
  it('fails on a different length, representation or a forged digest', async () => {
    const env = await envelopeFor(quantityBytes);
    const longer = new Uint8Array([...quantityBytes, 32]);
    expect(
      (
        await verifyProjection({
          request: request(),
          envelope: env,
          bytes: longer,
          accepts,
          registry,
        })
      ).ok,
    ).toBe(false);
    const forged = { ...env, projection: { ...env.projection, digest: hex('0') } };
    expect(
      (
        await verifyProjection({
          request: request(),
          envelope: forged,
          bytes: quantityBytes,
          accepts,
          registry,
        })
      ).ok,
    ).toBe(false);
    const asImage = { ...env, representation: IMAGE_PNG_REPRESENTATION };
    expect(
      await verifyProjection({
        request: request(),
        envelope: asImage,
        bytes: quantityBytes,
        accepts,
        registry,
      }),
    ).toEqual({ ok: false, reason: 'capability' });
    const v2 = { ...env, representation: { ...QUANTITY_REPRESENTATION, version: 2 } };
    expect(
      (
        await verifyProjection({
          request: request(),
          envelope: v2,
          bytes: quantityBytes,
          accepts,
          registry,
        })
      ).ok,
    ).toBe(false);
  });
  it('refuses a handle moved to another artifact, citation or address, and an unknown handle', async () => {
    const env = await envelopeFor(quantityBytes);
    const base = request();
    for (const req of [
      request({ handle: 'h-9999' }),
      request({ destination: { ...base.destination, artifactId: 'estimate-2' } }),
      request({ destination: { ...base.destination, citationId: 'c-13' } }),
      request({
        destination: {
          ...base.destination,
          address: { ...address, value: { sheet: 's1', cell: 'B3' } },
        },
      }),
    ])
      expect(
        await verifyProjection({
          request: req,
          envelope: env,
          bytes: quantityBytes,
          accepts,
          registry,
        }),
      ).toEqual({ ok: false, reason: 'unavailable' });
  });
  it('is not affected when the caller changes its bytes or the decoded value afterwards', async () => {
    const env = await envelopeFor(quantityBytes);
    const bytes = quantityBytes.slice();
    const pending = verifyProjection({
      request: request(),
      envelope: env,
      bytes,
      accepts,
      registry,
    });
    bytes.set(new TextEncoder().encode('{"amount":"99"'));
    const result = await pending;
    expect(result.ok && result.value).toEqual({ amount: '12', unit: 'mm', scale: 0 });
    expect(() => {
      if (result.ok) (result.value as { amount: string }).amount = '20';
    }).toThrow();
  });
  it('applies the smaller of the Host bound and the format bound', async () => {
    const env = await envelopeFor(quantityBytes);
    expect(
      await verifyProjection({
        request: request(),
        envelope: env,
        bytes: quantityBytes,
        accepts,
        registry,
        maxBytes: quantityBytes.length - 1,
      }),
    ).toEqual({ ok: false, reason: 'unavailable' });
  });
  it('refuses a quantity whose dimension the destination does not accept', async () => {
    const kg = quantityFormat.encode({ amount: '3', unit: 'kg', scale: 0 });
    const env = await envelopeFor(kg);
    expect(
      await verifyProjection({ request: request(), envelope: env, bytes: kg, accepts, registry }),
    ).toEqual({ ok: false, reason: 'capability' });
  });
});

describe('C14 representation formats', () => {
  it('refuses duplicate and malformed registrations, and unknown formats', () => {
    expect(() => new RepresentationRegistry([quantityFormat, quantityFormat])).toThrow(/already/);
    expect(
      () =>
        new RepresentationRegistry([
          { ...quantityFormat, id: { namespace: 'OEP', name: 'q', version: 1 } },
        ]),
    ).toThrow();
    expect(registry.get({ namespace: 'oep', name: 'image-svg', version: 1 })).toBeUndefined();
    expect(registry.get({ ...QUANTITY_REPRESENTATION, version: 2 })).toBeUndefined();
  });
  it('accepts only canonical quantity bytes with known units and finite decimals', () => {
    const enc = (s: string) => new TextEncoder().encode(s);
    expect(quantityFormat.decode(enc('{"amount":"12.5","scale":1,"unit":"mm"}'))).toEqual({
      amount: '12.5',
      unit: 'mm',
      scale: 1,
    });
    for (const text of [
      '{"amount":"12.5","unit":"mm","scale":1}',
      '{"amount":"12.5","scale":1,"unit":"mm","amount":"12.5"}',
      '{ "amount":"12.5","scale":1,"unit":"mm"}',
      '{"amount":"12.50","scale":2,"unit":"mm"}',
      '{"amount":"12.55","scale":1,"unit":"mm"}',
      '{"amount":"NaN","scale":0,"unit":"mm"}',
      '{"amount":12.5,"scale":1,"unit":"mm"}',
      '{"amount":"1","scale":0,"unit":"furlong"}',
      '{"amount":"1","scale":0,"unit":"mm","note":"x"}',
      '{"amount":"1","scale":0,"unit":"mm","__proto__":{}}',
    ])
      expect(() => quantityFormat.decode(enc(text)), text).toThrow();
    expect(() => quantityFormat.decode(new Uint8Array([0xff, 0xfe]))).toThrow();
  });
  it('accepts static sRGB PNG only', () => {
    expect(imagePngFormat.decode(png(3, 2))).toMatchObject({ width: 3, height: 2 });
    const svg = new TextEncoder().encode(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    );
    expect(() => imagePngFormat.decode(svg)).toThrow();
    expect(() => imagePngFormat.decode(png(1, 1, [chunk('acTL', new Uint8Array(8))]))).toThrow(
      /Animated/,
    );
    expect(() => imagePngFormat.decode(png(1, 1, [chunk('iCCP', new Uint8Array(4))]))).toThrow(
      /sRGB/,
    );
    expect(() => imagePngFormat.decode(png(5000, 1))).toThrow(/dimensions/);
    const broken = png();
    broken[20] ^= 1;
    expect(() => imagePngFormat.decode(broken)).toThrow();
    expect(() => imagePngFormat.decode(new Uint8Array([...png(), 0]))).toThrow();
  });
});

describe('14.3 quantities', () => {
  const q = { amount: '12.5', unit: 'mm', scale: 1 };
  it('passes the same unit at the same or finer scale', () => {
    expect(useQuantity(q, { unit: 'mm', scale: 2 })).toBe('12.5');
  });
  it('needs an explicit conversion for another unit or coarser scale', () => {
    expect(() => useQuantity(q, { unit: 'm', scale: 4 })).toThrow(/explicit-conversion-required/);
    expect(useQuantity(q, { unit: 'm', scale: 4, convert: { rounding: 'half-even' } })).toBe(
      '0.0125',
    );
    expect(() => useQuantity(q, { unit: 'mm', scale: 0 })).toThrow(/explicit-conversion-required/);
    expect(useQuantity(q, { unit: 'mm', scale: 0, convert: { rounding: 'half-even' } })).toBe('12');
  });
  it('never treats another dimension or currency as compatible', () => {
    expect(() =>
      useQuantity(q, { unit: 'kg', scale: 0, convert: { rounding: 'half-up' } }),
    ).toThrow(/unit-mismatch/);
    const yen = { amount: '1000', unit: 'currency:JPY:0', scale: 0 };
    expect(() =>
      useQuantity(yen, { unit: 'currency:USD:2', scale: 2, convert: { rounding: 'half-up' } }),
    ).toThrow(/unit-mismatch/);
    expect(useQuantity(yen, { unit: 'currency:JPY:0', scale: 0 })).toBe('1000');
  });
});

describe('C11・C13 capture (14.2)', () => {
  async function setup() {
    const one = quantityBytes;
    const two = quantityFormat.encode({ amount: '30', unit: 'mm', scale: 0 });
    const envOne = await envelopeFor(one);
    const envTwo = await envelopeFor(two, { citationId: 'c-13', handle: 'h-0002' });
    const reqOne = request();
    const reqTwo = request({
      handle: 'h-0002',
      destination: { ...reqOne.destination, citationId: 'c-13' },
    });
    const store = new Map<string, ResolveResult>([
      ['h-0001', { ok: true, envelope: envOne, bytes: one }],
      ['h-0002', { ok: true, envelope: envTwo, bytes: two }],
    ]);
    const resolver = {
      resolve: async (r: ResolveRequest) =>
        store.get(r.handle) ?? { ok: false as const, reason: 'unavailable' as const },
    };
    return { reqOne, reqTwo, store, resolver };
  }
  it('captures every citation and checks the context right before handing over', async () => {
    const { reqOne, reqTwo, resolver } = await setup();
    const result = await captureCitations({
      requests: [reqOne, reqTwo],
      resolver,
      accepts,
      registry,
      stillCurrent: () => true,
      signal: new AbortController().signal,
    });
    expect(result.ok && result.items.map((i) => (i.value as { amount: string }).amount)).toEqual([
      '12',
      '30',
    ]);
  });
  it('stops the whole capture when one citation is unavailable or forged', async () => {
    const { reqOne, reqTwo, store, resolver } = await setup();
    store.delete('h-0002');
    expect(
      await captureCitations({
        requests: [reqOne, reqTwo],
        resolver,
        accepts,
        registry,
        stillCurrent: () => true,
        signal: new AbortController().signal,
      }),
    ).toEqual({ ok: false, failed: 1, reason: 'unavailable' });
    const forged = store.get('h-0001') as Extract<ResolveResult, { ok: true }>;
    store.set('h-0002', { ...forged, envelope: { ...forged.envelope } });
    expect(
      (
        await captureCitations({
          requests: [reqOne, reqTwo],
          resolver,
          accepts,
          registry,
          stillCurrent: () => true,
          signal: new AbortController().signal,
        })
      ).ok,
    ).toBe(false);
  });
  it('does not hand over when the context changed or the run was aborted midway', async () => {
    const { reqOne, reqTwo, resolver } = await setup();
    expect(
      await captureCitations({
        requests: [reqOne, reqTwo],
        resolver,
        accepts,
        registry,
        stillCurrent: () => false,
        signal: new AbortController().signal,
      }),
    ).toEqual({ ok: false, failed: 2, reason: 'stale' });
    const controller = new AbortController();
    const aborting = {
      resolve: async (r: ResolveRequest, s: AbortSignal) => {
        const out = await resolver.resolve(r);
        controller.abort();
        void s;
        return out;
      },
    };
    expect(
      await captureCitations({
        requests: [reqOne, reqTwo],
        resolver: aborting,
        accepts,
        registry,
        stillCurrent: () => true,
        signal: controller.signal,
      }),
    ).toEqual({ ok: false, failed: 0, reason: 'aborted' });
  });
});

it('envelope JSON stays canonical when copied', async () => {
  const env = await envelopeFor(quantityBytes);
  expect(canonicalJson(parseCitationEnvelope(env))).toBe(canonicalJson(env));
});

describe('review fixes', () => {
  it('copies a Node Buffer instead of calling its shared-memory slice', async () => {
    const env = await envelopeFor(quantityBytes);
    const buffer = Buffer.from(quantityBytes);
    const pending = verifyProjection({
      request: request(),
      envelope: env,
      bytes: buffer,
      accepts,
      registry,
    });
    buffer.set(new TextEncoder().encode('{"amount":"99"'));
    const result = await pending;
    expect(result.ok && result.value).toEqual({ amount: '12', unit: 'mm', scale: 0 });
  });
  it('considers every accepted tuple, whatever their order', async () => {
    const env = await envelopeFor(quantityBytes);
    const shared = { usage: 'value' as const, representation: QUANTITY_REPRESENTATION };
    const displayOnly: AcceptedCitation = {
      ...shared,
      destination: { address: { kind: 'sheet-cell', version: 1 }, placement: 'object' },
      purposes: ['display'],
    };
    const massOnly: AcceptedCitation = {
      ...shared,
      destination: {
        address: { kind: 'sheet-cell', version: 1 },
        placement: 'inline',
        dimensions: ['kg'],
      },
    };
    const lengthInput: AcceptedCitation = {
      ...shared,
      destination: {
        address: { kind: 'sheet-cell', version: 1 },
        placement: 'input',
        dimensions: ['m'],
      },
    };
    expect(acceptedCitationsProblems([displayOnly, massOnly, lengthInput])).toEqual([]);
    for (const order of [
      [displayOnly, massOnly, lengthInput],
      [lengthInput, massOnly, displayOnly],
    ])
      expect(
        (
          await verifyProjection({
            request: request(),
            envelope: env,
            bytes: quantityBytes,
            accepts: order,
            registry,
          })
        ).ok,
      ).toBe(true);
    // Without a tuple that allows both the purpose and the dimension, it still fails.
    expect(
      await verifyProjection({
        request: request(),
        envelope: env,
        bytes: quantityBytes,
        accepts: [displayOnly, massOnly],
        registry,
      }),
    ).toEqual({ ok: false, reason: 'capability' });
    expect(
      await verifyProjection({
        request: request(),
        envelope: env,
        bytes: quantityBytes,
        accepts: [displayOnly],
        registry,
      }),
    ).toEqual({ ok: false, reason: 'unsupported-purpose' });
  });
});

describe('second review fixes', () => {
  it('validates the purposes bound to an envelope', async () => {
    const env = await envelopeFor(quantityBytes);
    for (const purposes of [[], ['display', 'display'], ['edit'], ['run'], undefined])
      expect(citationEnvelopeProblems({ ...env, purposes })).not.toEqual([]);
    expect(citationEnvelopeProblems({ ...env, purposes: ['compute'] })).toEqual([]);
  });
  it('keeps the source side narrowing: display-only value is never computed', async () => {
    const sourceDisplayOnly: ProvidedCitation = { ...provides[1], purposes: ['display'] };
    const destinationCompute: AcceptedCitation = { ...accepts[1], purposes: ['compute'] };
    expect(issuedPurposes(sourceDisplayOnly, accepts[1])).toEqual(['display']);
    expect(issuedPurposes(sourceDisplayOnly, destinationCompute)).toEqual([]);
    expect(issuedPurposes(provides[1], accepts[1], ['display', 'compute', 'edit'])).toEqual([
      'display',
      'compute',
    ]);
    const wanted = {
      target: { kind: 'cell', version: 1 },
      usage: 'value' as const,
      representation: QUANTITY_REPRESENTATION,
      address: { kind: 'sheet-cell', version: 1 },
      unit: 'mm',
    };
    expect(matchCitation([sourceDisplayOnly], [destinationCompute], wanted, registry)).toEqual({
      ok: false,
      reason: 'capability',
    });
    const m = matchCitation([sourceDisplayOnly], accepts, wanted, registry);
    expect(m.ok && m.purposes).toEqual(['display']);
    // The Host issued the envelope with the source's narrowing. The destination allows compute
    // and the Host adds no restriction, yet compute is refused.
    const env = await envelopeFor(quantityBytes, { purposes: ['display'] });
    expect(
      await verifyProjection({
        request: request({ purpose: 'compute' }),
        envelope: env,
        bytes: quantityBytes,
        accepts: [destinationCompute, accepts[1]],
        registry,
      }),
    ).toEqual({ ok: false, reason: 'unsupported-purpose' });
    expect(
      (
        await verifyProjection({
          request: request({ purpose: 'display' }),
          envelope: env,
          bytes: quantityBytes,
          accepts,
          registry,
        })
      ).ok,
    ).toBe(true);
  });
  it('ignores an overridden length or slice on a Uint8Array subclass', async () => {
    const env = await envelopeFor(quantityBytes);
    class Lying extends Uint8Array {
      override get length() {
        return 1;
      }
      override slice() {
        return this;
      }
    }
    const lying = new Lying(quantityBytes);
    const result = await verifyProjection({
      request: request(),
      envelope: env,
      bytes: lying,
      accepts,
      registry,
    });
    expect(result.ok && result.value).toEqual({ amount: '12', unit: 'mm', scale: 0 });
    const tooLong = Buffer.alloc(quantityFormat.maxBytes + 1);
    expect(
      await verifyProjection({
        request: request(),
        envelope: { ...env, projection: { ...env.projection, bytes: tooLong.length } },
        bytes: tooLong,
        accepts,
        registry,
      }),
    ).toEqual({ ok: false, reason: 'unavailable' });
  });
  it('refuses colour and metadata chunks other than sRGB', () => {
    expect(imagePngFormat.decode(png(1, 1, [chunk('sRGB', new Uint8Array([0]))])).width).toBe(1);
    for (const type of ['gAMA', 'cHRM', 'cICP', 'tEXt', 'iTXt', 'eXIf'])
      expect(() => imagePngFormat.decode(png(1, 1, [chunk(type, new Uint8Array(4))]))).toThrow(
        /not allowed/,
      );
  });
  async function store() {
    const twelve = quantityBytes;
    const twenty = quantityFormat.encode({ amount: '20', unit: 'mm', scale: 0 });
    const envTwelve = await envelopeFor(twelve);
    const envTwenty = await envelopeFor(twenty);
    return { twelve, twenty, envTwelve, envTwenty };
  }
  it('fails a capture when one handle comes back with two different envelopes', async () => {
    const { twelve, twenty, envTwelve, envTwenty } = await store();
    let calls = 0;
    const flipping = {
      resolve: async (): Promise<ResolveResult> =>
        calls++ === 0
          ? { ok: true, envelope: envTwelve, bytes: twelve }
          : { ok: true, envelope: envTwenty, bytes: twenty },
    };
    const run = (resolver: typeof flipping) =>
      captureCitations({
        requests: [request(), request()],
        resolver,
        accepts,
        registry,
        stillCurrent: () => true,
        signal: new AbortController().signal,
      });
    expect(await run(flipping)).toEqual({ ok: false, failed: 1, reason: 'inconsistent' });
    const steady = {
      resolve: async (): Promise<ResolveResult> => ({
        ok: true,
        envelope: envTwelve,
        bytes: twelve,
      }),
    };
    const same = await run(steady);
    expect(same.ok && same.items.length).toBe(2);
  });
  it('bounds the number of citations and their total bytes, with no partial result', async () => {
    const { twelve, envTwelve } = await store();
    const resolver = {
      resolve: async (): Promise<ResolveResult> => ({
        ok: true,
        envelope: envTwelve,
        bytes: twelve,
      }),
    };
    const run = (count: number, limits?: { citations?: number; totalBytes?: number }) =>
      captureCitations({
        requests: Array.from({ length: count }, () => request()),
        resolver,
        accepts,
        registry,
        limits,
        stillCurrent: () => true,
        signal: new AbortController().signal,
      });
    expect(await run(captureLimits.citations + 1)).toEqual({
      ok: false,
      failed: 0,
      reason: 'limit',
    });
    expect(await run(3, { citations: 2 })).toEqual({ ok: false, failed: 0, reason: 'limit' });
    expect(await run(3, { totalBytes: twelve.length * 2 })).toEqual({
      ok: false,
      failed: 2,
      reason: 'limit',
    });
    // A Host cannot raise the bounds.
    expect(await run(captureLimits.citations + 1, { citations: 10_000 })).toEqual({
      ok: false,
      failed: 0,
      reason: 'limit',
    });
    expect((await run(3)).ok).toBe(true);
  });
});
