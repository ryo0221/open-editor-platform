import { describe, expect, it } from 'vitest';
import {
  encodeArchive,
  resultArchiveCap,
  type ResultCache,
  type ResultSource,
} from '@editor-platform/simulation';
import {
  designFieldLimit,
  designFieldPrefix,
  designFieldArchive,
  readDesignFields,
  saveDesignFields,
  storedDesignFields,
} from './design-field-archive';

/** The Cache API as far as the shared store uses it. */
function memoryCache() {
  const held = new Map<string, Response>();
  const path = (key: RequestInfo | URL) => String(key);
  const cache = {
    put: async (key, response) => void held.set(path(key), response),
    match: async (key) => held.get(path(key as string))?.clone(),
    delete: async (key) => held.delete(path(key as string)),
    keys: async () => [...held.keys()].map((key) => ({ url: 'http://local' + key }) as Request),
  } satisfies ResultCache;
  return { cache: designFieldArchive(async () => cache), held };
}
/** One tet with a displacement and a stress per node. */
const fields = (stress = 10): ResultSource => ({
  origin: 'Run',
  nodes: Float64Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]),
  tets: Uint32Array.from([0, 1, 2, 3]),
  triangles: Uint32Array.from([0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2]),
  displacement: Float64Array.from([0, 0, 0, 0.1, 0, 0, 0, 0.1, 0, 0, 0, 0.1]),
  scalars: [
    {
      id: 'von-mises',
      label: 'von Mises stress',
      unit: 'MPa',
      values: Float64Array.from([1, 2, 3, stress]),
    },
    {
      id: 'displacement',
      label: 'Displacement',
      unit: 'mm',
      values: Float64Array.from([0, 0.1, 0.1, 0.1]),
      range: [0, 0.1],
    },
  ],
});
const of = (evaluationId: string, inputHash = 'input', analysisId = 'analysis') => ({
  analysisId,
  evaluationId,
  inputHash,
});

