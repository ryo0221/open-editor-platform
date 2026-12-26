import { randomUUID } from 'node:crypto';
import { canonicalEqual } from '@editor-platform/artifact-core';
import type {
  AssetLease,
  AssetPort,
  AssetPortError,
  ByteRange,
  LeaseRequest,
  RangeReadRequest,
} from './index';
import type { FileOriginals, RevalidateFile } from './file-originals.fixture';
import { assetOperation, intersectAccess } from './operation';
import type {
  AssetResponseDelivery,
  HostAccess,
  ReferenceRuns,
  RunState,
  StoredOriginal,
} from './reference';
import { positiveInteger } from './values';

export function independentFilePort(
  runs: ReferenceRuns,
  storage: Pick<FileOriginals, 'verify' | 'read'>,
  limits: { now: () => number; leaseMs: number; maxReadBytes: number; maxBufferedBytes: number },
) {
  const { now, leaseMs, maxReadBytes, maxBufferedBytes } = limits;
  const leases = new Map<string, { lease: AssetLease; original: StoredOriginal }>();
  let pending = 0;
  runs.onFinish(({ reservation }) => {
    for (const [id, { lease }] of leases) if (lease.runId === reservation.runId) leases.delete(id);
  });

  function reject(code: AssetPortError, run?: RunState) {
    if (run && !['access-denied', 'lease-expired', 'range-out-of-bounds'].includes(code))
      runs.fail(run, code);
    return { status: 'rejected', code } as const;
  }

  function context(run: RunState, request: LeaseRequest, existing?: AssetLease) {
    const policy = runs.access(run, 'read', request.asset, request.range);
    if (typeof policy === 'string') return policy;
    if (!positiveInteger(now()) || !positiveInteger(policy.expiresAt)) return 'unverifiable';
    if (policy.signal?.aborted || now() >= Math.min(policy.expiresAt, run.expiresAt))
      return 'authorization-revoked';
    if (!runs.isCurrent(run)) {
      runs.fail(run, 'version-changed');
      return 'invalid-reference';
    }
    if (existing && now() >= existing.expiresAt) return 'lease-expired';
    const { start, endExclusive } = request.range;
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(endExclusive) ||
      start < (existing?.range.start ?? 0) ||
      start >= endExclusive ||
      endExclusive > (existing?.range.endExclusive ?? request.asset.byteLength) ||
      (existing && endExclusive - start > existing.maxReadBytes)
    )
      return 'range-out-of-bounds';
    return policy;
  }

  function lookup(run: RunState, asset: LeaseRequest['asset']) {
    const original = runs.catalog.resolve(asset);
    if (typeof original === 'string') return original;
    const pinned = run.originals.find((entry) => canonicalEqual(asset, entry.asset));
    if (!pinned) return 'invalid-reference';
    return pinned.original.key === original.key ? original : 'original-mismatch';
  }

  function checkOriginal(run: RunState, asset: LeaseRequest['asset'], original: StoredOriginal) {
    const current = lookup(run, asset);
    if (typeof current === 'string') return current;
    if (current.key !== original.key) return 'original-mismatch';
  }

  function confirm(
    run: RunState,
    request: LeaseRequest,
    before: HostAccess,
    caller: AbortSignal,
    lease?: AssetLease,
  ) {
    if (caller.aborted) return 'cancelled';
    if (before.signal?.aborted || now() >= before.expiresAt) return 'authorization-revoked';
    const access = context(run, request, lease);
    return access === 'access-denied' ? 'authorization-revoked' : access;
  }

  async function withDeadline<T>(
    run: RunState,
    access: HostAccess,
    caller: AbortSignal,
    expiresAt: number,
    work: (signal: AbortSignal) => Promise<T>,
  ) {
    const signals = [caller, run.ended.signal];
    if (access.signal) signals.push(access.signal);
    const operation = assetOperation(
      Math.min(expiresAt, run.expiresAt, access.expiresAt),
      now,
      signals,
    );
    try {
      operation.signal.throwIfAborted();
      const result = await work(operation.signal);
      operation.signal.throwIfAborted();
      return result;
    } catch {
      return undefined;
    } finally {
      operation.dispose();
    }
  }

  function forActor(actorId: string, deliver?: AssetResponseDelivery): AssetPort {
    async function stageResponse(
      stage: AssetResponseDelivery,
      run: RunState,
      access: HostAccess,
      operation: AbortSignal,
      deadline: number,
      response: Parameters<AssetResponseDelivery>[0],
      revalidate: RevalidateFile,
    ): Promise<AssetPortError | undefined> {
      const outcome = await withDeadline(run, access, operation, deadline, async (signal) => {
        await stage(response, signal);
        return { failure: await revalidate(signal) };
      });
      return outcome ? outcome.failure : 'unverifiable';
    }

    return {
      async openLease(input, signal) {
        const request = structuredClone(input);
        const run = runs.find(actorId, request.runId);
        if (!run || run.publishing || run.reservation.projectId !== request.asset.projectId)
          return reject('access-denied');
        const before = context(run, request);
        if (typeof before === 'string') return reject(before, run);
        const original = lookup(run, request.asset);
        if (typeof original === 'string') return reject(original, run);
        let deadline = Math.min(now() + leaseMs, run.expiresAt, before.expiresAt);
        let access = before;
        let lease: AssetLease | undefined;
        const makeLease = (expiresAt: number): AssetLease => ({
          ...request,
          leaseId: randomUUID(),
          originalId: randomUUID(),
          expiresAt,
          maxReadBytes,
        });
        run.pendingIO++;
        try {
          const result = await withDeadline(run, before, signal, deadline, async (operation) => {
            const error = await storage.verify(
              original,
              operation,
              deliver &&
                (async (_, revalidate) => {
                  const after = confirm(run, request, before, signal);
                  if (typeof after === 'string') return after;
                  access = intersectAccess(before, after);
                  deadline = Math.min(deadline, access.expiresAt);
                  const mismatch = checkOriginal(run, request.asset, original);
                  if (mismatch) return mismatch;
                  if (now() >= deadline) return 'lease-expired';
                  lease = makeLease(deadline);
                  return stageResponse(
                    deliver,
                    run,
                    access,
                    operation,
                    deadline,
                    {
                      status: 'granted',
                      lease: structuredClone(lease),
                    },
                    revalidate,
                  );
                }),
            );
            return error ?? 'verified';
          });
          const after = confirm(run, request, access, signal);
          if (typeof after === 'string') return reject(after, run);
          if (now() >= deadline) return reject('lease-expired', run);
          if (result !== 'verified') return reject(result ?? 'unverifiable', run);
          const mismatch = checkOriginal(run, request.asset, original);
          if (mismatch) return reject(mismatch, run);
          if (lease && lease.expiresAt > after.expiresAt)
            return reject('authorization-revoked', run);
          lease ??= makeLease(Math.min(deadline, after.expiresAt));
          leases.set(lease.leaseId, { lease, original });
          return { status: 'granted', lease: structuredClone(lease) };
        } finally {
          run.pendingIO--;
        }
      },
      async readRange(input, signal) {
        const { runId, leaseId, originalId, range }: RangeReadRequest = structuredClone(input);
        const loan = leases.get(leaseId);
        const run = runs.find(actorId, runId);
        if (!loan || !run || run.publishing || loan.lease.runId !== runId)
          return reject('access-denied');
        const request = { ...loan.lease, range };
        const before = context(run, request, loan.lease);
        if (typeof before === 'string') return reject(before, run);
        if (originalId !== loan.lease.originalId) return reject('original-mismatch', run);
        const original = lookup(run, loan.lease.asset);
        if (typeof original === 'string') return reject(original, run);
        if (loan.original.key !== original.key) return reject('original-mismatch', run);
        if (signal.aborted) return reject('cancelled', run);
        const length = range.endExclusive - range.start;
        if (length + pending > maxBufferedBytes) return reject('unverifiable');
        pending += length;
        run.pendingIO++;
        let access = before;
        try {
          const result = await withDeadline(
            run,
            before,
            signal,
            loan.lease.expiresAt,
            (operation) =>
              storage.read(
                original,
                range,
                operation,
                deliver &&
                  (async (bytes, revalidate) => {
                    const after = confirm(run, request, before, signal, loan.lease);
                    if (typeof after === 'string') return after;
                    access = intersectAccess(before, after);
                    const mismatch = checkOriginal(run, request.asset, original);
                    if (mismatch) return mismatch;
                    if (bytes.byteLength !== length) return 'unverifiable';
                    return stageResponse(
                      deliver,
                      run,
                      access,
                      operation,
                      loan.lease.expiresAt,
                      {
                        status: 'read',
                        range,
                        bytes,
                      },
                      revalidate,
                    );
                  }),
              ),
          );
          const after = confirm(run, request, access, signal, loan.lease);
          if (typeof after === 'string') return reject(after, run);
          if (!result) return reject('unverifiable', run);
          if (typeof result === 'string') return reject(result, run);
          const mismatch = checkOriginal(run, request.asset, original);
          if (mismatch) return reject(mismatch, run);
          if (result.byteLength !== length) return reject('unverifiable', run);
          return {
            status: 'read',
            range: range satisfies ByteRange,
            bytes: result,
          };
        } finally {
          pending -= length;
          run.pendingIO--;
        }
      },
    };
  }
  return {
    forActor,
    get bufferedBytes() {
      return pending;
    },
  };
}
