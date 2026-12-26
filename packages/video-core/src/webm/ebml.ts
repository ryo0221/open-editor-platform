export interface Element {
  header: Uint8Array;
  parts: readonly Part[];
  byteLength: number;
}

type Part = Element | Uint8Array;

function integer(value: bigint, width: number): Uint8Array {
  const bytes = new Uint8Array(width);
  for (let index = width - 1; index >= 0; index--) {
    bytes[index] = Number(value & 255n);
    value >>= 8n;
  }
  return bytes;
}

function widthOf(value: bigint) {
  let width = 1;
  while (value >= 1n << BigInt(width * 8)) width++;
  return width;
}

export function elementId(id: number): Uint8Array {
  return integer(BigInt(id), widthOf(BigInt(id)));
}

export function element(id: number, ...parts: Part[]): Element {
  return master(id, parts);
}

export function master(id: number, parts: readonly Part[]): Element {
  const size = parts.reduce((total, part) => total + part.byteLength, 0);
  const value = BigInt(size);
  let width = 1;
  while (value >= (1n << BigInt(7 * width)) - 1n) width++;
  const tag = elementId(id);
  const header = new Uint8Array(tag.length + width);
  header.set(tag);
  header.set(integer((1n << BigInt(7 * width)) | value, width), tag.length);
  return { header, parts, byteLength: header.length + size };
}

export function uint(id: number, value: number | bigint, width = widthOf(BigInt(value))) {
  return element(id, integer(BigInt(value), width));
}

export function positiveInt(id: number, value: bigint) {
  // Reserve the high bit for the sign of an EBML signed integer.
  return element(id, integer(value, widthOf(value * 2n)));
}

export function float(id: number, value: number) {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setFloat64(0, value);
  return element(id, bytes);
}

const encoder = new TextEncoder();

export function string(id: number, value: string) {
  return element(id, encoder.encode(value));
}

export function serialize(...elements: Element[]): Uint8Array {
  const bytes = new Uint8Array(elements.reduce((size, entry) => size + entry.byteLength, 0));
  let offset = 0;
  function append(part: Part) {
    if (part instanceof Uint8Array) {
      bytes.set(part, offset);
      offset += part.length;
    } else {
      append(part.header);
      part.parts.forEach(append);
    }
  }
  elements.forEach(append);
  return bytes;
}
