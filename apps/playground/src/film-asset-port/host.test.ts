import { describe, expect, it, vi } from 'vitest';
import type { OriginalStore, StoredOriginal } from '@editor-platform/editor-host/asset-port/reference';
import {
  actor,
  deferred,
  fixture,
  metadata,
  observeStore,
  originalBytes,
  runAssetPortConformance,
  signal,
  smallRequest,
} from '../../../../packages/editor-host/src/asset-port/conformance.test.fixture';
import { createPlaygroundAssetHost } from './index';
import { PlaygroundOriginals } from './originals';

const fixtureBlob = () => new Blob([originalBytes], { type: smallRequest.asset.mediaType });

class ObservedOriginals extends PlaygroundOriginals {
  private readonly trace = observeStore({
    find: this.find.bind(this),
    verify: super.verify.bind(this),
    read: super.read.bind(this),
  });
  get observations() {
    return this.trace.observations;
  }
  override verify(...args: Parameters<OriginalStore['verify']>) {
    return this.trace.adapter.verify(...args);
  }
  override read(...args: Parameters<OriginalStore['read']>) {
    return this.trace.adapter.read(...args);
  }
  async overwrite(original: StoredOriginal, bytes: Uint8Array) {
    const blob = new Blob([Uint8Array.from(bytes)]);
    this.payloads.set(original, Object.freeze([Object.freeze({ end: blob.size, blob })]));
  }
}

runAssetPortConformance('Playground Blob Host', async (policy, maxReadBytes) => {
  const assetsBytes = 5 * 2 ** 30;
  const projectQuotas = new Map(
    ['film-A', 'film-B', 'gis-A'].map((project) => [
      project,
      { logicalBytes: assetsBytes, physicalBytes: assetsBytes },
    ]),
  );
  const originals = new ObservedOriginals(3 * assetsBytes, projectQuotas);
  const host = createPlaygroundAssetHost({
    projectQuotas,
    physicalBytes: 3 * assetsBytes,
    originals,
    now: policy.now,
    authority: policy.authority,
    mayIngest: (caller) => caller === actor,
    sourceMediaBounds: () => policy.pts,
    leaseMs: 60_000,
    maxReadBytes,
    maxBufferedBytes: maxReadBytes === 3 ? 6 : 4096,
  });
  return {
    ...host,
    observations: originals.observations,
    async install(asset) {
      async function* zeros() {
        const slab = new Blob([new Uint8Array(2 ** 20)]);
        for (let remaining = asset.byteLength; remaining > 0; remaining -= slab.size)
          yield remaining >= slab.size ? slab : slab.slice(0, remaining);
      }
      expect(
        await host.ingest(
          actor,
          asset.projectId,
          metadata(asset),
          asset.byteLength === originalBytes.length ? fixtureBlob() : zeros(),
          signal(),
        ),
      ).toMatchObject({ status: 'stored' });
      const original = originals.find(asset.projectId, asset.sha256)!;
      return { overwrite: (bytes: Uint8Array) => originals.overwrite(original, bytes) };
    },
    async dispose() {},
  };
});

function smallHost(physical = 6, logical = 6) {
  const projectQuotas = new Map([
    ['film-A', { physicalBytes: physical, logicalBytes: logical }],
    ['film-B', { physicalBytes: 12, logicalBytes: 12 }],
  ]);
  const originals = new PlaygroundOriginals(physical + 12, projectQuotas);
  const authority = {
    authorize: () => ({ expiresAt: Date.now() + 60_000 }),
    isCurrent: () => true,
    disclosure: () => undefined,
  };
  const host = createPlaygroundAssetHost({
    physicalBytes: physical + 12,
    projectQuotas,
    originals,
    authority,
    maxReadBytes: 3,
    maxBufferedBytes: 6,
    leaseMs: 30_000,
    mayIngest: (caller, project) => caller === project,
  });
  return { ...host, originals };
}

