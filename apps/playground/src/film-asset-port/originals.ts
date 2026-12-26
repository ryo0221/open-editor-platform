import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import type {
  AssetPortError,
  ByteRange,
  OriginalMetadata,
} from '@editor-platform/editor-host/asset-port';
import {
  admissionRejected,
  validMetadata,
  type OriginalStore,
  type StoredOriginal,
} from '@editor-platform/editor-host/asset-port/reference';

const blockBytes = 1024 * 1024;

interface Quota {
  readonly physicalBytes: number;
  readonly logicalBytes: number;
}
interface Usage {
  pending: number;
  used: number;
}
type BlobBlocks = readonly Readonly<{ end: number; blob: Blob }>[];
interface StoredBlob {
  readonly original: StoredOriginal;
  readonly verifiedBlocks: BlobBlocks;
  charged: number;
  quarantined: boolean;
}

async function hashBlob(blob: Blob, hash: ReturnType<typeof sha256.create>, signal: AbortSignal) {
  for (let start = 0; start < blob.size; start += blockBytes) {
    signal.throwIfAborted();
    const data = await blob.slice(start, start + blockBytes).arrayBuffer();
    signal.throwIfAborted();
    hash.update(new Uint8Array(data));
  }
}

async function readBlobRange(blob: Blob, signal: AbortSignal) {
  signal.throwIfAborted();
  if (typeof FileReader === 'undefined') return blob.arrayBuffer();
  const reader = new FileReader();
  const abort = () => reader.abort();
  try {
    return await new Promise<ArrayBuffer>((resolve, reject) => {
      signal.addEventListener('abort', abort, { once: true });
      reader.onload = () => {
        if (reader.result instanceof ArrayBuffer) resolve(reader.result);
        else reject(new Error('Expected original range bytes'));
      };
      reader.onerror = () => reject(reader.error);
      reader.onabort = () => reject(signal.reason);
      reader.readAsArrayBuffer(blob);
    });
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

async function* incomingParts(source: Blob | AsyncIterable<Blob>, signal: AbortSignal) {
  signal.throwIfAborted();
  if (source instanceof Blob) {
    yield source;
    return;
  }
  const iterator = source[Symbol.asyncIterator]();
  try {
    for (;;) {
      signal.throwIfAborted();
      let abort!: () => void;
      const cancellation = new Promise<never>((_, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
      });
      let part: IteratorResult<Blob>;
      try {
        part = await Promise.race([iterator.next(), cancellation]);
      } finally {
        signal.removeEventListener('abort', abort);
      }
      if (part.done) return;
      yield part.value;
    }
  } finally {
    // Release the Host reservation even when an upstream producer is still unwinding.
    void Promise.resolve()
      .then(() => iterator.return?.())
      .catch(() => {});
  }
}

export async function measureBlob(blob: Blob, signal: AbortSignal) {
  const hash = sha256.create();
  await hashBlob(blob, hash, signal);
  signal.throwIfAborted();
  return { sha256: bytesToHex(hash.digest()), byteLength: blob.size };
}

/** Local immutable Blob storage. Capacity and object lookup are both scoped to a Project. */
export class PlaygroundOriginals implements OriginalStore {
  protected readonly payloads = new WeakMap<StoredOriginal, BlobBlocks>();
  private readonly quotas: ReadonlyMap<string, Quota>;
  private readonly projects = new Map<string, Map<string, StoredBlob>>();
  private readonly usage = new Map<string, Usage>();
  private readonly pending = new Map<string, number>();

  constructor(physicalBytes: number, quotas: ReadonlyMap<string, Quota>) {
    this.quotas = new Map([...quotas].map(([id, quota]) => [id, { ...quota }]));
    let free = physicalBytes;
    const validSize = (size: number) => Number.isSafeInteger(size) && size >= 0;
    for (const quota of this.quotas.values()) {
      if (
        !validSize(quota.physicalBytes) ||
        !validSize(quota.logicalBytes) ||
        quota.physicalBytes > free
      )
        throw new RangeError('Invalid Project capacity allocation');
      free -= quota.physicalBytes;
    }
    if (!validSize(physicalBytes)) throw new RangeError('Invalid storage capacity');
  }

  private key(projectId: string, hash: string) {
    return JSON.stringify([projectId, hash]);
  }

  usageFor(projectId: string) {
    const quota = this.quotas.get(projectId);
    if (!quota) return undefined;
    const { used, pending } = this.usage.get(projectId) ?? { used: 0, pending: 0 };
    return {
      used,
      reserved: pending,
      logicalRemaining: quota.logicalBytes - used - pending,
      physicalRemaining: quota.physicalBytes - used - pending,
    };
  }

  async ingest(
    projectId: string,
    input: OriginalMetadata,
    source: Blob | AsyncIterable<Blob>,
    signal: AbortSignal,
  ) {
    const metadata = { ...input };
    const available = this.usageFor(projectId);
    if (!available) return admissionRejected('access-denied');
    if (!validMetadata(metadata)) return admissionRejected('invalid-reference');
    if (metadata.byteLength > Math.min(available.logicalRemaining, available.physicalRemaining))
      return admissionRejected('quota-exceeded');

    const key = this.key(projectId, metadata.sha256);
    const usage = this.usage.get(projectId) ?? { pending: 0, used: 0 };
    this.usage.set(projectId, usage);
    usage.pending += metadata.byteLength;
    this.pending.set(key, (this.pending.get(key) ?? 0) + 1);
    try {
      const hash = sha256.create();
      let length = 0;
      const blocks: BlobBlocks[number][] = [];
      for await (const part of incomingParts(source, signal)) {
        signal.throwIfAborted();
        const blob = Blob.prototype.slice.call(part);
        if (blob.size > metadata.byteLength - length)
          return { status: 'rejected', code: 'metadata-mismatch' } as const;
        if (!blob.size) continue;
        await hashBlob(blob, hash, signal);
        length += blob.size;
        blocks.push(Object.freeze({ end: length, blob }));
      }
      signal.throwIfAborted();
      if (length !== metadata.byteLength)
        return { status: 'rejected', code: 'metadata-mismatch' } as const;
      if (bytesToHex(hash.digest()) !== metadata.sha256)
        return { status: 'rejected', code: 'hash-mismatch' } as const;

      const project = this.projects.get(projectId) ?? new Map<string, StoredBlob>();
      const prior = project.get(metadata.sha256);
      if (prior?.quarantined) return { status: 'rejected', code: 'unverifiable' } as const;
      if (prior && prior.original.mediaType !== metadata.mediaType)
        return { status: 'rejected', code: 'metadata-mismatch' } as const;
      const stored = prior ?? {
        original: Object.freeze({ ...metadata, projectId, key: crypto.randomUUID() }),
        verifiedBlocks: Object.freeze(blocks),
        charged: 0,
        quarantined: false,
      };
      if (!prior) this.payloads.set(stored.original, stored.verifiedBlocks);
      stored.charged += length;
      usage.used += length;
      project.set(metadata.sha256, stored);
      this.projects.set(projectId, project);
      // The public result has no storage generation or duplicate indicator.
      return { status: 'stored', metadata } as const;
    } catch {
      return { status: 'rejected', code: signal.aborted ? 'cancelled' : 'unverifiable' } as const;
    } finally {
      usage.pending -= metadata.byteLength;
      const pending = this.pending.get(key)! - 1;
      if (pending) this.pending.set(key, pending);
      else this.pending.delete(key);
    }
  }

  find(projectId: string, hash: string) {
    const stored = this.projects.get(projectId)?.get(hash);
    return stored?.quarantined ? undefined : stored?.original;
  }

  async verify(original: StoredOriginal, signal: AbortSignal): Promise<AssetPortError | undefined> {
    if (signal.aborted) return 'cancelled';
    const stored = this.projects.get(original.projectId)?.get(original.sha256);
    if (stored?.original.key !== original.key || stored.quarantined) return 'original-mismatch';
    const blocks = this.payloads.get(stored.original);
    // The admitted snapshot is immutable, so only a changed backing payload needs hashing.
    if (blocks === stored.verifiedBlocks) return;
    stored.quarantined = true;
    if (!blocks) return 'unverifiable';

    try {
      const hash = sha256.create();
      let length = 0;
      for (const { blob } of blocks) {
        length += blob.size;
        if (length > original.byteLength) return 'metadata-mismatch';
        await hashBlob(blob, hash, signal);
      }
      signal.throwIfAborted();
      if (length !== original.byteLength) return 'metadata-mismatch';
      return bytesToHex(hash.digest()) === original.sha256 ? 'original-mismatch' : 'hash-mismatch';
    } catch {
      return signal.aborted ? 'cancelled' : 'unverifiable';
    }
  }

  async read(
    original: StoredOriginal,
    { start, endExclusive }: ByteRange,
    signal: AbortSignal,
  ): Promise<Uint8Array | AssetPortError> {
    const stored = this.projects.get(original.projectId)?.get(original.sha256);
    if (stored?.original.key !== original.key) return 'original-mismatch';
    const failure = await this.verify(original, signal);
    if (failure) return failure;
    const blocks = stored.verifiedBlocks;
    const parts: Blob[] = [];
    let low = 0;
    let high = blocks.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (blocks[middle].end <= start) low = middle + 1;
      else high = middle;
    }
    for (let index = low; index < blocks.length; index++) {
      signal.throwIfAborted();
      const { end, blob } = blocks[index];
      const origin = end - blob.size;
      if (origin >= endExclusive) break;
      parts.push(
        blob.slice(Math.max(0, start - origin), Math.min(blob.size, endExclusive - origin)),
      );
    }
    const bytes = new Uint8Array(await readBlobRange(new Blob(parts), signal));
    return (await this.verify(original, signal)) ?? bytes;
  }

  /** Caller supplies the last synchronous check of catalog references and run holds. */
  collect(original: StoredOriginal, mayDelete: () => boolean) {
    const project = this.projects.get(original.projectId);
    const stored = project?.get(original.sha256);
    if (
      !stored ||
      !project ||
      stored.original.key !== original.key ||
      this.pending.has(this.key(original.projectId, original.sha256)) ||
      !mayDelete()
    )
      return false;
    project.delete(original.sha256);
    this.payloads.delete(stored.original);
    this.usage.get(original.projectId)!.used -= stored.charged;
    return true;
  }
}
