/**
 * Representation formats for cross-artifact citations (docs/cross-artifact-citation-design.md
 * 9.1・9.2・14.1). An Editor kind says what an artifact is; a representation says what the bytes
 * of one projection are (a PNG image, a quantity with a unit). Formats are shared between Editors,
 * so they live in their own registry, separate from the kind registry.
 *
 * Every format fixes the exact bytes its digest covers and how to decode them. A value used by a
 * destination is always decoded from verified bytes, never taken from a separate field.
 */
import { canonicalJson } from '@editor-platform/artifact-core';
import { CalculationError, decimal, unitInfo } from '@editor-platform/calculation-core';

export interface RepresentationId {
  namespace: string;
  name: string;
  version: number;
}
export interface RepresentationFormat<V = unknown> {
  readonly id: Readonly<RepresentationId>;
  /** The format's own upper bound for one projection. A Host may set a smaller one. */
  readonly maxBytes: number;
  /** Decode the exact stored bytes. Throws unless they are the format's canonical form. The
   * result is deeply frozen and shares nothing with the given bytes. */
  decode(bytes: Uint8Array): V;
  /** The canonical bytes for a value. `decode(encode(v))` equals `v`. */
  encode(value: V): Uint8Array;
}

const namePattern = /^[a-z][a-z0-9-]{0,63}$/;
export function representationIdProblems(value: unknown, path = 'representation'): string[] {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return [`${path}: expected an object`];
  const r = value as Record<string, unknown>;
  const problems: string[] = [];
  for (const key of Object.keys(r))
    if (!['namespace', 'name', 'version'].includes(key))
      problems.push(`${path}: unknown property ${key}`);
  for (const key of ['namespace', 'name'] as const)
    if (typeof r[key] !== 'string' || !namePattern.test(r[key] as string))
      problems.push(`${path}.${key}: invalid`);
  if (!Number.isSafeInteger(r.version) || (r.version as number) < 1)
    problems.push(`${path}.version: invalid`);
  return problems;
}
export const representationKey = (id: RepresentationId) =>
  `${id.namespace}/${id.name}@${id.version}`;
export const sameRepresentation = (a: RepresentationId, b: RepresentationId) =>
  a.namespace === b.namespace && a.name === b.name && a.version === b.version;

function freezeDeep<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freezeDeep(child);
    Object.freeze(value);
  }
  return value;
}

/** Shared registry of representation formats. Duplicate and malformed registrations are refused. */
export class RepresentationRegistry {
  private formats = new Map<string, RepresentationFormat>();
  constructor(formats: readonly RepresentationFormat[] = []) {
    for (const format of formats) this.register(format);
  }
  register(format: RepresentationFormat): void {
    const problems = representationIdProblems(format?.id);
    if (problems.length) throw new Error(`Invalid representation: ${problems[0]}`);
    if (
      !Number.isSafeInteger(format.maxBytes) ||
      format.maxBytes < 1 ||
      typeof format.decode !== 'function' ||
      typeof format.encode !== 'function'
    )
      throw new Error('Invalid representation format');
    const key = representationKey(format.id);
    if (this.formats.has(key)) throw new Error(`Representation already registered: ${key}`);
    this.formats.set(
      key,
      Object.freeze({
        id: Object.freeze({ ...format.id }),
        maxBytes: format.maxBytes,
        decode: format.decode.bind(format),
        encode: format.encode.bind(format),
      }),
    );
  }
  /** The registered format with exactly this namespace, name and version, or undefined. */
  get(id: RepresentationId): RepresentationFormat | undefined {
    return representationIdProblems(id).length
      ? undefined
      : this.formats.get(representationKey(id));
  }
}

// ---- oep/quantity@1 -------------------------------------------------------------------------

export const QUANTITY_REPRESENTATION = Object.freeze({
  namespace: 'oep',
  name: 'quantity',
  version: 1,
}) satisfies RepresentationId;
/**
 * A decimal quantity. `amount` is the canonical decimal text of `calculation-core`, `unit` a
 * `calculation-core` unit expression (currency is `currency:JPY:0`) and `scale` the number of
 * fractional digits the amount is precise to; the amount never has more fractional digits.
 */
export interface QuantityValue {
  readonly amount: string;
  readonly unit: string;
  readonly scale: number;
}
function quantityProblems(value: unknown): string[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return ['not an object'];
  const q = value as Record<string, unknown>;
  const keys = Object.keys(q).sort();
  if (canonicalJson(keys) !== canonicalJson(['amount', 'scale', 'unit']))
    return ['unknown or missing property'];
  if (!Number.isSafeInteger(q.scale) || (q.scale as number) < 0 || (q.scale as number) > 12)
    return ['invalid scale'];
  try {
    const d = decimal(q.amount as string);
    if (d.scale > (q.scale as number)) return ['amount is more precise than scale'];
    if (typeof q.unit !== 'string') return ['invalid unit'];
    unitInfo(q.unit);
  } catch (error) {
    return [error instanceof CalculationError ? error.code : 'invalid quantity'];
  }
  return [];
}
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
export const quantityFormat: RepresentationFormat<QuantityValue> = Object.freeze({
  id: QUANTITY_REPRESENTATION,
  maxBytes: 1024,
  decode(bytes: Uint8Array): QuantityValue {
    if (bytes.length > 1024) throw new Error('Quantity projection is too large');
    const text = utf8.decode(bytes);
    const value: unknown = JSON.parse(text);
    const problems = quantityProblems(value);
    if (problems.length) throw new Error(`Invalid quantity: ${problems[0]}`);
    // Only the canonical bytes are accepted: no whitespace, key order, duplicate keys or escapes
    // that would let two byte strings (and two digests) stand for one quantity.
    if (canonicalJson(value) !== text) throw new Error('Quantity bytes are not canonical');
    const q = value as QuantityValue;
    return freezeDeep({ amount: q.amount, unit: q.unit, scale: q.scale });
  },
  encode(value: QuantityValue): Uint8Array {
    const problems = quantityProblems(value);
    if (problems.length) throw new Error(`Invalid quantity: ${problems[0]}`);
    return new TextEncoder().encode(
      canonicalJson({ amount: value.amount, unit: value.unit, scale: value.scale }),
    );
  },
});

