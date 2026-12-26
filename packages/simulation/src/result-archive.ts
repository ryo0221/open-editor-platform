/**
 * The shared core of results kept in the browser (#364, #384): typed arrays written as JSON, a
 * size limit, a SHA-256 over the stored bytes that is checked before anything is read back, and
 * one store per use with its own limits. What is stored, and what it must agree with before it
 * is shown, is each owner's own.
 */
export const resultCacheName = 'cae-results-v1';
export const resultArchiveCap = 48 * 1024 * 1024;

const overCap = (cap: number) => `保存上限${cap / 1024 / 1024} MiBを超過`;
const savedAt = 'x-saved-at';

const digest = async (bytes: Uint8Array<ArrayBuffer>) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))).join('-');

/** The stored form of one value: its bytes, with their size and digest in the headers. */
export async function encodeArchive(value: unknown, headers: Record<string, string> = {}) {
  const bytes = new TextEncoder().encode(
    JSON.stringify(value, (_, v) =>
      v instanceof Float64Array || v instanceof Uint32Array
        ? { array: v.constructor.name, data: Array.from(v) }
        : v,
    ),
  );
  if (bytes.length > resultArchiveCap) throw Error(overCap(resultArchiveCap));
  return new Response(bytes, {
    headers: { ...headers, 'x-check': await digest(bytes), 'x-size': String(bytes.length) },
  });
}

/** Reads a stored value back: nothing is parsed unless the size and the digest are right. */
export async function readArchive(response: Response): Promise<unknown> {
  const length = Number(response.headers.get('x-size'));
  if (!(length > 0 && length <= resultArchiveCap)) throw Error('保存サイズ不正');
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length !== length || (await digest(bytes)) !== response.headers.get('x-check'))
    throw Error('保存データ破損');
  return JSON.parse(new TextDecoder().decode(bytes), (_, v) => {
    if (v?.array !== 'Float64Array' && v?.array !== 'Uint32Array') return v;
    if (!Array.isArray(v.data) || !v.data.every(Number.isFinite)) throw Error('保存配列が不正');
    if (v.array === 'Float64Array') return Float64Array.from(v.data);
    if (!v.data.every((x: number) => Number.isInteger(x) && x >= 0 && x <= 0xffffffff))
      throw Error('保存インデックスが不正');
    return Uint32Array.from(v.data);
  });
}

/** The part of the Cache API a store needs; a test gives its own. */
export type ResultCache = Pick<Cache, 'put' | 'match' | 'delete' | 'keys'>;
const browserCache = async (): Promise<ResultCache> => {
  if (typeof caches === 'undefined') throw Error('このブラウザでは結果を保存できません');
  return caches.open(resultCacheName);
};

const turns = new Map<string, Promise<unknown>>();
/** One change of a use at a time, across tabs where the browser can, so its limits hold. */
function inTurn<T>(name: string, work: () => Promise<T>): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.locks)
    return navigator.locks.request(resultCacheName + name, work) as Promise<T>;
  const next = (turns.get(name) ?? Promise.resolve()).then(work);
  turns.set(
    name,
    next.catch(() => {}),
  );
  return next;
}
/**
 * Where a use keeps its entries: `/name/` holds many, `/name` is one entry and nothing below it.
 * A name is one path segment, so no use can lie inside another, whatever the names are.
 */
function placeOf(prefix: string) {
  if (!/^\/[\w-]+\/?$/.test(prefix)) throw Error('保存先の名前が不正');
  const many = prefix.endsWith('/');
  return {
    holds: (path: string) => (many ? path.startsWith(prefix) : path === prefix),
    /** A key as a cache URL writes it: no part of it can leave the use or become a query. */
    pathOf(key: string) {
      const parts = key.split('/');
      if (many ? parts.some((p) => !p || p === '.' || p === '..') : key)
        throw Error('保存キーが不正');
      return prefix + parts.map(encodeURIComponent).join('/');
    },
  };
}

export interface ResultStoreOptions {
  /**
   * The place of this use: `/name/` for many entries, or `/name` for a single one, whose key is
   * empty. A store never reads, counts or deletes anything outside it.
   */
  prefix: string;
  /** Bytes this use may hold in total. */
  cap: number;
  /** Groups this use may hold. */
  count?: number;
  /**
   * The group of a key, dropped as a whole when room is needed (its own key by default). The
   * group being written is never dropped for itself.
   */
  group?: (key: string) => string;
}

