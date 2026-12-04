import { describe, expect, it } from 'vitest';
import { contentHash, MemoryStorage } from '@editor-platform/artifact-core';
import {
  defaultRepresentationRegistry,
  IMAGE_PNG_REPRESENTATION,
  QUANTITY_REPRESENTATION,
  quantityFormat,
  verifyProjection,
  type AcceptedCitation,
  type CitationPurpose,
  type CitationSource,
  type DestinationVersion,
  type IssueRequest,
} from '@editor-platform/artifact-references/citations';
import { png } from '@editor-platform/artifact-references/testing/png';
import type { HeldCitation } from '@editor-platform/extension-contract';
import type { StructuredData } from '@editor-platform/structured-data';
import { dataCitationSource, savedCitationSnapshot } from './data-source';
import {
  CANDIDATE_GRACE_MS,
  LocalCitationHost,
  PortableCitationsUnsupported,
  type LocalCitationStores,
  type StoredCitation,
  type StoredCitationOperation,
} from './local-host';

const registry = defaultRepresentationRegistry();
const content: StructuredData = {
  schemaVersion: 4,
  columns: [
    { id: 'name', name: 'Part', type: 'text' },
    { id: 'mass', name: 'Mass', type: 'number', unit: 'kg' },
  ],
  rows: [
    { id: 'r1', values: { name: 'Bolt', mass: 12.5 } },
    { id: 'r2', values: { name: 'Nut', mass: 0.25 } },
  ],
};
const address = { kind: 'slide.object', version: 1, value: { slideId: 's1', objectId: 'o1' } };
const accepts = (dimensions?: string[]): AcceptedCitation[] => [
  {
    usage: 'value',
    representation: QUANTITY_REPRESENTATION,
    destination: {
      address: { kind: 'slide.object', version: 1 },
      placement: 'inline',
      ...(dimensions ? { dimensions } : {}),
    },
  },
  {
    usage: 'display',
    representation: IMAGE_PNG_REPRESENTATION,
    destination: { address: { kind: 'slide.object', version: 1 }, placement: 'object' },
  },
];
const stores = (): LocalCitationStores => ({
  citations: new MemoryStorage<StoredCitation>(),
  operations: new MemoryStorage<StoredCitationOperation>(),
});
const key = (v: DestinationVersion) => (v.kind === 'saved' ? `saved:${v.versionId}` : 'editing');