// ---- oep/image-png@1 ------------------------------------------------------------------------

export const IMAGE_PNG_REPRESENTATION = Object.freeze({
  namespace: 'oep',
  name: 'image-png',
  version: 1,
}) satisfies RepresentationId;
export const imagePngLimits = Object.freeze({
  bytes: 4 * 1024 * 1024,
  dimension: 4096,
  pixels: 16 * 1024 * 1024,
});
/** A static PNG in sRGB. `src` is a `data:image/png;base64,` URL of exactly the verified bytes. */
export interface ImagePngValue {
  readonly width: number;
  readonly height: number;
  readonly src: string;
}
const crcTable = Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
function crc(bytes: Uint8Array, start: number, end: number) {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = crcTable[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
/**
 * Chunks a `oep/image-png@1` projection may hold. Everything else is refused, including the
 * chunks that would change how pixel values map to colour (`iCCP`, `gAMA`, `cHRM`, `cICP`,
 * `mDCV`, `cLLI`), animation (`acTL`, `fcTL`, `fdAT`) and text metadata. Pixel values therefore
 * always mean sRGB; an `sRGB` chunk may say so explicitly.
 */
const pngChunks = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'sRGB', 'tRNS', 'bKGD', 'pHYs']);
/**
 * Bounded **structural** check of a static PNG: signature, chunk lengths and CRCs, IHDR first,
 * IEND last with nothing after it, IDAT present, only the allowed chunks. It does not decode the
 * IDAT stream: whether the pixels decode is checked where the image is drawn or exported (stage
 * O2), and an image that fails to decode there is treated as unavailable, never shown as success.
 */
function pngInfo(bytes: Uint8Array): { width: number; height: number } {
  if (
    bytes.length > imagePngLimits.bytes ||
    bytes.length < 57 ||
    [137, 80, 78, 71, 13, 10, 26, 10].some((v, i) => bytes[i] !== v)
  )
    throw new Error('Invalid PNG signature or size');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8,
    width = 0,
    height = 0,
    idat = false;
  while (offset < bytes.length) {
    if (offset + 12 > bytes.length) throw new Error('Truncated PNG');
    const size = view.getUint32(offset),
      end = offset + 8 + size;
    if (end + 4 > bytes.length) throw new Error('Invalid PNG chunk');
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    if (!/^[A-Za-z]{4}$/.test(type) || crc(bytes, offset + 4, end) !== view.getUint32(end))
      throw new Error('PNG integrity check failed');
    if ((offset === 8) !== (type === 'IHDR')) throw new Error('Invalid PNG header');
    if (type === 'IHDR') {
      if (size !== 13) throw new Error('Invalid PNG header');
      width = view.getUint32(offset + 8);
      height = view.getUint32(offset + 12);
      if (
        !width ||
        !height ||
        width > imagePngLimits.dimension ||
        height > imagePngLimits.dimension ||
        width * height > imagePngLimits.pixels
      )
        throw new Error('PNG dimensions exceed the limit');
    }
    if (type === 'acTL') throw new Error('Animated PNG is not a static image');
    if (!pngChunks.has(type))
      throw new Error(`PNG chunk ${type} is not allowed (static sRGB images only)`);
    if (type === 'IDAT') idat = true;
    offset = end + 4;
    if (type === 'IEND') {
      if (size || offset !== bytes.length || !idat) throw new Error('Invalid PNG end');
      return { width, height };
    }
  }
  throw new Error('PNG has no end');
}
function base64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
export const imagePngFormat: RepresentationFormat<ImagePngValue> = Object.freeze({
  id: IMAGE_PNG_REPRESENTATION,
  maxBytes: imagePngLimits.bytes,
  decode(bytes: Uint8Array): ImagePngValue {
    const { width, height } = pngInfo(bytes);
    return Object.freeze({ width, height, src: `data:image/png;base64,${base64(bytes)}` });
  },
  encode(value: ImagePngValue): Uint8Array {
    const prefix = 'data:image/png;base64,';
    if (!value || typeof value.src !== 'string' || !value.src.startsWith(prefix))
      throw new Error('Invalid PNG value');
    const raw = atob(value.src.slice(prefix.length));
    const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
    const info = pngInfo(bytes);
    if (info.width !== value.width || info.height !== value.height)
      throw new Error('PNG value does not match its bytes');
    return bytes;
  },
});

/** A registry with the formats every OEP Host knows: `oep/image-png@1` and `oep/quantity@1`. */
export const defaultRepresentationRegistry = () =>
  new RepresentationRegistry([imagePngFormat, quantityFormat] as RepresentationFormat[]);
