import { mkdtemp, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import {
  abortableGate,
  actor,
  conformanceAuthority,
  deferred,
  fixture,
  metadata,
  observeStore,
  originalBytes,
  partialDelivery,
  requestFor,
  reservation,
  retainManifests,
  runAssetPortConformance,
  signal,
  smallRequest,
} from './conformance.test.fixture';
import { FileOriginals } from './file-originals.fixture';
import { independentFilePort } from './file-port.fixture';
import { AssetCatalog, ReferenceRuns } from './reference';

async function fileHost(policy: ReturnType<typeof conformanceAuthority>, maxReadBytes: number) {
  const directory = await mkdtemp(join(tmpdir(), 'oep-asset-port-'));
  const originals = new FileOriginals(directory);
  const { adapter, observations } = observeStore(originals);
  const catalog = new AssetCatalog(adapter);
  const runs = new ReferenceRuns(catalog, policy.authority, policy.now);
  return {
    originals,
    catalog,
    runs,
    observations,
    loans: independentFilePort(runs, adapter, {
      now: policy.now,
      leaseMs: 60_000,
      maxReadBytes,
      maxBufferedBytes: maxReadBytes === 3 ? 6 : 4096,
    }),
    install: async (asset: typeof smallRequest.asset) => {
      const path = await originals.ingest(
        asset.projectId,
        metadata(asset),
        asset.byteLength === originalBytes.length ? originalBytes : undefined,
      );
      return { overwrite: (bytes: Uint8Array) => writeFile(path, bytes) };
    },
    dispose: () => rm(directory, { recursive: true, force: true }),
  };
}

runAssetPortConformance('independent file Host', fileHost);

it.each([
  { mode: 'open', change: 'replacement', code: 'original-mismatch' },
  { mode: 'read', change: 'replacement', code: 'original-mismatch' },
  { mode: 'open', change: 'overwrite', code: 'hash-mismatch' },
  { mode: 'read', change: 'overwrite', code: 'hash-mismatch' },
] as const)(
  'rejects $mode after a real file $change during delivery',
  async ({ mode, change, code }) => {
    const policy = conformanceAuthority();
    const host = await fileHost(policy, 3);
    const request = smallRequest;
    const { asset } = request;
    const range = { start: 1, endExclusive: 4 };
    const transfer = partialDelivery(mode, signal());
    try {
      const path = await host.originals.ingest(asset.projectId, metadata(asset), originalBytes);
      await retainManifests(host.catalog, asset);
      expect(await host.runs.reserve(reservation(request), policy.expiresAt)).toMatchObject({
        status: 'reserved',
      });
      const original = host.originals.find(asset.projectId, asset.sha256);
      const port = host.loans.forActor(actor, transfer.deliver);
      const grant = mode === 'read' ? await port.openLease(request, signal()) : undefined;
      if (grant?.status === 'rejected') throw new Error(grant.code);
      const waiting = grant
        ? port.readRange(requestFor(grant.lease, range), signal())
        : port.openLease(request, signal());
      try {
        await Promise.race([
          transfer.entered,
          waiting.then(() => {
            throw new Error('Response settled before delivery');
          }),
        ]);
        const lease = grant?.lease ?? transfer.lease;
        expect(lease).toBeDefined();
        expect(host.originals.active).toBe(1);
        expect(host.loans.bufferedBytes).toBe(mode === 'read' ? 3 : 0);
        expect(transfer.partialBytes).toBe(mode === 'read' ? 1 : 0);
        if (change === 'replacement') {
          await writeFile(path + '.replacement', originalBytes);
          await rename(path + '.replacement', path);
        } else {
          const { atime, mtime } = await stat(path);
          await writeFile(path, 'ABCDEF');
          await utimes(path, atime, mtime);
        }
        expect(host.originals.find(asset.projectId, asset.sha256)).toBe(original);
        transfer.complete();
        expect(await waiting).toEqual({ status: 'rejected', code });
        expect(host.originals.active).toBe(0);
        expect(host.loans.bufferedBytes).toBe(0);
        expect(transfer.partialBytes).toBe(0);
        expect(host.originals.find(asset.projectId, asset.sha256)).toBeUndefined();
        expect(host.runs.find(actor, request.runId)).toBeUndefined();
        expect(await port.readRange(requestFor(lease!, range), signal())).toEqual({
          status: 'rejected',
          code: 'access-denied',
        });
      } finally {
        transfer.complete();
        await waiting;
      }
    } finally {
      await host.dispose();
    }
  },
);

it('closes an open original file when authorization expires during a read', async () => {
  const policy = conformanceAuthority();
  const host = await fileHost(policy, 3);
  const hold = deferred();
  const entered = deferred();
  const request = smallRequest;
  try {
    await host.install(request.asset);
    await retainManifests(host.catalog, request.asset);
    expect(await host.runs.reserve(reservation(request), policy.expiresAt)).toMatchObject({
      status: 'reserved',
    });
    const port = host.loans.forActor(actor);
    const grant = await port.openLease(request, signal());
    if (grant.status !== 'granted') throw new Error(grant.code);
    const duration = 2000;
    const deadline = policy.now() + duration;
    policy.expireAuthorizationAt(deadline);
    let operation: AbortSignal | undefined;
    host.originals.afterRead = (signal) => {
      operation = signal;
      entered.release();
      return abortableGate(hold.done, signal);
    };
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const waiting = port.readRange(
      requestFor(grant.lease, { start: 1, endExclusive: 4 }),
      signal(),
    );
    try {
      await entered.done;
      expect(host.originals.active).toBe(1);
      expect(host.originals.bytesRead).toBe(3);
      policy.advanceTo(deadline);
      await vi.advanceTimersByTimeAsync(duration);
      expect(operation?.aborted).toBe(true);
      expect(await waiting).toEqual(fixture('拒否・取得途中の権限失効').expected.value);
      expect(host.originals.active).toBe(0);
      expect(host.loans.bufferedBytes).toBe(0);
      expect(host.runs.find(actor, request.runId)).toBeUndefined();
    } finally {
      hold.release();
      await waiting;
      vi.useRealTimers();
    }
  } finally {
    await host.dispose();
  }
});

it.each([
  '拒否・ハッシュが違う',
  '拒否・原本のすり替わり',
  '拒否・開いた後の差し替え',
  '拒否・mtime を戻した上書き',
])('quarantines a real file when %s', async (caseId) => {
  const policy = conformanceAuthority();
  const host = await fileHost(policy, 3);
  const request = smallRequest;
  const { asset } = request;
  try {
    const path = await host.originals.ingest(asset.projectId, metadata(asset), originalBytes);
    await retainManifests(host.catalog, asset);
    const run = reservation(request);
    const reserved = await host.runs.reserve(run, policy.expiresAt);
    if (reserved.status !== 'reserved') throw new Error(reserved.code);
    const original = await stat(path, { bigint: true });
    async function overwrite(keepTime: boolean) {
      const changed = new TextEncoder().encode('ABCDEF');
      if (keepTime) {
        await writeFile(path, changed);
        await utimes(path, original.atime, original.mtime);
        const after = await stat(path, { bigint: true });
        expect(after.ino).toBe(original.ino);
        expect(after.size).toBe(original.size);
        // utimes has coarser precision than filesystem timestamps.
        expect(after.mtimeMs).toBe(original.mtimeMs);
        expect(after.ctimeNs).not.toBe(original.ctimeNs);
      } else {
        await writeFile(path + '.replacement', changed);
        await rename(path + '.replacement', path);
      }
    }
    const port = host.loans.forActor(actor);
    if (caseId === '拒否・ハッシュが違う') {
      const grant = await port.openLease(request, signal());
      if (grant.status !== 'granted') throw new Error(grant.code);
      policy.advanceTo(grant.lease.expiresAt);
      expect(
        await port.readRange(requestFor(grant.lease, { start: 1, endExclusive: 4 }), signal()),
      ).toEqual(fixture('拒否・期限の境界').expected.value);
      await writeFile(path, 'ABCDEF');
      expect(await port.openLease(request, signal())).toEqual(fixture(caseId).expected.value);
    } else {
      const grant = await port.openLease(request, signal());
      if (grant.status !== 'granted') throw new Error(grant.code);
      if (caseId === '拒否・原本のすり替わり') await overwrite(false);
      else host.originals.afterRead = () => overwrite(caseId === '拒否・mtime を戻した上書き');
      expect(
        await port.readRange(requestFor(grant.lease, { start: 1, endExclusive: 4 }), signal()),
      ).toEqual(fixture(caseId).expected.value);
      expect(host.originals.bytesRead).toBe(caseId === '拒否・原本のすり替わり' ? 0 : 3);
    }
    expect(host.originals.active).toBe(0);
    expect(host.originals.find(asset.projectId, asset.sha256)).toBeUndefined();
    expect(await port.openLease(request, signal())).toEqual({
      status: 'rejected',
      code: 'access-denied',
    });
  } finally {
    await host.dispose();
  }
});
