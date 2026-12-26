import { expect, describe, it, vi } from 'vitest';
import contract from '../../../../../docs/asset-port-contract.json';
import type {
  AssetLease,
  AssetPort,
  AssetRef,
  ByteRange,
  LeaseRequest,
  OriginalMetadata,
} from './index';
import { createAssetRangeReader } from './index';
import { containsSourceMediaRange, type SourceMediaRange } from './film';
import type { FileOriginals } from './file-originals.fixture';
import type {
  AssetCatalog,
  AssetManifest,
  AssetResponseDelivery,
  OriginalStore,
  ReferenceRuns,
  RunAuthority,
  RunReservation,
} from './reference';

const report = contract.sections.find((section) => section.implementationTests)!;
const examples = new Map(report.cases!.map((entry) => [entry.id, entry]));
export const fixture = (id: string) => examples.get(id)!;
export const smallRequest = fixture('正常・貸出').input.value as LeaseRequest;
export const largeRequest = fixture('正常・大きい原本の貸出').input.value as LeaseRequest;
export const originalBytes = new TextEncoder().encode('abcdef');
export const actor = 'runner';
export const intruder = 'other-actor';
export const signal = () => new AbortController().signal;

export function metadata({ sha256, byteLength, mediaType }: OriginalMetadata) {
  return { sha256, byteLength, mediaType };
}

export function deferred() {
  let release!: () => void;
  const done = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { done, release };
}

export async function abortableGate(gate: Promise<void>, signal: AbortSignal) {
  signal.throwIfAborted();
  let aborted!: () => void;
  try {
    await Promise.race([
      gate,
      new Promise<never>((_, reject) => {
        aborted = () => reject(signal.reason);
        signal.addEventListener('abort', aborted, { once: true });
      }),
    ]);
  } finally {
    signal.removeEventListener('abort', aborted);
  }
}

export function partialDelivery(mode: 'open' | 'read', wire: AbortSignal) {
  const entered = deferred();
  const complete = deferred();
  let partialBytes: Uint8Array | undefined;
  let pendingLease: AssetLease | undefined;
  const deliver: AssetResponseDelivery = async (response, signal) => {
    if (response.status !== (mode === 'open' ? 'granted' : 'read')) return;
    if (response.status === 'granted') pendingLease = response.lease;
    else partialBytes = response.bytes.slice(0, Math.floor(response.bytes.length / 2));
    entered.release();
    try {
      await abortableGate(complete.done, AbortSignal.any([wire, signal]));
    } finally {
      partialBytes = undefined;
      pendingLease = undefined;
    }
  };
  return {
    deliver,
    entered: entered.done,
    complete: complete.release,
    get lease() {
      return pendingLease;
    },
    get partialBytes() {
      return partialBytes?.byteLength ?? 0;
    },
  };
}

export function observeStore(store: Pick<FileOriginals, 'find' | 'verify' | 'read'>) {
  const observations = {
    beforeVerify: undefined as ((signal: AbortSignal) => Promise<void>) | undefined,
    beforeRead: undefined as ((signal: AbortSignal) => Promise<void>) | undefined,
    result: undefined as ReturnType<OriginalStore['read']> | undefined,
    requests: [] as ByteRange[],
    active: 0,
  };
  const adapter: typeof store = {
    find: (project, hash) => store.find(project, hash),
    async verify(original, signal, stage) {
      observations.active++;
      try {
        await observations.beforeVerify?.(signal);
        return await store.verify(original, signal, stage);
      } finally {
        observations.active--;
      }
    },
    async read(original, range, signal, stage) {
      observations.requests.push(range);
      observations.active++;
      try {
        await observations.beforeRead?.(signal);
        if (!observations.result) return await store.read(original, range, signal, stage);
        const result = await observations.result;
        return typeof result === 'string'
          ? result
          : ((await stage?.(result, (operation) => store.verify(original, operation))) ?? result);
      } finally {
        observations.active--;
      }
    },
  };
  return { adapter, observations };
}