describe('Playground intake and collection', () => {
  const bytes = metadata(smallRequest.asset);
  it.each([
    [5, 6],
    [6, 5],
    [6, 6],
  ])(
    'uses identical quota, results, and input reads with or without a duplicate in another Project (%i physical, %i logical)',
    async (physical, logical) => {
      async function run(otherHasDuplicate: boolean) {
        const host = smallHost(physical, logical);
        if (otherHasDuplicate)
          expect(
            await host.ingest('film-B', 'film-B', bytes, fixtureBlob(), signal()),
          ).toMatchObject({ status: 'stored' });
        let pulls = 0;
        async function* input() {
          for (const part of [fixtureBlob().slice(0, 3), fixtureBlob().slice(3)]) {
            pulls++;
            yield part;
          }
        }
        const before = host.usage('film-A', 'film-A');
        const result = await host.ingest('film-A', 'film-A', bytes, input(), signal());
        if (physical < 6 || logical < 6)
          expect(result).toEqual(fixture('容量予約の拒否').expected.value);
        else expect(result).toEqual({ status: 'stored', metadata: bytes });
        expect(await host.ingest('film-A', 'film-B', bytes, input(), signal())).toEqual({
          status: 'rejected-before-reservation',
          code: 'access-denied',
        });
        expect(host.usage('film-A', 'film-B')).toBeUndefined();
        expect(pulls).toBe(physical < 6 || logical < 6 ? 0 : 2);
        return { before, result, after: host.usage('film-A', 'film-A'), pulls };
      }
      expect(await run(true)).toEqual(await run(false));
    },
  );

  it('reserves space before streaming and releases failed or cancelled reservations', async () => {
    const host = smallHost();
    const entered = deferred();
    const controller = new AbortController();
    const upstream = deferred();
    async function* input() {
      entered.release();
      await upstream.done;
      yield fixtureBlob();
    }
    const pending = host.ingest('film-A', 'film-A', bytes, input(), controller.signal);
    await entered.done;
    expect(host.usage('film-A', 'film-A')).toMatchObject({ reserved: 6, used: 0 });
    expect(await host.ingest('film-A', 'film-A', bytes, fixtureBlob(), signal())).toEqual(
      fixture('容量予約の拒否').expected.value,
    );
    controller.abort();
    expect(await pending).toEqual({ status: 'rejected', code: 'cancelled' });
    upstream.release();
    expect(await host.ingest('film-A', 'film-A', bytes, new Blob(['ABCDEF']), signal())).toEqual({
      status: 'rejected',
      code: 'hash-mismatch',
    });
    expect(host.usage('film-A', 'film-A')).toMatchObject({ reserved: 0, used: 0 });
    expect(host.originals.find('film-A', bytes.sha256)).toBeUndefined();
  });

  it('rechecks intake reservations and newly retained references at deletion, and rejects a missing original', async () => {
    const host = smallHost(24, 24);
    const originalBlob = fixtureBlob();
    expect(await host.ingest('film-A', 'film-A', bytes, originalBlob, signal())).toMatchObject({
      status: 'stored',
    });
    const original = host.originals.find('film-A', bytes.sha256)!;
    expect(host.collect(original, () => false)).toBe(false);

    const entered = deferred();
    const resume = deferred();
    async function* duplicate() {
      entered.release();
      await resume.done;
      yield originalBlob;
    }
    const pending = host.ingest('film-A', 'film-A', bytes, duplicate(), signal());
    await entered.done;
    expect(host.collect(original, () => true)).toBe(false);
    resume.release();
    await pending;
    const manifest = {
      projectId: 'film-A',
      artifact: 'draft',
      version: 'v1',
      records: {
        'AS-012': { ...bytes, usage: 'preview-only' },
      },
    };
    const candidate = original;
    await host.catalog.retainManifest(manifest);
    expect(host.collect(candidate, () => true)).toBe(false);

    const clean = smallHost();
    await clean.ingest('film-A', 'film-A', bytes, originalBlob, signal());
    expect(clean.collect(clean.originals.find('film-A', bytes.sha256)!, () => true)).toBe(true);
    await expect(clean.catalog.retainManifest(manifest)).rejects.toThrow('Original is unavailable');
  });

  it('keeps a Blob original immutable after the intake buffer changes', async () => {
    const host = smallHost();
    const input = new Uint8Array(originalBytes);
    const blob = new Blob([input]);
    await host.ingest('film-A', 'film-A', bytes, blob, signal());
    input.fill(0);
    const arrayBuffer = vi.spyOn(Blob.prototype, 'arrayBuffer');
    try {
      const original = host.originals.find('film-A', bytes.sha256)!;
      expect(await host.originals.verify(original, signal())).toBeUndefined();
      expect(await host.originals.read(original, { start: 1, endExclusive: 4 }, signal())).toEqual(
        Uint8Array.of(98, 99, 100),
      );
      expect(arrayBuffer.mock.contexts).toEqual([expect.objectContaining({ size: 3 })]);
    } finally {
      arrayBuffer.mockRestore();
    }
  });
});