describe('the stored fields of design evaluations (#373)', () => {
  it('reads back what was stored, for the same evaluation and input only', async () => {
    const { cache } = memoryCache();
    expect(await saveDesignFields(cache, { ...of('E1'), fields: fields() })).toBe(true);
    const read = await readDesignFields(cache, of('E1'));
    expect(read).toEqual(fields());
    expect(read!.nodes).toBeInstanceOf(Float64Array);
    expect(read!.triangles).toBeInstanceOf(Uint32Array);
    // Another evaluation has nothing; nothing stands in for it.
    expect(await readDesignFields(cache, of('E2'))).toBeUndefined();
    expect(await readDesignFields(cache, of('E1', 'input', 'other-analysis'))).toBeUndefined();
  });

  it('does not use an entry stored for another input, and removes it', async () => {
    const { cache, held } = memoryCache();
    await saveDesignFields(cache, { ...of('E1'), fields: fields() });
    expect(await readDesignFields(cache, of('E1', 'changed'))).toBeUndefined();
    expect(held.size).toBe(0);
  });

  it('does not use a damaged entry or one whose arrays do not fit the mesh', async () => {
    const { cache, held } = memoryCache();
    await saveDesignFields(cache, { ...of('E1'), fields: fields() });
    const [key] = [...held.keys()];
    const good = held.get(key)!;
    held.set(key, new Response('{"version":1}', { headers: good.headers }));
    expect(await readDesignFields(cache, of('E1'))).toBeUndefined();
    expect(held.size).toBe(0);
    // Whole and rightly signed, but not this kind's content.
    const wrong = [
      { ...fields(), triangles: Uint32Array.from([0, 1, 9]) },
      { ...fields(), displacement: Float64Array.from([0, 0, 0]) },
      { ...fields(), scalars: [{ ...fields().scalars[0], values: Float64Array.from([1, 2]) }] },
      { ...fields(), scalars: [] },
      { ...fields(), nodes: Float64Array.from([0, 0]) },
    ];
    for (const bad of wrong) {
      expect(storedDesignFields(bad)).toBeUndefined();
      held.set(
        key,
        await encodeArchive({ version: 1, kind: 'design-fields', ...of('E1'), fields: bad }),
      );
      expect(await readDesignFields(cache, of('E1'))).toBeUndefined();
    }
    held.set(
      key,
      await encodeArchive({ version: 2, kind: 'design-fields', ...of('E1'), fields: fields() }),
    );
    expect(await readDesignFields(cache, of('E1'))).toBeUndefined();
  });

  it('never shows one evaluation the fields stored for another', async () => {
    const { cache, held } = memoryCache();
    await saveDesignFields(cache, { ...of('E1'), fields: fields(10) });
    await saveDesignFields(cache, { ...of('E2'), fields: fields(20) });
    // Each reads its own.
    expect((await readDesignFields(cache, of('E1')))!.scalars[0].values[3]).toBe(10);
    expect((await readDesignFields(cache, of('E2')))!.scalars[0].values[3]).toBe(20);
    // E2's whole entry (bytes, size and digest all valid) put where E1's is: it says E2, so it
    // is not E1's. E1 has nothing and the wrong entry is gone; E2 still reads its own.
    const keys = [...held.keys()];
    const e1 = keys.find((k) => k.endsWith('/E1'))!;
    const e2 = keys.find((k) => k.endsWith('/E2'))!;
    held.set(e1, held.get(e2)!.clone());
    expect(await readDesignFields(cache, of('E1'))).toBeUndefined();
    expect(held.has(e1)).toBe(false);
    expect((await readDesignFields(cache, of('E2')))!.scalars[0].values[3]).toBe(20);
  });

  it('stores nothing when the device is full, and shows nothing in its place', async () => {
    const held = new Map<string, Response>();
    let full = false;
    const cache = {
      put: async (key, response) => {
        if (full) throw Object.assign(new Error('full'), { name: 'QuotaExceededError' });
        held.set(String(key), response);
      },
      match: async (key) => held.get(String(key))?.clone(),
      delete: async (key) => held.delete(String(key)),
      keys: async () => [...held.keys()].map((key) => ({ url: 'http://local' + key }) as Request),
    } satisfies ResultCache;
    const store = designFieldArchive(async () => cache);
    await saveDesignFields(store, { ...of('E1'), fields: fields(10) });
    full = true;
    // The save is refused, and says so: the caller keeps showing from memory only.
    await expect(saveDesignFields(store, { ...of('E2'), fields: fields(20) })).rejects.toThrow();
    // Nothing half-written stands for E2, and no other evaluation's fields are given for it.
    expect(await readDesignFields(store, of('E2'))).toBeUndefined();
    expect([...held.keys()].some((k) => k.endsWith('/E2'))).toBe(false);
  });

  it('does not store fields it cannot hold whole', async () => {
    const { cache, held } = memoryCache();
    const shell = { ...fields(), twoSided: new Uint8Array(4) };
    expect(await saveDesignFields(cache, { ...of('E1'), fields: shell })).toBe(false);
    expect(held.size).toBe(0);
  });

  it('keeps the newest few and never drops a key of another kind', async () => {
    const { cache, held } = memoryCache();
    held.set('/__local-step-archive', new Response('study', { headers: { 'x-size': '5' } }));
    for (let n = 0; n < designFieldLimit + 2; n++)
      await saveDesignFields(cache, { ...of(`E${n}`), fields: fields(n) }, 1000 + n);
    const kept = [...held.keys()].filter((k) => k.startsWith(designFieldPrefix));
    expect(kept.map((k) => k.split('/').at(-1))).toEqual(['E2', 'E3', 'E4', 'E5']);
    expect(held.has('/__local-step-archive')).toBe(true);
    expect((await readDesignFields(cache, of('E5')))!.scalars[0].values[3]).toBe(5);
    expect(await readDesignFields(cache, of('E0'))).toBeUndefined();
    // Stored again: it becomes the newest, and the oldest of the others goes.
    await saveDesignFields(cache, { ...of('E2'), fields: fields() }, 5000);
    await saveDesignFields(cache, { ...of('E9'), fields: fields() }, 5001);
    expect(
      [...held.keys()]
        .filter((k) => k.startsWith(designFieldPrefix))
        .map((k) => k.split('/').at(-1))
        .sort(),
    ).toEqual(['E2', 'E4', 'E5', 'E9']);
  });

  it('is one use of the shared store: its place, its count and the shared size limit', async () => {
    const { cache, held } = memoryCache();
    await saveDesignFields(cache, { ...of('E 1/a', 'input', 'an/alysis'), fields: fields() }, 1);
    // One level below the place of this use, whatever the ids hold.
    const [key] = [...held.keys()];
    expect(key.startsWith(designFieldPrefix)).toBe(true);
    expect(key.slice(designFieldPrefix.length).split('/')).toHaveLength(2);
    expect(await readDesignFields(cache, of('E 1/a', 'input', 'an/alysis'))).toEqual(fields());
    expect((await cache.entries()).map((e) => e.at)).toEqual([1]);
    expect(resultArchiveCap).toBeGreaterThan(0);
  });
});
