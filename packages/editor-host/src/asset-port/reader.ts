import { canonicalEqual } from '@editor-platform/artifact-core';
import type { AssetLease, AssetPort, ByteRange, LeaseRequest, PortRejection } from './index';
import { containsRange, identifier, positiveInteger, rejected } from './values';

interface ReaderOptions {
  maxBufferedBytes: number;
  now?: () => number;
  /** Drop any run-local intermediate data when the reader stops. */
  discard: () => void;
}

/** OEP-side validation and budget. Consume bytes within the callback and release them on return. */
export function createAssetRangeReader(port: AssetPort, options: ReaderOptions) {
  const { maxBufferedBytes, now = Date.now, discard } = options;
  if (!positiveInteger(maxBufferedBytes)) throw new RangeError('Invalid reader buffer limit');
  const stopped = new AbortController();
  let held = 0;
  let discarded = false;

  function discardWhenIdle() {
    if (stopped.signal.aborted && held === 0 && !discarded) {
      discarded = true;
      discard();
    }
  }

  function close() {
    if (stopped.signal.aborted) return;
    stopped.abort();
    discardWhenIdle();
  }

  function fail(result: PortRejection) {
    if (result.code !== 'lease-expired') close();
    return result;
  }

  async function open(request: LeaseRequest, signal: AbortSignal) {
    const expected = structuredClone(request);
    const operation = AbortSignal.any([signal, stopped.signal]);
    if (operation.aborted) return fail(rejected('cancelled'));
    try {
      const result = await port.openLease(structuredClone(expected), operation);
      if (operation.aborted) return fail(rejected('cancelled'));
      if (result.status === 'rejected') return fail(result);
      const lease = result.lease;
      if (
        result.status !== 'granted' ||
        !identifier(lease.leaseId) ||
        !identifier(lease.originalId) ||
        lease.runId !== expected.runId ||
        !canonicalEqual(lease.asset, expected.asset) ||
        !canonicalEqual(lease.range, expected.range) ||
        !containsRange({ start: 0, endExclusive: expected.asset.byteLength }, lease.range) ||
        !positiveInteger(lease.expiresAt) ||
        !positiveInteger(lease.maxReadBytes)
      )
        return fail(rejected('unverifiable'));
      if (now() >= lease.expiresAt) return rejected('lease-expired');
      return { status: 'granted', lease: structuredClone(lease) } as const;
    } catch {
      return fail(rejected(operation.aborted ? 'cancelled' : 'unverifiable'));
    }
  }

  async function consume(
    lease: AssetLease,
    range: ByteRange,
    signal: AbortSignal,
    use: (bytes: Uint8Array, signal: AbortSignal) => void | Promise<void>,
  ): Promise<{ status: 'consumed' | 'busy' } | PortRejection> {
    const operation = AbortSignal.any([signal, stopped.signal]);
    if (operation.aborted) return fail(rejected('cancelled'));
    const expected = structuredClone(range);
    const { runId, leaseId, originalId, expiresAt, maxReadBytes } = lease;
    const size = expected.endExclusive - expected.start;
    if (!containsRange(lease.range, expected) || size > maxReadBytes)
      return fail(rejected('range-out-of-bounds'));
    // Consult the Host on each read, including locally expired leases, so it can recheck authority.
    if (size > maxBufferedBytes - held) return { status: 'busy' };
    held += size;
    try {
      const result = await port.readRange(
        { runId, leaseId, originalId, range: structuredClone(expected) },
        operation,
      );
      if (operation.aborted) return fail(rejected('cancelled'));
      if (result.status === 'rejected') return fail(result);
      if (
        result.status !== 'read' ||
        !canonicalEqual(result.range, expected) ||
        !(result.bytes instanceof Uint8Array) ||
        result.bytes.byteLength !== size
      )
        return fail(rejected('unverifiable'));
      if (now() >= expiresAt) return rejected('lease-expired');
      await use(result.bytes, operation);
      return operation.aborted ? fail(rejected('cancelled')) : { status: 'consumed' };
    } catch {
      return fail(rejected(operation.aborted ? 'cancelled' : 'unverifiable'));
    } finally {
      held -= size;
      discardWhenIdle();
    }
  }

  return {
    open,
    consume,
    close,
    get bufferedBytes() {
      return held;
    },
  };
}
