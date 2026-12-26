import { requireMedia } from './tracks';

export interface Element {
  id: number;
  at: number;
  data: number;
  end: number;
}

export class WebmElements {
  readonly view: DataView;
  private count = 0;

  constructor(readonly bytes: Uint8Array<ArrayBuffer>) {
    this.view = new DataView(bytes.buffer);
  }

  vint(at: number, end: number, kind: 'id' | 'size' | 'value' = 'value') {
    const first = this.bytes[at];
    requireMedia(at < end && first > 0, 'Invalid WebM EBML integer');
    const size = Math.clz32(first) - 23;
    requireMedia(at + size <= end && (kind !== 'id' || size <= 4), 'Truncated WebM EBML integer');
    const marker = 128 >> (size - 1);
    let value = BigInt(kind === 'id' ? first : first ^ marker);
    for (let i = 1; i < size; i++) value = value * 256n + BigInt(this.bytes[at + i]);
    requireMedia(
      (kind !== 'size' || value !== (1n << BigInt(7 * size)) - 1n) &&
        value <= BigInt(Number.MAX_SAFE_INTEGER),
      'Unknown length or unsafe WebM EBML integer',
    );
    return { value: Number(value), next: at + size };
  }

  elements(at: number, end: number): Element[] {
    const elements: Element[] = [];
    while (at < end) {
      requireMedia(++this.count <= 250000, 'WebM element quota');
      const id = this.vint(at, end, 'id');
      const length = this.vint(id.next, end, 'size');
      requireMedia(length.value <= end - length.next, 'Truncated WebM element');
      const tail = length.next + length.value;
      elements.push({ id: id.value, at, data: length.next, end: tail });
      at = tail;
    }
    return elements;
  }

  children(element: Element) {
    return this.elements(element.data, element.end);
  }

  field(elements: Element[], id: number, required: true): Element;
  field(elements: Element[], id: number, required?: false): Element | undefined;
  field(elements: Element[], id: number, required = false) {
    const matches = elements.filter((e) => e.id === id);
    requireMedia(
      matches.length <= 1 && (!required || matches.length === 1),
      'Missing or duplicate WebM field ' + id.toString(16),
    );
    return matches[0];
  }

  int(element: Element, signed = false) {
    const size = element.end - element.data;
    requireMedia(size >= 1 && size <= 8, 'Invalid WebM integer width');
    let value = 0n;
    for (let i = element.data; i < element.end; i++) value = value * 256n + BigInt(this.bytes[i]);
    if (signed && this.bytes[element.data] & 128) value -= 1n << BigInt(size * 8);
    requireMedia(
      value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER),
      'Unsafe WebM integer',
    );
    return Number(value);
  }

  uint(elements: Element[], id: number, fallback?: number) {
    const element = this.field(elements, id);
    if (element) return this.int(element);
    requireMedia(fallback !== undefined, 'Missing WebM integer ' + id.toString(16));
    return fallback;
  }

  text(element: Element) {
    requireMedia(element.end - element.data <= 32, 'WebM identifier quota');
    return String.fromCharCode(...this.bytes.subarray(element.data, element.end));
  }

  float(element: Element) {
    const size = element.end - element.data;
    requireMedia(size === 4 || size === 8, 'Invalid WebM float width');
    return size === 4 ? this.view.getFloat32(element.data) : this.view.getFloat64(element.data);
  }
}