async function setup(
  options: {
    hostPurposes?: CitationPurpose[];
    maxBytes?: number;
    dimensions?: string[];
    store?: LocalCitationStores;
    render?: (signal: AbortSignal) => Promise<void>;
    prefix?: string;
    exclusive?: <R>(f: () => Promise<R>) => Promise<R>;
  } = {},
) {
  const artifact = {
    id: 'data-1',
    kind: 'data',
    versions: [{ versionId: 'v1', contentHash: await contentHash(content), content }],
  };
  const source: CitationSource = {
    domain: 'data',
    artifactId: 'data-1',
    versionId: 'v1',
    revision: 1,
    contentHash: artifact.versions[0].contentHash,
  };
  const state = {
    readable: true,
    generation: 3,
    held: new Map<string, HeldCitation[]>(),
    destinationExists: true,
    hostPurposes: options.hostPurposes as CitationPurpose[] | undefined,
    /** Awaited inside every source read (to change things while a call is in flight). */
    gate: undefined as (() => Promise<void>) | undefined,
  };
  const renderer = {
    async render(_svg: string, width: number, height: number, signal: AbortSignal) {
      await options.render?.(signal);
      return png(Math.min(width, 64), Math.min(height, 64));
    },
    requires: [{ name: 'resvg-wasm', digest: 'a'.repeat(64) }],
  };
  // The fake renderer draws a smaller image than asked; the adapter only checks the format.
  const data = await dataCitationSource(renderer, registry);
  const store = options.store ?? stores();
  let n = 0;
  const world = {
    snapshot: async (s: CitationSource) => {
      await state.gate?.();
      return state.readable ? savedCitationSnapshot(artifact as never, s) : undefined;
    },
    source: (domain: string) => (domain === 'data' ? data : undefined),
    destination: (id: string) =>
      id === 'deck-1' && state.destinationExists
        ? {
            accepts: accepts(options.dimensions),
            generation: () => state.generation,
            held: (v: DestinationVersion) => (state.held.has(key(v)) ? state.held.get(key(v)) : []),
            savedVersions: () =>
              [...state.held.keys()]
                .filter((k) => k.startsWith('saved:'))
                .map((k) => k.slice('saved:'.length)),
          }
        : undefined,
    registry,
    get hostPurposes() {
      return state.hostPurposes;
    },
    maxBytes: options.maxBytes,
  };
  const host = new LocalCitationHost(
    world,
    store,
    () => `${options.prefix ?? 'h'}${++n}`,
    options.exclusive,
  );
  const request = (over: Partial<IssueRequest> = {}): IssueRequest => ({
    operationId: 'op1',
    destination: { artifactId: 'deck-1', citationId: 'c1', address, base: { generation: 3 } },
    source,
    target: { kind: 'cell', version: 1, selector: { rowId: 'r1', columnId: 'mass' } },
    usage: 'value',
    representation: QUANTITY_REPRESENTATION,
    ...over,
  });
  const hold = (version: DestinationVersion, handle: string, citationId = 'c1', at = address) =>
    state.held.set(key(version), [
      ...(state.held.get(key(version)) ?? []),
      { schemaVersion: 1, citationId, handle, place: { address: at, placement: 'inline' } },
    ]);
  const resolve = (
    handle: string,
    version: DestinationVersion = { kind: 'editing', generation: 3 },
    purpose: CitationPurpose = 'compute',
    over: { artifactId?: string; citationId?: string; address?: typeof address } = {},
  ) =>
    host.resolve(
      {
        handle,
        destination: {
          artifactId: over.artifactId ?? 'deck-1',
          citationId: over.citationId ?? 'c1',
          address: over.address ?? address,
          version,
        },
        purpose,
      },
      new AbortController().signal,
    );
  return { host, state, store, request, hold, resolve, source, data };
}
const signal = () => new AbortController().signal;

