/** Count retained backing buffers, including subarray parents, only once per entry. */
export function bufferBytes(value: unknown) {
  const seen = new Set<object>();
  function size(v: unknown): number {
    if (!v || typeof v !== 'object' || seen.has(v)) return 0;
    seen.add(v);
    if (ArrayBuffer.isView(v)) return size(v.buffer);
    if (v instanceof ArrayBuffer) return v.byteLength;
    return Object.values(v).reduce<number>((sum, x) => sum + size(x), 0);
  }
  return size(value);
}

// Per active design: half for the Host's results, one quarter each for shapes
// and view-local results. The two displayed frames are owned by their panes.
export function displayBudget() {
  return (
    (typeof matchMedia !== 'undefined' &&
    matchMedia('(max-width: 760px), (pointer: coarse)').matches
      ? 32
      : 64) *
    1024 *
    1024
  );
}

/** No prefetch. A pair and two neighbours at most; oversized results are not cached. */
export class DisplayStore<T> {
  private readonly entries = new Map<string, { value: T; bytes: number }>();
  private used = 0;
  constructor(
    private readonly limit = 4,
    private readonly budget = displayBudget() / 4,
  ) {}
  get(id: string) {
    const entry = this.entries.get(id);
    if (entry) {
      this.entries.delete(id);
      this.entries.set(id, entry);
    }
    return entry?.value;
  }
  delete(id: string) {
    this.used -= this.entries.get(id)?.bytes ?? 0;
    this.entries.delete(id);
  }
  set(id: string, value: T) {
    this.delete(id);
    const bytes = bufferBytes(value);
    if (bytes > this.budget || this.limit < 1) return;
    this.entries.set(id, { value, bytes });
    this.used += bytes;
    while (this.entries.size > this.limit || this.used > this.budget)
      this.delete(this.entries.keys().next().value!);
  }
  clear() {
    this.entries.clear();
    this.used = 0;
  }
}