export function conformanceAuthority() {
  const revocation = new AbortController();
  let allowedRange: ByteRange | undefined;
  let allowedPts: SourceMediaRange | undefined;
  let current = true;
  let denyAsset: string | undefined;
  let revoked = false;
  let ms = 1796443200000;
  const now = () => ms;
  const expiresAt = ms + 600_000;
  let authorizationExpiresAt = expiresAt;
  const authority: RunAuthority = {
    isCurrent: () => current,
    authorize(run, _operation, asset, range) {
      if (run.actorId !== actor || (denyAsset && asset?.assetId === denyAsset))
        return 'access-denied';
      if (revoked) return 'authorization-revoked';
      if (
        range &&
        allowedRange &&
        (range.start < allowedRange.start || range.endExclusive > allowedRange.endExclusive)
      )
        return 'access-denied';
      if (
        asset?.source.range?.space === 'source-media' &&
        (!allowedPts ||
          !containsSourceMediaRange(allowedPts, asset.source.range as SourceMediaRange))
      )
        return 'access-denied';
      return { expiresAt: authorizationExpiresAt, signal: revocation.signal };
    },
    disclosure: (caller) => (caller === actor ? { level: 'full', compareInputs: true } : undefined),
  };
  return {
    authority,
    now,
    expiresAt,
    advanceTo: (time: number) => {
      ms = time;
    },
    expireAuthorizationAt: (time: number) => {
      authorizationExpiresAt = time;
    },
    changeVersion: () => {
      current = false;
    },
    revoke: () => {
      revoked = true;
      revocation.abort();
    },
    deny: (assetId: string) => {
      denyAsset = assetId;
    },
    limit: (range: ByteRange) => {
      allowedRange = range;
    },
    allowPts: (range: SourceMediaRange) => {
      allowedPts = range;
    },
    get pts() {
      return allowedPts;
    },
  };
}

type Controls = ReturnType<typeof conformanceAuthority>;
type Observations = ReturnType<typeof observeStore>['observations'];
type InstalledOriginal = { overwrite(bytes: Uint8Array): Promise<void> };

interface HostFixture {
  catalog: AssetCatalog;
  runs: ReferenceRuns;
  loans: {
    forActor(actorId: string, deliver?: AssetResponseDelivery): AssetPort;
    readonly bufferedBytes: number;
  };
  observations: Observations;
  install(asset: AssetRef): Promise<InstalledOriginal>;
  dispose(): Promise<void>;
}

export const requestFor = ({ runId, leaseId, originalId }: AssetLease, range: ByteRange) => ({
  runId,
  leaseId,
  originalId,
  range,
});

export const reservation = (request: LeaseRequest): RunReservation => ({
  runId: request.runId,
  projectId: request.asset.projectId,
  assets: [request.asset],
  actorId: actor,
  target: request.asset.source,
  closurePin: 'validated-transitive-closure',
  purpose: 'preview',
  destinationId: 'preview-surface',
  recipePin: 'preview-recipe',
});

export async function retainManifests(catalog: AssetCatalog, asset: AssetRef) {
  for (const manifest of report.manifestFixtures!.filter(
    (item) => item.projectId === asset.projectId,
  )) {
    const records: Record<string, AssetManifest['records'][string]> = {};
    for (const [id, record] of Object.entries(manifest.records)) {
      if (record) records[id] = record;
    }
    const hash = await catalog.retainManifest({ ...manifest, records });
    if (manifest.version === asset.source.version) expect(hash).toBe(asset.source.hash);
  }
}

async function lend(port: AssetPort, request: LeaseRequest) {
  const response = await port.openLease(request, signal());
  expect(response.status).toBe('granted');
  if (response.status !== 'granted') throw new Error(response.code);
  return response.lease;
}

const first = { start: 1, endExclusive: 4 } as const;