describe('local citation Host (O2c)', () => {
  it('issues a candidate, resolves it while editing, and keeps it once the save commits it', async () => {
    const t = await setup();
    const issued = await t.host.issue(t.request(), signal());
    expect(issued).toMatchObject({ ok: true, handle: 'h1' });
    if (!issued.ok) return;
    expect(issued.envelope.purposes).toEqual(['display', 'compute', 'export']);
    expect(issued.envelope.projector.package.integrity).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(issued.envelope.projector.recipe.schema).toBe('oep.data.quantity');
    t.hold({ kind: 'editing', generation: 3 }, 'h1');
    const editing = await t.resolve('h1');
    expect(editing.ok).toBe(true);
    if (editing.ok)
      expect(quantityFormat.decode(editing.bytes)).toEqual({
        amount: '12.5',
        scale: 1,
        unit: 'kg',
      });
    // Not saved yet: no saved version keeps it.
    t.hold({ kind: 'saved', versionId: 'd1' }, 'h1');
    expect(await t.resolve('h1', { kind: 'saved', versionId: 'd1' })).toEqual({
      ok: false,
      reason: 'unavailable',
    });
    await t.host.commit('op1', 'd1');
    const saved = await t.resolve('h1', { kind: 'saved', versionId: 'd1' });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    const verified = await verifyProjection({
      request: {
        handle: 'h1',
        destination: {
          artifactId: 'deck-1',
          citationId: 'c1',
          address,
          version: { kind: 'saved', versionId: 'd1' },
        },
        purpose: 'compute',
      },
      envelope: saved.envelope,
      bytes: saved.bytes,
      accepts: accepts(),
      registry,
    });
    expect(verified.ok).toBe(true);
  });

  it('answers a resend of the same operation with the same handle, and refuses a different request under it', async () => {
    const t = await setup();
    const first = await t.host.issue(t.request(), signal());
    const again = await t.host.issue(t.request(), signal());
    expect(again).toEqual(first);
    const other = await t.host.issue(
      t.request({
        target: { kind: 'cell', version: 1, selector: { rowId: 'r2', columnId: 'mass' } },
      }),
      signal(),
    );
    expect(other).toEqual({ ok: false, reason: 'conflict' });
    expect((await t.store.citations.list()).length).toBe(1);
  });

  it('refuses to issue against another editing generation, also when it changes during projection', async () => {
    const t = await setup();
    expect(
      await t.host.issue(
        t.request({ destination: { ...t.request().destination, base: { generation: 2 } } }),
        signal(),
      ),
    ).toEqual({ ok: false, reason: 'conflict' });
    const u = await setup({
      render: async () => {
        u.state.generation = 4;
      },
    });
    const image = await u.host.issue(
      u.request({
        target: { kind: 'artifact', version: 1, selector: {} },
        usage: 'display',
        representation: IMAGE_PNG_REPRESENTATION,
      }),
      signal(),
    );
    expect(image).toEqual({ ok: false, reason: 'conflict' });
    expect(await u.store.citations.list()).toEqual([]);
  });

  it('stores nothing when the issue is aborted', async () => {
    const controller = new AbortController();
    const t = await setup({ render: async () => controller.abort() });
    const r = await t.host.issue(
      t.request({
        target: { kind: 'artifact', version: 1, selector: {} },
        usage: 'display',
        representation: IMAGE_PNG_REPRESENTATION,
      }),
      controller.signal,
    );
    expect(r).toEqual({ ok: false, reason: 'unavailable' });
    expect(await t.store.citations.list()).toEqual([]);
    expect(await t.store.operations.list()).toEqual([]);
  });

  it("applies the Host's purposes, the size bound and the accepted dimensions at issue", async () => {
    const narrowed = await setup({ hostPurposes: ['display'] });
    const r = await narrowed.host.issue(narrowed.request(), signal());
    expect(r.ok && r.envelope.purposes).toEqual(['display']);
    const none = await setup({ hostPurposes: ['edit'] });
    expect(await none.host.issue(none.request(), signal())).toEqual({
      ok: false,
      reason: 'capability',
    });
    const small = await setup({ maxBytes: 8 });
    expect(await small.host.issue(small.request(), signal())).toEqual({
      ok: false,
      reason: 'capability',
    });
    const length = await setup({ dimensions: ['m'] });
    expect(await length.host.issue(length.request(), signal())).toEqual({
      ok: false,
      reason: 'capability',
    });
    const mass = await setup({ dimensions: ['g'] });
    expect((await mass.host.issue(mass.request(), signal())).ok).toBe(true);
  });

  it('refuses an unknown source version, a bad selector and an undeclared target', async () => {
    const t = await setup();
    expect(
      await t.host.issue(t.request({ source: { ...t.source, revision: 2 } }), signal()),
    ).toEqual({ ok: false, reason: 'unavailable' });
    expect(
      await t.host.issue(
        t.request({
          target: { kind: 'cell', version: 1, selector: { rowId: 'x', columnId: 'mass' } },
        }),
        signal(),
      ),
    ).toEqual({ ok: false, reason: 'unavailable' });
    expect(
      await t.host.issue(
        t.request({ target: { kind: 'sheet', version: 1, selector: {} } }),
        signal(),
      ),
    ).toEqual({ ok: false, reason: 'capability' });
    t.state.readable = false;
    expect(await t.host.issue(t.request(), signal())).toEqual({ ok: false, reason: 'unavailable' });
  });

  it('checks the handle against the destination itself, not the request', async () => {
    const t = await setup();
    await t.host.issue(t.request(), signal());
    t.hold({ kind: 'editing', generation: 3 }, 'h1');
    expect((await t.resolve('h1')).ok).toBe(true);
    const moved = { ...address, value: { slideId: 's1', objectId: 'o2' } };
    for (const over of [{ artifactId: 'deck-2' }, { citationId: 'c2' }, { address: moved }])
      expect(await t.resolve('h1', undefined, 'compute', over)).toEqual({
        ok: false,
        reason: 'unavailable',
      });
    expect(await t.resolve('h9')).toEqual({ ok: false, reason: 'unavailable' });
    // The artifact no longer holds it at that place (moved without a new handle, or removed).
    t.state.held.set('editing', [
      {
        schemaVersion: 1,
        citationId: 'c1',
        handle: 'h1',
        place: { address: moved, placement: 'inline' },
      },
    ]);
    expect(await t.resolve('h1')).toEqual({ ok: false, reason: 'unavailable' });
    t.state.held.set('editing', []);
    expect(await t.resolve('h1')).toEqual({ ok: false, reason: 'unavailable' });
  });

  it('answers stale for another editing generation and refuses a purpose the envelope does not allow', async () => {
    const t = await setup();
    const r = await t.host.issue(
      t.request({
        target: { kind: 'row', version: 1, selector: { rowId: 'r1' } },
        usage: 'display',
        representation: IMAGE_PNG_REPRESENTATION,
      }),
      signal(),
    );
    expect(r.ok && r.envelope.purposes).toEqual(['display', 'export']);
    t.hold({ kind: 'editing', generation: 3 }, 'h1');
    expect(await t.resolve('h1', { kind: 'editing', generation: 2 }, 'display')).toEqual({
      ok: false,
      reason: 'stale',
    });
    expect(await t.resolve('h1', undefined, 'compute')).toEqual({
      ok: false,
      reason: 'unsupported-purpose',
    });
    expect((await t.resolve('h1', undefined, 'export')).ok).toBe(true);
  });

  it('refuses when the source is no longer readable, and tells holders when access changes', async () => {
    const t = await setup();
    await t.host.issue(t.request(), signal());
    t.hold({ kind: 'editing', generation: 3 }, 'h1');
    const changes: unknown[] = [];
    const stop = t.host.subscribe((c) => changes.push(c.handles));
    t.state.readable = false;
    t.host.changed('all');
    expect(await t.resolve('h1')).toEqual({ ok: false, reason: 'unavailable' });
    stop();
    t.host.changed(['h1']);
    expect(changes).toEqual(['all']);
  });

  it('never returns stored bytes that no longer match the envelope', async () => {
    const t = await setup();
    await t.host.issue(t.request(), signal());
    t.hold({ kind: 'editing', generation: 3 }, 'h1');
    const record = (await t.store.citations.get('h1'))!;
    await t.store.citations.put({
      ...record,
      bytes: quantityFormat.encode({ amount: '13.5', scale: 1, unit: 'kg' }),
    });
    expect(await t.resolve('h1')).toEqual({ ok: false, reason: 'unavailable' });
  });

  it('commits only when the saved version holds the citation, and discard never drops a committed handle', async () => {
    const t = await setup();
    await t.host.issue(t.request(), signal());
    await expect(t.host.commit('op1', 'd1')).rejects.toThrow('does not hold');
    await expect(t.host.commit('op9', 'd1')).rejects.toThrow('Unknown');
    t.hold({ kind: 'saved', versionId: 'd1' }, 'h1');
    await t.host.commit('op1', 'd1');
    await t.host.discard('op1');
    expect((await t.store.citations.get('h1'))?.state).toBe('committed');
    // A second saved version that keeps the same citation retains it too.
    t.hold({ kind: 'saved', versionId: 'd2' }, 'h1');
    await t.host.retain('deck-1', 'd2');
    expect((await t.store.citations.get('h1'))?.versions).toEqual(['d1', 'd2']);
    expect((await t.resolve('h1', { kind: 'saved', versionId: 'd2' })).ok).toBe(true);
  });

  it('drops a failed edit with discard', async () => {
    const t = await setup();
    await t.host.issue(t.request(), signal());
    await t.host.discard('op1');
    expect(await t.store.citations.list()).toEqual([]);
    expect(await t.store.operations.list()).toEqual([]);
    // The operation can be issued again from scratch.
    expect((await t.host.issue(t.request(), signal())).ok).toBe(true);
  });

  it('after a restart, drops candidates, keeps committed handles and resolves them to the same digest', async () => {
    const store = stores();
    const t = await setup({ store });
    const kept = await t.host.issue(t.request(), signal());
    t.hold({ kind: 'saved', versionId: 'd1' }, 'h1');
    await t.host.commit('op1', 'd1');
    await t.host.issue(
      t.request({
        operationId: 'op2',
        destination: { ...t.request().destination, citationId: 'c2' },
      }),
      signal(),
    );
    const restarted = await setup({ store });
    restarted.hold({ kind: 'saved', versionId: 'd1' }, 'h1');
    expect(await restarted.host.recover({ candidateGraceMs: 0 })).toBe(1);
    expect((await store.citations.list()).map((r) => r.id)).toEqual(['h1']);
    const again = await restarted.resolve('h1', { kind: 'saved', versionId: 'd1' });
    expect(again.ok && kept.ok && again.envelope.projection.digest).toBe(
      kept.ok && kept.envelope.projection.digest,
    );
  });

  it('after a restart, commits a candidate a saved version already holds, and keeps one it cannot check', async () => {
    const store = stores();
    const t = await setup({ store });
    await t.host.issue(t.request(), signal());
    await t.host.issue(
      t.request({
        operationId: 'op2',
        destination: { ...t.request().destination, citationId: 'c2' },
      }),
      signal(),
    );
    // The save of d1 landed with h1, but the browser closed before commit.
    t.hold({ kind: 'saved', versionId: 'd1' }, 'h1');
    t.state.destinationExists = false;
    expect(await t.host.recover({ candidateGraceMs: 0 })).toBe(0);
    expect((await store.citations.list()).map((r) => r.state)).toEqual(['candidate', 'candidate']);
    t.state.destinationExists = true;
    expect(await t.host.recover({ candidateGraceMs: 0 })).toBe(1);
    expect(await store.citations.get('h1')).toMatchObject({ state: 'committed', versions: ['d1'] });
    expect(await store.citations.get('h2')).toBeUndefined();
    expect((await t.resolve('h1', { kind: 'saved', versionId: 'd1' })).ok).toBe(true);
  });

  it('keeps a young candidate (another tab may be editing with it) and one this tab is editing with', async () => {
    const t = await setup();
    await t.host.issue(t.request(), signal());
    // Issued just now, held by nothing saved: another tab's unsaved edit may hold it.
    expect(await t.host.recover()).toBe(0);
    expect(await t.store.citations.get('h1')).toMatchObject({ state: 'candidate' });
    // Old enough, but this tab's editing version holds it.
    t.hold({ kind: 'editing', generation: 3 }, 'h1');
    const later = Date.now() + CANDIDATE_GRACE_MS + 1;
    expect(await t.host.recover({ now: later })).toBe(0);
    t.state.held.delete('editing');
    expect(await t.host.recover({ now: later })).toBe(1);
    expect(await t.store.citations.get('h1')).toBeUndefined();
  });

  it('adds saved versions that hold a committed handle and were not recorded yet', async () => {
    const t = await setup();
    await t.host.issue(t.request(), signal());
    t.hold({ kind: 'saved', versionId: 'd1' }, 'h1');
    await t.host.commit('op1', 'd1');
    // d2 was saved with h1 too, but its retain never ran.
    t.hold({ kind: 'saved', versionId: 'd2' }, 'h1');
    expect((await t.resolve('h1', { kind: 'saved', versionId: 'd2' })).ok).toBe(false);
    expect(await t.host.recover()).toBe(0);
    expect(await t.store.citations.get('h1')).toMatchObject({
      state: 'committed',
      versions: ['d1', 'd2'],
    });
    expect((await t.resolve('h1', { kind: 'saved', versionId: 'd2' })).ok).toBe(true);
  });

  it("dropping an orphan of an interrupted issue keeps the retry's operation mapping", async () => {
    const t = await setup();
    const issued = await t.host.issue(t.request(), signal());
    // An earlier attempt of op1 wrote its candidate and stopped before reserving the operation.
    const record = (await t.store.citations.get('h1'))!;
    await t.store.citations.put({
      ...record,
      id: 'orphan',
      envelope: { ...record.envelope, handle: 'orphan' },
      issuedAt: 0,
    });
    t.hold({ kind: 'saved', versionId: 'd1' }, 'h1');
    await t.host.commit('op1', 'd1');
    expect(await t.host.recover({ candidateGraceMs: 0 })).toBe(1);
    expect(await t.store.citations.get('orphan')).toBeUndefined();
    expect(await t.store.operations.get('op1')).toMatchObject({ handle: 'h1' });
    const again = await t.host.issue(t.request(), signal());
    expect(again.ok && issued.ok && again.handle).toBe('h1');
  });

  it('recover removes an operation whose handle has no record, so the operation can issue again', async () => {
    const t = await setup();
    await t.host.issue(t.request(), signal());
    // A deletion was cut short: the record is gone, its operation mapping is left.
    await t.store.citations.remove('h1');
    expect((await t.host.issue(t.request(), signal())).ok).toBe(false);
    await t.host.recover();
    expect(await t.store.operations.get('op1')).toBeUndefined();
    expect((await t.host.issue(t.request(), signal())).ok).toBe(true);
  });

  it('records one handle per operation across Host instances on the same store', async () => {
    const store = stores();
    const a = await setup({ store, prefix: 'a' });
    const b = await setup({ store, prefix: 'b' });
    const [x, y] = await Promise.all([
      a.host.issue(a.request(), signal()),
      b.host.issue(b.request(), signal()),
    ]);
    expect(x.ok && y.ok).toBe(true);
    expect(x.ok && y.ok && x.handle).toBe(y.ok && y.handle);
    expect((await store.citations.list()).length).toBe(1);
    expect((await store.operations.list()).length).toBe(1);
  });

  it('keeps a candidate when a saved version that might hold it cannot be read now', async () => {
    const t = await setup();
    await t.host.issue(t.request(), signal());
    t.hold({ kind: 'saved', versionId: 'd1' }, 'h1');
    const held = t.state.held;
    // d1 is listed as saved but its content is not readable right now.
    t.state.held = new Map(
      [...held].map(([k, v]) => [k, k === 'saved:d1' ? (undefined as never) : v]),
    );
    expect(await t.host.recover({ candidateGraceMs: 0 })).toBe(0);
    expect(await t.store.citations.get('h1')).toMatchObject({ state: 'candidate' });
    t.state.held = held;
    expect(await t.host.recover({ candidateGraceMs: 0 })).toBe(0);
    expect(await t.store.citations.get('h1')).toMatchObject({
      state: 'committed',
      versions: ['d1'],
    });
  });

  it('merges saved versions of one handle from Host instances that share a lock', async () => {
    const store = stores();
    let queue: Promise<unknown> = Promise.resolve();
    const exclusive = <R>(f: () => Promise<R>): Promise<R> => {
      const run = queue.then(f, f);
      queue = run.catch(() => undefined);
      return run;
    };
    const a = await setup({ store, exclusive });
    const b = await setup({ store, exclusive });
    await a.host.issue(a.request(), signal());
    for (const t of [a, b]) {
      t.hold({ kind: 'saved', versionId: 'd1' }, 'h1');
      t.hold({ kind: 'saved', versionId: 'd2' }, 'h1');
    }
    // Slow store reads would interleave the two read-merge-writes without the shared lock.
    const get = store.citations.get.bind(store.citations);
    store.citations.get = async (id) => {
      const value = await get(id);
      await new Promise((r) => setTimeout(r, 5));
      return value;
    };
    await Promise.all([a.host.commit('op1', 'd1'), b.host.retain('deck-1', 'd2')]);
    expect((await store.citations.get('h1'))?.versions.sort()).toEqual(['d1', 'd2']);
  });

  it('never answers with a resolution that started before a change notice', async () => {
    const t = await setup();
    await t.host.issue(t.request(), signal());
    t.hold({ kind: 'saved', versionId: 'd1' }, 'h1');
    await t.host.commit('op1', 'd1');
    t.state.gate = async () => {
      t.state.gate = undefined;
      t.host.changed('all');
    };
    expect(await t.resolve('h1', { kind: 'saved', versionId: 'd1' })).toEqual({
      ok: false,
      reason: 'stale',
    });
    // Access to the destination is gone by the end of the call.
    t.state.gate = async () => {
      t.state.gate = undefined;
      t.state.destinationExists = false;
    };
    expect(await t.resolve('h1', { kind: 'saved', versionId: 'd1' })).toEqual({
      ok: false,
      reason: 'unavailable',
    });
  });

  it("applies the Host's purpose restriction as it is now to earlier citations", async () => {
    const t = await setup();
    await t.host.issue(t.request(), signal());
    t.hold({ kind: 'editing', generation: 3 }, 'h1');
    expect((await t.resolve('h1', undefined, 'compute')).ok).toBe(true);
    t.state.hostPurposes = ['display'];
    expect(await t.resolve('h1', undefined, 'compute')).toEqual({
      ok: false,
      reason: 'unsupported-purpose',
    });
    expect((await t.resolve('h1', undefined, 'display')).ok).toBe(true);
  });

  it('collects committed handles nothing needs, and tells holders', async () => {
    const t = await setup();
    await t.host.issue(t.request(), signal());
    t.hold({ kind: 'saved', versionId: 'd1' }, 'h1');
    await t.host.commit('op1', 'd1');
    const changes: unknown[] = [];
    t.host.subscribe((c) => changes.push(c.handles));
    expect(await t.host.collect(() => true)).toBe(0);
    expect(await t.host.collect((r) => r.versions.includes('d9'))).toBe(1);
    expect(changes).toEqual([['h1']]);
    expect(await t.resolve('h1', { kind: 'saved', versionId: 'd1' })).toEqual({
      ok: false,
      reason: 'unavailable',
    });
  });

  it('treats a native file copied without its store as unresolved, and refuses portable packages', async () => {
    const t = await setup();
    await t.host.issue(t.request(), signal());
    t.hold({ kind: 'saved', versionId: 'd1' }, 'h1');
    await t.host.commit('op1', 'd1');
    const elsewhere = await setup();
    elsewhere.hold({ kind: 'saved', versionId: 'd1' }, 'h1');
    expect(await elsewhere.resolve('h1', { kind: 'saved', versionId: 'd1' })).toEqual({
      ok: false,
      reason: 'unavailable',
    });
    await expect(elsewhere.host.importPortable()).rejects.toBeInstanceOf(
      PortableCitationsUnsupported,
    );
  });

  it('reads only the exact saved source version', async () => {
    const t = await setup();
    const artifact = {
      id: 'data-1',
      kind: 'data',
      versions: [{ versionId: 'v1', contentHash: t.source.contentHash, content }],
    } as never;
    expect(savedCitationSnapshot(artifact, t.source)?.content).toBe(content);
    expect(
      savedCitationSnapshot(artifact, { ...t.source, contentHash: 'f'.repeat(64) }),
    ).toBeUndefined();
    expect(savedCitationSnapshot(artifact, { ...t.source, domain: 'mindmap' })).toBeUndefined();
    expect(savedCitationSnapshot(undefined, t.source)).toBeUndefined();
  });
});