export function resultStore(
  { prefix, cap, count = Infinity, group = (key) => key }: ResultStoreOptions,
  open: () => Promise<ResultCache> = browserCache,
) {
  const { holds, pathOf } = placeOf(prefix);
  const held = async (cache: ResultCache) => {
    const entries = [];
    for (const request of await cache.keys()) {
      const path = new URL(request.url).pathname;
      if (!holds(path)) continue;
      const headers = (await cache.match(path))?.headers;
      entries.push({
        key: path.slice(prefix.length).split('/').map(decodeURIComponent).join('/'),
        path,
        bytes: Number(headers?.get('x-size')) || 0,
        at: Number(headers?.get(savedAt)) || 0,
      });
    }
    return entries;
  };
  /** Drops whole groups, oldest first, until `bytes` more fit beside the group being written. */
  const makeRoom = async (
    cache: ResultCache,
    key: string,
    bytes: number,
    cancelled?: () => boolean,
    all = false,
  ) => {
    const own = group(key);
    const others = new Map<string, { at: number; bytes: number; paths: string[] }>();
    let total = bytes;
    for (const e of await held(cache)) {
      if (e.key === key) continue;
      total += e.bytes;
      const id = group(e.key);
      if (id === own) continue;
      const g = others.get(id) ?? { at: 0, bytes: 0, paths: [] };
      others.set(id, {
        at: Math.max(g.at, e.at),
        bytes: g.bytes + e.bytes,
        paths: [...g.paths, e.path],
      });
    }
    const oldest = [...others.values()].sort((a, b) => a.at - b.at);
    if (total - oldest.reduce((n, g) => n + g.bytes, 0) > cap) throw Error(overCap(cap));
    let groups = oldest.length + 1;
    if (cancelled?.()) return 0;
    for (const g of oldest) {
      if (!all && total <= cap && groups <= count) break;
      for (const path of g.paths) await cache.delete(path);
      total -= g.bytes;
      groups--;
    }
    return oldest.length;
  };
  return {
    /**
     * Stores one value and returns its size, or throws with the reason; what was stored under the
     * key before then stays. `cancelled` is asked again right before anything is dropped or written.
     */
    async put(
      key: string,
      value: unknown,
      { now = Date.now(), cancelled }: { now?: number; cancelled?: () => boolean } = {},
    ) {
      const path = pathOf(key);
      const response = await encodeArchive(value, { [savedAt]: String(now) });
      const bytes = Number(response.headers.get('x-size'));
      return inTurn(prefix, async () => {
        if (cancelled?.()) return 0;
        const cache = await open();
        await makeRoom(cache, key, bytes, cancelled);
        if (cancelled?.()) return 0;
        const previous = cancelled ? await cache.match(path) : undefined;
        if (cancelled?.()) return 0;
        const full = (e: unknown) => (e as Error)?.name === 'QuotaExceededError';
        try {
          await cache.put(path, response.clone());
        } catch (e) {
          if (!full(e)) throw e;
          // The device is fuller than this use's own limit: only this use's older groups make way.
          const dropped = await makeRoom(cache, key, bytes, cancelled, true);
          if (cancelled?.()) return 0;
          try {
            if (!dropped) throw e;
            await cache.put(path, response);
          } catch (again) {
            throw full(again) ? Error('端末の保存容量が不足しています') : again;
          }
        }
        // Cache.put itself cannot be aborted. Roll back while still holding the
        // same writer lock, including after a successful quota retry.
        if (cancelled?.()) {
          await cache.delete(path);
          if (previous) await cache.put(path, previous);
          return 0;
        }
        return bytes;
      });
    },
    /** The stored bytes as they are, for an owner with a reader of its own. */
    match: async (key: string) => (await open()).match(pathOf(key)),
    /** One value with its size and digest checked, or nothing when it is not stored. */
    async read(key: string): Promise<unknown> {
      const response = await inTurn(prefix, async () => (await open()).match(pathOf(key)));
      return response && readArchive(response);
    },
    /** Deletes one key and everything below it, or this whole use. */
    async remove(key?: string) {
      await inTurn(prefix, async () => {
        const cache = await open();
        for (const e of await held(cache))
          if (key === undefined || e.key === key || e.key.startsWith(key + '/'))
            await cache.delete(e.path);
      });
    },
    /** What this use holds now. */
    entries: async () =>
      (await held(await open())).map(({ key, bytes, at }) => ({ key, bytes, at })),
  };
}
export type ResultStore = ReturnType<typeof resultStore>;