export function runAssetPortConformance(
  label: string,
  makeHost: (policy: Controls, maxReadBytes: number) => Promise<HostFixture>,
) {
  describe(label, () => {
    async function exercise(
      test: (
        host: HostFixture & {
          port: AssetPort;
          policy: Controls;
          request: LeaseRequest;
          run: RunReservation;
          original: InstalledOriginal;
        },
      ) => Promise<void>,
      options: {
        large?: boolean;
        reserve?: boolean;
        media?: SourceMediaRange;
        runMs?: number;
      } = {},
    ) {
      const request = structuredClone(options.large ? largeRequest : smallRequest);
      const policy = conformanceAuthority();
      const host = await makeHost(policy, options.large ? 4096 : 3);
      try {
        const original = await host.install(request.asset);
        await retainManifests(host.catalog, request.asset);
        const asset = options.media
          ? { ...request.asset, source: { ...request.asset.source, range: options.media } }
          : request.asset;
        const run = reservation({ ...request, asset });
        if (options.media) policy.allowPts({ ...options.media, start: -2, end: 6 });
        if (options.reserve !== false)
          expect(
            await host.runs.reserve(
              run,
              options.runMs ? policy.now() + options.runMs : policy.expiresAt,
            ),
          ).toMatchObject({
            status: 'reserved',
          });
        await test({
          ...host,
          original,
          run,
          policy,
          request: { ...request, asset },
          port: host.loans.forActor(actor),
        });
      } finally {
        await host.dispose();
      }
    }

    it('matches the fixed manifest, loan, and consecutive byte reads', () =>
      exercise(async ({ port, request, policy }) => {
        const lease = await lend(port, request);
        expect(lease).toMatchObject({
          ...request,
          maxReadBytes: 3,
          expiresAt: policy.now() + 60_000,
        });
        expect(lease.leaseId).not.toBe(lease.originalId);
        for (const id of ['正常・連続読み①', '正常・連続読み②']) {
          const expected = fixture(id).expected.value as { range: ByteRange; bytes: number[] };
          expect(await port.readRange(requestFor(lease, expected.range), signal())).toEqual({
            status: 'read',
            range: expected.range,
            bytes: Uint8Array.from(expected.bytes),
          });
        }
      }));

    it.each([NaN, Infinity, 0, -1, Number.MAX_SAFE_INTEGER + 1, 1796443200000.5])(
      'rejects an invalid authorization deadline (%s) before opening a lease or reading',
      (deadline) =>
        exercise(async ({ port, request, policy, runs, observations }) => {
          const lease = await lend(port, request);
          policy.expireAuthorizationAt(deadline);
          expect(await port.readRange(requestFor(lease, first), signal())).toEqual({
            status: 'rejected',
            code: 'unverifiable',
          });
          expect(observations.requests).toEqual([]);
          expect(runs.find(actor, request.runId)).toBeUndefined();

          policy.expireAuthorizationAt(policy.expiresAt);
          const fresh = { ...request, runId: 'invalid-authorization-at-open' };
          expect(await runs.reserve(reservation(fresh), policy.expiresAt)).toMatchObject({
            status: 'reserved',
          });
          const verify = vi.fn(async () => {});
          observations.beforeVerify = verify;
          policy.expireAuthorizationAt(deadline);
          expect(await port.openLease(fresh, signal())).toEqual({
            status: 'rejected',
            code: 'unverifiable',
          });
          expect(verify).not.toHaveBeenCalled();
          expect(runs.find(actor, fresh.runId)).toBeUndefined();
        }),
    );

    it.each(['open', 'read'] as const)(
      'rejects %s if the authorization deadline becomes invalid during delivery',
      (mode) =>
        exercise(async ({ loans, policy, port, request, runs }) => {
          const transfer = partialDelivery(mode, signal());
          const transported = loans.forActor(actor, transfer.deliver);
          const lease = mode === 'read' ? await lend(port, request) : undefined;
          const waiting = lease
            ? transported.readRange(requestFor(lease, first), signal())
            : transported.openLease(request, signal());
          try {
            await transfer.entered;
            policy.expireAuthorizationAt(NaN);
            transfer.complete();
            expect(await waiting).toEqual({ status: 'rejected', code: 'unverifiable' });
            expect(runs.find(actor, request.runId)).toBeUndefined();
            expect(loans.bufferedBytes).toBe(0);
            expect(transfer.partialBytes).toBe(0);
          } finally {
            transfer.complete();
            await waiting;
          }
        }),
    );

    it('does not activate a staged lease beyond a shortened authorization deadline', () =>
      exercise(async ({ loans, policy, port, request }) => {
        const transfer = partialDelivery('open', signal());
        const waiting = loans.forActor(actor, transfer.deliver).openLease(request, signal());
        try {
          await transfer.entered;
          const lease = transfer.lease!;
          policy.expireAuthorizationAt(lease.expiresAt - 1);
          transfer.complete();
          expect(await waiting).toEqual({ status: 'rejected', code: 'authorization-revoked' });
          expect(await port.readRange(requestFor(lease, first), signal())).toEqual({
            status: 'rejected',
            code: 'access-denied',
          });
        } finally {
          transfer.complete();
          await waiting;
        }
      }));

    it('allows a raw SHA-256 only for an explicitly retained original reference', () =>
      exercise(async ({ port, request, catalog, runs, policy }) => {
        const asset = {
          ...request.asset,
          source: {
            artifact: 'direct-original',
            version: 'v1',
            hash: request.asset.sha256,
          },
        };
        catalog.retainOriginalReference(asset);
        const direct = { ...request, runId: 'direct', asset };
        expect(await runs.reserve(reservation(direct), policy.expiresAt)).toMatchObject({
          status: 'reserved',
        });
        await lend(port, direct);
        const manifestAsOriginal = {
          ...request,
          asset: {
            ...request.asset,
            source: {
              ...request.asset.source,
              hash: request.asset.sha256,
            },
          },
        };
        expect(await port.openLease(manifestAsOriginal, signal())).toEqual({
          status: 'rejected',
          code: 'hash-mismatch',
        });
      }));

    it(
      'reads the tail of a verified 4 GiB original and bounds producer and consumer buffers',
      () =>
        exercise(
          async ({ port, request, loans, observations, policy, runs, run }) => {
            const gate = deferred();
            const entered = deferred();
            observations.beforeRead = (signal) => {
              entered.release();
              return abortableGate(gate.done, signal);
            };
            const reader = createAssetRangeReader(port, {
              maxBufferedBytes: 4096,
              now: policy.now,
              discard() {},
            });
            const grant = await reader.open(request, signal());
            if (grant.status !== 'granted') throw new Error(grant.code);
            const { lease } = grant;
            const tail = {
              start: request.asset.byteLength - 4096,
              endExclusive: request.asset.byteLength,
            };
            const releaseConsumer = deferred();
            const consuming = deferred();
            const reading = reader.consume(lease, tail, signal(), async (bytes) => {
              expect(bytes).toEqual(new Uint8Array(4096));
              consuming.release();
              await releaseConsumer.done;
            });
            await entered.done;
            expect(loans.bufferedBytes).toBe(4096);
            expect(await port.readRange(requestFor(lease, tail), signal())).toEqual({
              status: 'rejected',
              code: 'unverifiable',
            });
            expect(await reader.consume(lease, tail, signal(), () => expect.unreachable())).toEqual(
              { status: 'busy' },
            );
            gate.release();
            await consuming.done;
            expect(reader.bufferedBytes).toBe(4096);
            expect(await reader.consume(lease, tail, signal(), () => expect.unreachable())).toEqual(
              { status: 'busy' },
            );
            releaseConsumer.release();
            expect(await reading).toEqual({ status: 'consumed' });
            expect(reader.bufferedBytes).toBe(0);
            expect(observations.requests).toEqual([tail]);
            const expected = fixture('正常・大きい原本の末尾').expected.value as {
              range: ByteRange;
              bytes: number[];
            };
            expect(await port.readRange(requestFor(lease, expected.range), signal())).toEqual({
              status: 'read',
              range: expected.range,
              bytes: Uint8Array.from(expected.bytes),
            });
            expect(loans.bufferedBytes).toBe(0);

            const otherRequest = { ...request, runId: 'cancelled-large-read' };
            expect(await runs.reserve(reservation(otherRequest), policy.expiresAt)).toMatchObject({
              status: 'reserved',
            });
            const otherLease = await lend(port, otherRequest);
            const controller = new AbortController();
            const cancelledAcquisition = deferred();
            const cancelling = deferred();
            observations.beforeRead = (signal) => {
              cancelling.release();
              return abortableGate(cancelledAcquisition.done, signal);
            };
            const cancelled = reader.consume(otherLease, tail, controller.signal, () =>
              expect.unreachable(),
            );
            try {
              await cancelling.done;
              expect(loans.bufferedBytes).toBe(4096);
              expect(reader.bufferedBytes).toBe(4096);
            } finally {
              controller.abort();
            }
            expect(await cancelled).toEqual({ status: 'rejected', code: 'cancelled' });
            expect(reader.bufferedBytes).toBe(0);
            expect(loans.bufferedBytes).toBe(0);
            expect(observations.active).toBe(0);

            observations.beforeRead = undefined;
            const wire = new AbortController();
            const transfer = partialDelivery('read', wire.signal);
            const networkReader = createAssetRangeReader(loans.forActor(actor, transfer.deliver), {
              maxBufferedBytes: 4096,
              now: policy.now,
              discard() {},
            });
            const readingOverWire = networkReader.consume(lease, tail, signal(), () =>
              expect.unreachable(),
            );
            try {
              await transfer.entered;
              expect(transfer.partialBytes).toBe(2048);
              expect(loans.bufferedBytes).toBe(4096);
              expect(networkReader.bufferedBytes).toBe(4096);
              expect(await port.readRange(requestFor(lease, tail), signal())).toEqual({
                status: 'rejected',
                code: 'unverifiable',
              });
              expect(
                await networkReader.consume(lease, tail, signal(), () => expect.unreachable()),
              ).toEqual({
                status: 'busy',
              });
            } finally {
              wire.abort();
            }
            expect(await readingOverWire).toEqual({ status: 'rejected', code: 'unverifiable' });
            expect(transfer.partialBytes).toBe(0);
            expect(loans.bufferedBytes).toBe(0);
            expect(networkReader.bufferedBytes).toBe(0);
            expect(observations.active).toBe(0);
            expect(runs.find(actor, run.runId)).toBeUndefined();
          },
          { large: true },
        ),
      120_000,
    );

    it.each([
      '拒否・固定版を照合できない',
      '拒否・メタデータが違う',
      '拒否・長さが違う',
      '拒否・同じ原本を指す別の manifest 版',
      '拒否・固定版の内容ハッシュが違う',
    ])('rejects fixed-manifest example %s', (id) =>
      exercise(async ({ port, request }) => {
        const other = fixture(id).input.value as LeaseRequest;
        expect(request.asset.source.hash).not.toBe(request.asset.sha256);
        if (id.includes('manifest 版')) {
          expect(other.asset.sha256).toBe(request.asset.sha256);
          expect(other.asset.source.hash).not.toBe(request.asset.source.hash);
        }
        const input =
          id === '拒否・固定版を照合できない'
            ? {
                ...other,
                asset: {
                  ...other.asset,
                  source: { ...other.asset.source, version: 'unavailable' },
                },
              }
            : other;
        expect(await port.openLease(input, signal())).toEqual(fixture(id).expected.value);
      }),
    );

    it.each([
      ['openLease', 'before acquisition'],
      ['readRange', 'before acquisition'],
      ['openLease', 'during delivery'],
      ['readRange', 'during delivery'],
    ] as const)(
      'rejects %s when stored original bytes no longer match the intake SHA-256 (%s)',
      (operation, timing) =>
        exercise(async ({ original, port, request, loans, catalog, runs, observations }) => {
          const lease = operation === 'readRange' ? await lend(port, request) : undefined;
          const { projectId, sha256 } = request.asset;
          const admitted = catalog.originals.find(projectId, sha256);
          expect(admitted).toBeDefined();
          const overwrite = async () => {
            // Change a byte outside the loan read to distinguish whole-original and range hashes.
            await original.overwrite(new TextEncoder().encode('abcdeF'));
            expect(catalog.originals.find(projectId, sha256)).toBe(admitted);
          };
          const duringDelivery = timing === 'during delivery';
          const deliver = vi.fn<AssetResponseDelivery>(async () => {
            if (duringDelivery) await overwrite();
          });
          const checkedPort = loans.forActor(actor, deliver);
          if (!duringDelivery) await overwrite();

          const result = lease
            ? await checkedPort.readRange(requestFor(lease, first), signal())
            : await checkedPort.openLease(request, signal());
          expect(result).toEqual(fixture('拒否・ハッシュが違う').expected.value);
          expect(deliver).toHaveBeenCalledTimes(duringDelivery ? 1 : 0);
          expect(catalog.originals.find(projectId, sha256)).toBeUndefined();
          expect(runs.find(actor, request.runId)).toBeUndefined();
          expect(runs.holds(admitted!)).toBe(false);
          expect(loans.bufferedBytes).toBe(0);
          expect(observations.active).toBe(0);
        }),
    );

    it('keeps AS, actor, Project, run, and original identity separate', () =>
      exercise(async ({ port, loans, policy, request, runs, run }) => {
        const lease = await lend(port, request);
        expect(await runs.reserve({ ...run, runId: 'run-26' }, policy.expiresAt)).toMatchObject({
          status: 'reserved',
        });
        const input = requestFor(lease, first);
        expect(await loans.forActor(intruder).readRange(input, signal())).toEqual(
          fixture('拒否・権限のない主体の範囲読み').expected.value,
        );
        expect(await port.readRange({ ...input, runId: 'run-26' }, signal())).toEqual(
          fixture('拒否・実行をまたいだ貸出の再利用').expected.value,
        );
        policy.deny('AS-013');
        expect(
          await port.openLease(
            fixture('拒否・同じ bytes の別 AS').input.value as LeaseRequest,
            signal(),
          ),
        ).toEqual(fixture('拒否・同じ bytes の別 AS').expected.value);
        expect(
          await port.openLease(
            fixture('拒否・Project を越えた探索').input.value as LeaseRequest,
            signal(),
          ),
        ).toEqual(fixture('拒否・Project を越えた探索').expected.value);
        expect(
          await port.readRange({ ...input, originalId: 'another-original' }, signal()),
        ).toEqual(fixture('拒否・原本のすり替わり').expected.value);
      }));

    it('does not disclose a Project original whether or not the same bytes exist there', () =>
      exercise(async ({ port, install }) => {
        const id = '拒否・Project を越えた探索';
        const request = fixture(id).input.value as LeaseRequest;
        expect(await port.openLease(request, signal())).toEqual(fixture(id).expected.value);
        await install(request.asset);
        expect(await port.openLease(request, signal())).toEqual(fixture(id).expected.value);
      }));

    it.each(['拒否・範囲外', '拒否・原本の末尾を越える', '拒否・空範囲', '拒否・一回の上限超過'])(
      'does not truncate %s',
      (id) =>
        exercise(async ({ port, request, observations }) => {
          const lease = await lend(port, request);
          const { range } = fixture(id).input.value as { range: ByteRange };
          expect(await port.readRange(requestFor(lease, range), signal())).toEqual(
            fixture(id).expected.value,
          );
          expect(observations.requests).toEqual([]);
        }),
    );

    it('rejects a short original read without returning partial bytes', () =>
      exercise(async ({ port, request, observations }) => {
        const lease = await lend(port, request);
        observations.result = Promise.resolve(new Uint8Array(2));
        expect(await port.readRange(requestFor(lease, first), signal())).toEqual(
          fixture('拒否・短い取得を照合できない').expected.value,
        );
      }));

    it('revokes an in-flight range, releases its resources, and discards earlier intermediate data', () =>
      exercise(async ({ port, request, policy, loans, observations, runs, run }) => {
        const staged: number[] = [];
        const reader = createAssetRangeReader(port, {
          maxBufferedBytes: 6,
          now: policy.now,
          discard: () => {
            staged.length = 0;
          },
        });
        const grant = await reader.open(request, signal());
        if (grant.status !== 'granted') throw new Error(grant.code);
        expect(
          await reader.consume(grant.lease, first, signal(), (bytes) => {
            staged.push(...bytes);
          }),
        ).toEqual({ status: 'consumed' });
        expect(staged).toEqual([98, 99, 100]);
        const entered = deferred();
        observations.beforeRead = (signal) => {
          entered.release();
          return abortableGate(new Promise<void>(() => {}), signal);
        };
        const reading = reader.consume(grant.lease, { start: 4, endExclusive: 6 }, signal(), () =>
          expect.unreachable(),
        );
        await entered.done;
        policy.revoke();
        expect(await reading).toEqual(fixture('拒否・取得途中の権限失効').expected.value);
        expect(staged).toEqual([]);
        expect(loans.bufferedBytes).toBe(0);
        expect(observations.active).toBe(0);
        expect(runs.find(actor, run.runId)).toBeUndefined();
      }));

    const interruptions = [
      ['open', 'cancel'],
      ['read', 'cancel'],
      ['open', 'disconnect'],
      ['read', 'disconnect'],
    ] as const;

    it.each(interruptions)('stops %s on %s during acquisition', (mode, failure) =>
      exercise(async ({ port, request, observations, runs, policy, run }) => {
        const entered = deferred();
        const hold = (signal: AbortSignal) => {
          entered.release();
          return abortableGate(new Promise<void>(() => {}), signal);
        };
        const wire = new AbortController();
        const caller = new AbortController();
        const disconnect = failure === 'disconnect';
        const throughWire: AssetPort = {
          async openLease(input, signal) {
            const result = await port.openLease(input, AbortSignal.any([wire.signal, signal]));
            if (wire.signal.aborted) throw new Error('Connection lost during lease acquisition');
            return result;
          },
          async readRange(input, signal) {
            const result = await port.readRange(input, AbortSignal.any([wire.signal, signal]));
            if (wire.signal.aborted) throw new Error('Connection lost during range acquisition');
            return result;
          },
        };
        const reader = createAssetRangeReader(throughWire, {
          maxBufferedBytes: 3,
          now: policy.now,
          discard() {},
        });
        let waiting;
        if (mode === 'open') {
          observations.beforeVerify = hold;
          waiting = reader.open(request, caller.signal);
        } else {
          const grant = await reader.open(request, caller.signal);
          if (grant.status !== 'granted') throw new Error(grant.code);
          observations.beforeRead = hold;
          waiting = reader.consume(grant.lease, first, caller.signal, () => expect.unreachable());
        }
        await entered.done;
        (disconnect ? wire : caller).abort();
        expect(await waiting).toEqual({
          status: 'rejected',
          code: disconnect ? 'unverifiable' : 'cancelled',
        });
        expect(observations.active).toBe(0);
        expect(reader.bufferedBytes).toBe(0);
        expect(await runs.reserve(run, policy.expiresAt)).toEqual({
          status: 'rejected-before-reservation',
          code: 'access-denied',
        });
      }),
    );

    it.each(interruptions)(
      'discards an incomplete %s response on %s during delivery',
      (mode, failure) =>
        exercise(async ({ port, request, policy, runs, loans, observations, run }) => {
          const caller = new AbortController();
          const wire = new AbortController();
          const transfer = partialDelivery(mode, wire.signal);
          let discarded = 0;
          const reader = createAssetRangeReader(loans.forActor(actor, transfer.deliver), {
            maxBufferedBytes: 3,
            now: policy.now,
            discard: () => {
              discarded++;
            },
          });
          const state = runs.find(actor, run.runId)!;
          const waiting =
            mode === 'open'
              ? reader.open(request, caller.signal)
              : reader.consume(await lend(port, request), first, caller.signal, () =>
                  expect.unreachable(),
                );
          let undelivered: AssetLease | undefined;
          try {
            await transfer.entered;
            expect(state.pendingIO).toBe(1);
            if (mode === 'open') {
              undelivered = transfer.lease!;
              expect(undelivered).toBeDefined();
              expect(await port.readRange(requestFor(undelivered, first), signal())).toEqual({
                status: 'rejected',
                code: 'access-denied',
              });
            } else {
              expect(transfer.partialBytes).toBe(1);
              expect(loans.bufferedBytes).toBe(3);
              expect(reader.bufferedBytes).toBe(3);
            }
            expect(runs.find(actor, request.runId)).toBe(state);
          } finally {
            (failure === 'disconnect' ? wire : caller).abort();
          }
          const code = failure === 'disconnect' ? 'unverifiable' : 'cancelled';
          expect(await waiting).toEqual({ status: 'rejected', code });
          expect(await state.completion).toEqual({ status: 'unaccepted', runId: run.runId, code });
          expect(runs.holds(state.originals[0].original)).toBe(false);
          expect(state.pendingIO).toBe(0);
          expect(observations.active).toBe(0);
          expect(loans.bufferedBytes).toBe(0);
          expect(reader.bufferedBytes).toBe(0);
          expect(transfer.partialBytes).toBe(0);
          expect(transfer.lease).toBeUndefined();
          expect(discarded).toBe(1);
          if (undelivered) {
            expect(await port.readRange(requestFor(undelivered, first), signal())).toEqual({
              status: 'rejected',
              code: 'access-denied',
            });
          }
        }),
    );

    const deadlines = [
      ['open', 'lease'],
      ['open', 'authorization'],
      ['open', 'run'],
      ['read', 'lease'],
      ['read', 'authorization'],
      ['read', 'run'],
    ] as const;

    it.each(deadlines)('interrupts a stalled %s at the %s deadline', (mode, expiry) =>
      exercise(
        async ({ port, request, observations, policy, loans, runs, run }) => {
          const state = runs.find(actor, run.runId)!;
          const lease = mode === 'read' ? await lend(port, request) : undefined;
          const deadline =
            expiry === 'authorization'
              ? policy.now() + 2000
              : (lease?.expiresAt ?? Math.min(state.expiresAt, policy.now() + 60_000));
          if (expiry === 'authorization') policy.expireAuthorizationAt(deadline);
          const entered = deferred();
          const hold = deferred();
          let operation: AbortSignal | undefined;
          const block = (signal: AbortSignal) => {
            operation = signal;
            entered.release();
            return abortableGate(hold.done, signal);
          };
          if (lease) observations.beforeRead = block;
          else observations.beforeVerify = block;

          vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
          const waiting = lease
            ? port.readRange(requestFor(lease, first), signal())
            : port.openLease(request, signal());
          try {
            await entered.done;
            expect(observations.active).toBe(1);
            expect(state.pendingIO).toBe(1);
            expect(loans.bufferedBytes).toBe(lease ? 3 : 0);
            const duration = deadline - policy.now();
            policy.advanceTo(deadline - 1);
            await vi.advanceTimersByTimeAsync(duration - 1);
            expect(operation?.aborted).toBe(false);
            policy.advanceTo(deadline);
            await vi.advanceTimersByTimeAsync(1);
            expect(operation?.aborted).toBe(true);
            expect(await waiting).toEqual({
              status: 'rejected',
              code: expiry === 'lease' ? 'lease-expired' : 'authorization-revoked',
            });
            expect(observations.active).toBe(0);
            expect(loans.bufferedBytes).toBe(0);
            expect(state.pendingIO).toBe(0);
            expect(vi.getTimerCount()).toBe(0);
          } finally {
            hold.release();
            await waiting;
            vi.useRealTimers();
          }

          observations.beforeRead = undefined;
          observations.beforeVerify = undefined;
          if (expiry === 'lease') {
            expect(runs.holds(state.originals[0].original)).toBe(true);
            if (lease) {
              expect(await port.readRange(requestFor(lease, first), signal())).toEqual(
                fixture('拒否・期限の境界').expected.value,
              );
            }
            const renewed = await lend(port, request);
            expect(renewed.leaseId).not.toBe(lease?.leaseId);
            expect(renewed.originalId).not.toBe(lease?.originalId);
            expect(await port.readRange(requestFor(renewed, first), signal())).toMatchObject({
              status: 'read',
            });
            policy.changeVersion();
            expect(await port.openLease(request, signal())).toEqual({
              status: 'rejected',
              code: 'invalid-reference',
            });
          } else {
            expect(await state.completion).toEqual({
              status: 'unaccepted',
              runId: run.runId,
              code: 'authorization-revoked',
            });
            expect(runs.holds(state.originals[0].original)).toBe(false);
          }
          expect(await port.openLease(request, signal())).toEqual({
            status: 'rejected',
            code: 'access-denied',
          });
        },
        { runMs: expiry === 'run' ? 2000 : undefined },
      ),
    );

    it('activates a transported lease only after complete delivery', () =>
      exercise(async ({ port, request, loans }) => {
        const transfer = partialDelivery('open', signal());
        const waiting = loans.forActor(actor, transfer.deliver).openLease(request, signal());
        try {
          await transfer.entered;
          const lease = transfer.lease!;
          expect(await port.readRange(requestFor(lease, first), signal())).toEqual({
            status: 'rejected',
            code: 'access-denied',
          });
        } finally {
          transfer.complete();
        }
        const grant = await waiting;
        if (grant.status !== 'granted') throw new Error(grant.code);
        expect(await port.readRange(requestFor(grant.lease, first), signal())).toMatchObject({
          status: 'read',
        });
      }));

    it('drops an undelivered grant at expiry while preserving the run hold', () =>
      exercise(async ({ port, request, policy, loans, runs, run }) => {
        const transfer = partialDelivery('open', signal());
        const state = runs.find(actor, run.runId)!;
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const waiting = loans.forActor(actor, transfer.deliver).openLease(request, signal());
        try {
          await transfer.entered;
          const lease = transfer.lease!;
          const duration = lease.expiresAt - policy.now();
          policy.advanceTo(lease.expiresAt);
          await vi.advanceTimersByTimeAsync(duration);
          expect(transfer.lease).toBeUndefined();
          expect(await waiting).toEqual(fixture('拒否・期限の境界').expected.value);
          expect(state.pendingIO).toBe(0);
          expect(runs.holds(state.originals[0].original)).toBe(true);
          expect(await port.readRange(requestFor(lease, first), signal())).toEqual({
            status: 'rejected',
            code: 'access-denied',
          });
          expect((await lend(port, request)).leaseId).not.toBe(lease.leaseId);
        } finally {
          transfer.complete();
          await waiting;
          vi.useRealTimers();
        }
      }));

    it('does not reissue an expired lease after authorization is revoked', () =>
      exercise(async ({ port, request, policy }) => {
        const lease = await lend(port, request);
        policy.advanceTo(lease.expiresAt);
        policy.revoke();
        expect(await port.openLease(request, signal())).toEqual({
          status: 'rejected',
          code: 'authorization-revoked',
        });
      }));

    it('checks PTS and byte permission independently, including valid negative PTS', () =>
      exercise(
        async ({ port, request, policy }) => {
          policy.limit({ start: 1, endExclusive: 6 });
          await lend(port, request);
          expect(
            await port.openLease({ ...request, range: { start: 0, endExclusive: 3 } }, signal()),
          ).toEqual(fixture('拒否・時間範囲は許可済みで bytes は権限外').expected.value);
          const media = request.asset.source.range as SourceMediaRange;
          const wrong = {
            ...request.asset,
            source: { ...request.asset.source, range: { ...media, start: -3 } },
          };
          expect(await port.openLease({ ...request, asset: wrong }, signal())).toEqual({
            status: 'rejected',
            code: 'access-denied',
          });
        },
        {
          media: {
            space: 'source-media',
            unit: 'pts',
            start: -1,
            end: 6,
            timebase: { numerator: 1, denominator: 48_000 },
          },
        },
      ));
  });
}
