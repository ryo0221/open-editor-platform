import { canonicalEqual, newId } from '@editor-platform/artifact-core';
import type {
  AssetLease,
  AssetPort,
  AssetPortError,
  AssetRef,
  ByteRange,
  LeaseRequest,
  LeaseResult,
  RangeReadRequest,
  RangeReadResult,
} from './index';
import type { StoredOriginal } from './catalog';
import { assetOperation, intersectAccess } from './operation';
import type { HostAccess, ReferenceRuns, RunState } from './runs';
import { containsRange, positiveInteger, rejected, validAsset } from './values';

interface LeaseLimits {
  leaseMs: number;
  maxReadBytes: number;
  maxBufferedBytes: number;
  now: () => number;
}

interface Loan {
  run: RunState;
  lease: AssetLease;
  original: StoredOriginal;
}

/**
 * Trusted Host transport stages a read-only response until complete, observes abort, and drops
 * partial data before rejecting. The caller may use the response once the port resolves.
 */
export type AssetResponseDelivery = (
  response: Exclude<LeaseResult | RangeReadResult, { status: 'rejected' }>,
  signal: AbortSignal,
) => Promise<void>;

/** Host-side loan handling. No filesystem, persistence or caller authentication lives here. */
export function createLeaseHost(runs: ReferenceRuns, limits: LeaseLimits) {
  const { now, leaseMs, maxReadBytes, maxBufferedBytes } = limits;
  if (
    ![leaseMs, maxReadBytes, maxBufferedBytes].every(positiveInteger) ||
    maxReadBytes > maxBufferedBytes
  )
    throw new RangeError('Invalid Host lease limits');

  const loans = new Map<string, Loan>();
  let bufferedBytes = 0;
  runs.onFinish((run) => {
    for (const [id, loan] of loans) if (loan.run === run) loans.delete(id);
  });

  function fail(run: RunState, code: AssetPortError) {
    if (code !== 'access-denied' && code !== 'lease-expired' && code !== 'range-out-of-bounds')
      runs.fail(run, code);
    return rejected(code);
  }

  function checkAccess(
    run: RunState,
    asset: AssetRef,
    range: ByteRange,
    loan?: Loan,
  ): HostAccess | AssetPortError {
    try {
      const access = runs.access(run, 'read', asset, range);
      if (typeof access === 'string') return access;
      if (!positiveInteger(now()) || !positiveInteger(access.expiresAt)) return 'unverifiable';
      if (access.signal?.aborted || now() >= Math.min(access.expiresAt, run.expiresAt))
        return 'authorization-revoked';
      if (!runs.isCurrent(run)) {
        runs.fail(run, 'version-changed');
        return 'invalid-reference';
      }
      if (loan && now() >= loan.lease.expiresAt) return 'lease-expired';
      if (!validAsset(asset)) return 'invalid-reference';
      if (
        !containsRange(loan?.lease.range ?? { start: 0, endExclusive: asset.byteLength }, range) ||
        (loan && range.endExclusive - range.start > loan.lease.maxReadBytes)
      )
        return 'range-out-of-bounds';
      return access;
    } catch {
      return 'unverifiable';
    }
  }

  function checkOriginal(run: RunState, asset: AssetRef): StoredOriginal | AssetPortError {
    try {
      const original = runs.catalog.resolve(asset);
      if (typeof original === 'string') return original;
      const reserved = run.originals.find((entry) => canonicalEqual(entry.asset, asset));
      if (!reserved) return 'invalid-reference';
      return original.key === reserved.original.key ? original : 'original-mismatch';
    } catch {
      return 'unverifiable';
    }
  }

  async function perform<T>(
    run: RunState,
    access: HostAccess,
    signal: AbortSignal,
    deadline: number,
    work: (signal: AbortSignal) => Promise<T>,
  ) {
    const operation = assetOperation(deadline, now, [
      signal,
      run.ended.signal,
      ...(access.signal ? [access.signal] : []),
    ]);
    try {
      operation.signal.throwIfAborted();
      return { value: await work(operation.signal), aborted: operation.signal.aborted };
    } catch {
      return { aborted: operation.signal.aborted };
    } finally {
      operation.dispose();
    }
  }

  function recheck(
    run: RunState,
    asset: AssetRef,
    range: ByteRange,
    before: HostAccess,
    signal: AbortSignal,
    loan?: Loan,
  ): HostAccess | AssetPortError {
    if (signal.aborted) return 'cancelled';
    if (before.signal?.aborted || now() >= before.expiresAt) return 'authorization-revoked';
    const access = checkAccess(run, asset, range, loan);
    return access === 'access-denied' ? 'authorization-revoked' : access;
  }

  function forActor(actorId: string, deliver?: AssetResponseDelivery): AssetPort {
    return {
      async openLease(input, signal) {
        const { runId, asset, range }: LeaseRequest = structuredClone(input);
        const run = runs.find(actorId, runId);
        if (!run || run.publishing || run.reservation.projectId !== asset?.projectId)
          return rejected('access-denied');
        const initial = checkAccess(run, asset, range);
        if (typeof initial === 'string') return fail(run, initial);
        if (signal.aborted) return fail(run, 'cancelled');
        const original = checkOriginal(run, asset);
        if (typeof original === 'string') return fail(run, original);
        run.pendingIO++;
        try {
          const expiresAt = Math.min(initial.expiresAt, run.expiresAt, now() + leaseMs);
          const attempt = await perform(run, initial, signal, expiresAt, (operation) =>
            runs.catalog.originals.verify(original, operation).then((code) => code ?? 'verified'),
          );
          const final = recheck(run, asset, range, initial, signal);
          if (typeof final === 'string') return fail(run, final);
          const usableUntil = Math.min(expiresAt, final.expiresAt);
          if (now() >= usableUntil) return rejected('lease-expired');
          if (attempt.aborted || !attempt.value) return fail(run, 'unverifiable');
          if (attempt.value !== 'verified') return fail(run, attempt.value);
          const current = checkOriginal(run, asset);
          if (typeof current === 'string') return fail(run, current);
          if (current.key !== original.key) return fail(run, 'original-mismatch');

          const lease: AssetLease = {
            runId,
            asset,
            range,
            expiresAt: usableUntil,
            maxReadBytes,
            leaseId: newId(),
            originalId: newId(),
          };
          const response = { status: 'granted', lease: structuredClone(lease) } as const;
          if (deliver) {
            const deliveryAccess = intersectAccess(initial, final);
            const sent = await perform(
              run,
              deliveryAccess,
              signal,
              usableUntil,
              async (operation) => {
                await deliver(response, operation);
                return (await runs.catalog.originals.verify(original, operation)) ?? true;
              },
            );
            const after = recheck(run, asset, range, deliveryAccess, signal);
            if (typeof after === 'string') return fail(run, after);
            if (now() >= Math.min(usableUntil, after.expiresAt)) return rejected('lease-expired');
            if (sent.aborted || !sent.value) return fail(run, 'unverifiable');
            if (lease.expiresAt > after.expiresAt) return fail(run, 'authorization-revoked');
            if (sent.value !== true) return fail(run, sent.value);
            const deliveredOriginal = checkOriginal(run, asset);
            if (typeof deliveredOriginal === 'string') return fail(run, deliveredOriginal);
            if (deliveredOriginal.key !== current.key) return fail(run, 'original-mismatch');
          }
          loans.set(lease.leaseId, { lease, run, original: current });
          return response;
        } finally {
          run.pendingIO--;
        }
      },

      async readRange(input, signal) {
        const { runId, leaseId, originalId, range }: RangeReadRequest = structuredClone(input);
        const run = runs.find(actorId, runId);
        const loan = loans.get(leaseId);
        if (!run || run.publishing || !loan || loan.run !== run) return rejected('access-denied');
        const asset = loan.lease.asset;
        const initial = checkAccess(run, asset, range, loan);
        if (typeof initial === 'string') return fail(run, initial);
        if (originalId !== loan.lease.originalId) return fail(run, 'original-mismatch');
        const original = checkOriginal(run, asset);
        if (typeof original === 'string') return fail(run, original);
        if (original.key !== loan.original.key) return fail(run, 'original-mismatch');
        if (signal.aborted) return fail(run, 'cancelled');
        const size = range.endExclusive - range.start;
        if (size > maxBufferedBytes - bufferedBytes) return rejected('unverifiable');
        bufferedBytes += size;
        run.pendingIO++;
        try {
          const attempt = await perform(
            run,
            initial,
            signal,
            Math.min(loan.lease.expiresAt, initial.expiresAt, run.expiresAt),
            (operation) => runs.catalog.originals.read(original, range, operation),
          );
          const final = recheck(run, asset, range, initial, signal, loan);
          if (typeof final === 'string') return fail(run, final);
          if (attempt.aborted || !attempt.value) return fail(run, 'unverifiable');
          if (typeof attempt.value === 'string') return fail(run, attempt.value);
          const current = checkOriginal(run, asset);
          if (typeof current === 'string') return fail(run, current);
          if (current.key !== original.key) return fail(run, 'original-mismatch');
          if (attempt.value.byteLength !== size) return fail(run, 'unverifiable');
          const response = { status: 'read', range, bytes: attempt.value } as const;
          if (deliver) {
            const deliveryAccess = intersectAccess(initial, final);
            const deadline = Math.min(
              loan.lease.expiresAt,
              deliveryAccess.expiresAt,
              run.expiresAt,
            );
            const sent = await perform(run, deliveryAccess, signal, deadline, async (operation) => {
              await deliver(response, operation);
              return (await runs.catalog.originals.verify(original, operation)) ?? true;
            });
            const after = recheck(run, asset, range, deliveryAccess, signal, loan);
            if (typeof after === 'string') return fail(run, after);
            if (sent.aborted || !sent.value) return fail(run, 'unverifiable');
            if (sent.value !== true) return fail(run, sent.value);
            const deliveredOriginal = checkOriginal(run, asset);
            if (typeof deliveredOriginal === 'string') return fail(run, deliveredOriginal);
            if (deliveredOriginal.key !== current.key) return fail(run, 'original-mismatch');
          }
          return response;
        } finally {
          bufferedBytes -= size;
          run.pendingIO--;
        }
      },
    };
  }

  return {
    forActor,
    get bufferedBytes() {
      return bufferedBytes;
    },
  };
}
