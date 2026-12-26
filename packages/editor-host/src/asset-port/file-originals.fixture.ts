import { createHash, randomUUID } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { open, lstat, type FileHandle, writeFile, truncate, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import type { AssetPortError, ByteRange, OriginalMetadata } from './index';
import type { OriginalStore, StoredOriginal } from './reference';

interface FileOriginal {
  readonly metadata: StoredOriginal;
  readonly path: string;
  readonly stamp: BigIntStats;
  quarantined: boolean;
}

export type RevalidateFile = (signal: AbortSignal) => Promise<AssetPortError | undefined>;
type Stage<T> = (result: T, revalidate: RevalidateFile) => Promise<AssetPortError | undefined>;

async function hashFile(file: FileHandle, signal: AbortSignal) {
  const hash = createHash('sha256');
  const buffer = Buffer.alloc(1024 * 1024);
  let offset = 0;
  for (;;) {
    signal.throwIfAborted();
    const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
    if (!bytesRead) return hash.digest('hex');
    hash.update(buffer.subarray(0, bytesRead));
    offset += bytesRead;
  }
}

const sameFile = (a: BigIntStats, b: BigIntStats) => a.dev === b.dev && a.ino === b.ino;
const sameStamp = (a: BigIntStats, b: BigIntStats) =>
  sameFile(a, b) && a.size === b.size && a.ctimeNs === b.ctimeNs && a.mtimeNs === b.mtimeNs;

/** Independent disk-backed test Host storage. Each read uses exactly one open file. */
export class FileOriginals implements OriginalStore {
  private readonly records = new Map<string, FileOriginal>();
  afterRead?: (signal: AbortSignal) => Promise<void>;
  bytesRead = 0;
  active = 0;

  constructor(private readonly directory: string) {}

  private key(projectId: string, hash: string) {
    return JSON.stringify([projectId, hash]);
  }

  async ingest(projectId: string, metadata: OriginalMetadata, bytes?: Uint8Array) {
    const key = this.key(projectId, metadata.sha256);
    if (this.records.has(key)) throw new Error('Original already installed');
    const path = join(this.directory, randomUUID());
    await writeFile(path, bytes ?? new Uint8Array(), { flag: 'wx', mode: 0o600 });
    if (!bytes) await truncate(path, metadata.byteLength);
    await utimes(path, 1_796_443_200, 1_796_443_200);
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stamp = await file.stat({ bigint: true });
      if (
        Number(stamp.size) !== metadata.byteLength ||
        (await hashFile(file, new AbortController().signal)) !== metadata.sha256
      )
        throw new Error('Fixture identity mismatch');
      this.records.set(key, {
        metadata: Object.freeze({ ...metadata, key: randomUUID(), projectId }),
        path,
        stamp,
        quarantined: false,
      });
      return path;
    } finally {
      await file.close();
    }
  }

  find(projectId: string, hash: string) {
    const record = this.records.get(this.key(projectId, hash));
    return record?.quarantined ? undefined : record?.metadata;
  }

  private async compare(record: FileOriginal, file: FileHandle, signal: AbortSignal) {
    signal.throwIfAborted();
    const actual = await file.stat({ bigint: true });
    const path = await lstat(record.path, { bigint: true });
    if (
      record.quarantined ||
      !path.isFile() ||
      !actual.isFile() ||
      !sameFile(path, record.stamp) ||
      !sameFile(actual, record.stamp)
    )
      return 'original-mismatch';
    if (actual.size !== record.stamp.size) return 'metadata-mismatch';
    if (!sameStamp(path, record.stamp) || !sameStamp(actual, record.stamp)) {
      const hash = await hashFile(file, signal);
      return hash !== record.metadata.sha256 ? 'hash-mismatch' : 'original-mismatch';
    }
  }

  private async checked<T>(
    original: StoredOriginal,
    signal: AbortSignal,
    work: (file: FileHandle) => Promise<T>,
    stage?: Stage<T>,
  ): Promise<T | AssetPortError> {
    const record = this.records.get(this.key(original.projectId, original.sha256));
    if (record?.metadata.key !== original.key || record.quarantined) return 'original-mismatch';
    let file: FileHandle | undefined;
    try {
      signal.throwIfAborted();
      const opened = await open(record.path, constants.O_RDONLY | constants.O_NOFOLLOW);
      file = opened;
      this.active++;
      const revalidate: RevalidateFile = async (operation) => {
        try {
          const failure = await this.compare(record, opened, operation);
          operation.throwIfAborted();
          if (failure) record.quarantined = true;
          return failure;
        } catch {
          if (operation.aborted) return 'cancelled';
          record.quarantined = true;
          return 'unverifiable';
        }
      };
      const before = await revalidate(signal);
      if (before) return before;
      const result = await work(opened);
      const after = await revalidate(signal);
      if (after) return after;
      // Staged responses recheck the same descriptor before it closes.
      return (await stage?.(result, revalidate)) ?? result;
    } catch {
      if (signal.aborted) return 'cancelled';
      record.quarantined = true;
      return 'unverifiable';
    } finally {
      if (file) {
        await file.close();
        this.active--;
      }
    }
  }

  verify(original: StoredOriginal, signal: AbortSignal, stage?: Stage<undefined>) {
    return this.checked(original, signal, async () => undefined, stage);
  }

  read(original: StoredOriginal, range: ByteRange, signal: AbortSignal, stage?: Stage<Uint8Array>) {
    return this.checked<Uint8Array | AssetPortError>(
      original,
      signal,
      async (file) => {
        const bytes = new Uint8Array(range.endExclusive - range.start);
        const { bytesRead } = await file.read(bytes, 0, bytes.length, range.start);
        this.bytesRead += bytesRead;
        await this.afterRead?.(signal);
        return bytesRead === bytes.length ? bytes : 'unverifiable';
      },
      stage &&
        (async (result, revalidate) =>
          typeof result === 'string' ? result : stage(result, revalidate)),
    );
  }
}
