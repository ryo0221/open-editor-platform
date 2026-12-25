import type { ResultCache } from './result-archive';

/** The Cache API as far as a store uses it, with an optional device limit. */
export function fakeCache(room = Infinity) {
  const held = new Map<string, Response>();
  const path = (key: RequestInfo | URL) => String(key);
  const size = () => [...held.values()].reduce((n, r) => n + Number(r.headers.get('x-size')), 0);
  const cache = {
    put: async (key, response) => {
      const before = Number(held.get(path(key))?.headers.get('x-size') ?? 0);
      if (size() - before + Number(response.headers.get('x-size')) > room)
        throw new DOMException('full', 'QuotaExceededError');
      held.set(path(key), response);
    },
    match: async (key) => held.get(path(key as string))?.clone(),
    delete: async (key) => held.delete(path(key as string)),
    keys: async () => [...held.keys()].map((key) => ({ url: 'http://local' + key }) as Request),
  } satisfies ResultCache;
  return { held, open: async () => cache };
}
