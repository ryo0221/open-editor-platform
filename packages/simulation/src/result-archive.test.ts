import { expect, test } from 'vitest';
import { encodeArchive, readArchive, resultStore, type ResultCache } from './result-archive';
import { studyStoreOptions } from './study-archive';

/** The Cache API as far as a store uses it, with an optional device limit. */
function fakeCache(room = Infinity) {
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
const text = (n: number) => 'x'.repeat(n);

test('typed arrays come back as they were, and a changed byte or size is refused', async () => {
  const value = { nodes: Float64Array.from([1.5, -2]), triangles: Uint32Array.from([0, 1]) };
  const stored = await encodeArchive(value);
  expect(await readArchive(stored.clone())).toEqual(value);
  const { headers } = stored;
  const body = await stored.text();
  for (const wrong of [body.replace('1.5', '2.5'), body + ' '])
    await expect(readArchive(new Response(wrong, { headers }))).rejects.toThrow('破損');
  await expect(readArchive(new Response(body))).rejects.toThrow('サイズ');
});

test('a store drops its own oldest groups and never another use', async () => {
  const { held, open } = fakeCache();
  const fields = resultStore({ prefix: '/fields/', cap: 1000, count: 2 }, open);
  const series = resultStore(
    { prefix: '/series/', cap: 400, group: (key) => key.split('/')[0]! },
    open,
  );
  await fields.put('a', text(100), { now: 1 });
  await series.put('one/0', text(100), { now: 2 });
  await series.put('one/1', text(100), { now: 3 });
  await series.put('two/0', text(100), { now: 4 });
  // The older series makes way as a whole; the one being written stays whole.
  await series.put('two/1', text(150), { now: 5 });
  expect([...held.keys()]).toEqual(['/fields/a', '/series/two/0', '/series/two/1']);
  await expect(series.put('two/2', text(200), { now: 6 })).rejects.toThrow('保存上限');
  expect(await series.read('two/1')).toBe(text(150));

  await fields.put('b', text(10), { now: 7 });
  await fields.put('c', text(10), { now: 8 });
  expect((await fields.entries()).map((e) => e.key)).toEqual(['b', 'c']);
  await series.remove('two/1');
  expect((await series.entries()).map((e) => e.key)).toEqual(['two/0']);
  await series.remove();
  expect([...held.keys()]).toEqual(['/fields/b', '/fields/c']);
});

test('writing a key again replaces it without counting it twice', async () => {
  const { open } = fakeCache();
  const store = resultStore({ prefix: '/one/', cap: 150 }, open);
  await store.put('a', text(100));
  await store.put('a', text(120));
  expect(await store.entries()).toMatchObject([{ key: 'a', bytes: 122 }]);
});

test('a full device drops only this use, then says why', async () => {
  const { held, open } = fakeCache(300);
  const other = resultStore({ prefix: '/other/', cap: 1000 }, open);
  const store = resultStore({ prefix: '/one/', cap: 1000 }, open);
  await other.put('kept', text(100));
  await store.put('old', text(100), { now: 1 });
  await store.put('new', text(150), { now: 2 });
  expect([...held.keys()]).toEqual(['/other/kept', '/one/new']);
  await expect(store.put('big', text(250), { now: 3 })).rejects.toThrow('端末の保存容量');
  expect([...held.keys()]).toEqual(['/other/kept']);
});

test('a cancelled save moves nothing', async () => {
  const { held, open } = fakeCache();
  const store = resultStore({ prefix: '/one/', cap: 150, count: 1 }, open);
  await store.put('a', text(100));
  expect(await store.put('b', text(100), { cancelled: () => true })).toBe(0);
  // Cancelled while the cache opens, or while what it holds is read.
  let stop = false;
  const cancelled = () => stop;
  const slow = (at: 'open' | 'keys') =>
    resultStore({ prefix: '/one/', cap: 150, count: 1 }, async () => {
      const cache = await open();
      stop = at === 'open';
      return { ...cache, keys: async () => ((stop = true), cache.keys()) };
    });
  for (const at of ['open', 'keys'] as const) {
    stop = false;
    expect(await slow(at).put('b', text(100), { cancelled })).toBe(0);
    stop = false;
    expect(await slow(at).put('a', text(5), { cancelled })).toBe(0);
  }
  expect([...held.keys()]).toEqual(['/one/a']);
  expect(await store.read('a')).toBe(text(100));
});

test('saves that overlap are counted one after the other', async () => {
  const { held, open } = fakeCache();
  const store = () => resultStore({ prefix: '/one/', cap: 150, count: 1 }, open);
  await Promise.all([store().put('a', text(100)), store().put('b', text(100))]);
  expect([...held.keys()]).toEqual(['/one/b']);
});

test('a key stays inside its use, whatever it contains', async () => {
  const { held, open } = fakeCache();
  const store = resultStore({ prefix: '/one/', cap: 1000 }, open);
  for (const key of ['../two/a', 'a/../../b', './a', 'a//b'])
    await expect(store.put(key, 1)).rejects.toThrow('保存キー');
  for (const key of ['run?step=1', 'a#b', 'スタディ 1/50%']) {
    await store.put(key, key);
    expect(await store.read(key)).toBe(key);
    expect((await store.entries()).map((e) => e.key)).toEqual([key]);
    await store.remove(key);
    expect(held.size).toBe(0);
  }
});

// Names that start alike: the single entry of #364, and uses whose names continue its name.
const alike = (open: () => Promise<ResultCache>) => ({
  single: resultStore({ ...studyStoreOptions, cap: 150 }, open),
  many: resultStore({ prefix: '/__local-step-archive/', cap: 250 }, open),
  longer: resultStore({ prefix: '/__local-step-archive-series/', cap: 250 }, open),
  other: resultStore({ prefix: '/__local-step-archive-2', cap: 150, count: 1 }, open),
});
const alikePaths = [
  '/__local-step-archive',
  '/__local-step-archive/one/0',
  '/__local-step-archive-series/one/0',
  '/__local-step-archive-2',
];
async function fillAlike(room?: number) {
  const { held, open } = fakeCache(room);
  const uses = alike(open);
  await uses.many.put('one/0', text(100), { now: 1 });
  await uses.longer.put('one/0', text(100), { now: 2 });
  await uses.other.put('', text(100), { now: 3 });
  await uses.single.put('', text(100), { now: 4 });
  return { ...uses, paths: () => [...held.keys()].sort() };
}

test('uses with names that start alike save and list apart', async () => {
  const { single, many, longer, other, paths } = await fillAlike();
  expect(paths()).toEqual([...alikePaths].sort());
  for (const store of [single, other])
    expect(await store.entries()).toMatchObject([{ key: '', bytes: 102 }]);
  for (const store of [many, longer])
    expect(await store.entries()).toMatchObject([{ key: 'one/0', bytes: 102 }]);
  // Saving the single entry again replaces that entry only.
  await single.put('', text(120), { now: 5 });
  expect(paths()).toEqual([...alikePaths].sort());
  expect(await single.read('')).toBe(text(120));
  expect(await longer.read('one/0')).toBe(text(100));
});

test('running out of room in one use leaves uses with a similar name whole', async () => {
  const { single, many, longer, paths } = await fillAlike();
  const without = (path: string, ...added: string[]) =>
    [...alikePaths.filter((p) => p !== path), ...added].sort();
  // Over the limit of the use: its own oldest entry goes.
  await many.put('two/0', text(200), { now: 5 });
  expect(paths()).toEqual(without(alikePaths[1]!, '/__local-step-archive/two/0'));
  await expect(single.put('', text(200), { now: 6 })).rejects.toThrow('保存上限');
  await expect(longer.put('two', text(300), { now: 7 })).rejects.toThrow('保存上限');
  expect(paths()).toEqual(without(alikePaths[1]!, '/__local-step-archive/two/0'));

  // The device itself is full.
  const full = await fillAlike(420);
  await full.longer.put('two/0', text(110), { now: 5 });
  expect(full.paths()).toEqual(without(alikePaths[2]!, '/__local-step-archive-series/two/0'));
  await expect(full.single.put('', text(140), { now: 6 })).rejects.toThrow('端末の保存容量');
  expect(full.paths()).toEqual(without(alikePaths[2]!, '/__local-step-archive-series/two/0'));
});

test('deleting a use or a key leaves similar names', async () => {
  for (const [i, name] of (['single', 'many', 'longer', 'other'] as const).entries()) {
    const uses = await fillAlike();
    await uses[name].remove();
    expect(uses.paths()).toEqual(alikePaths.filter((_, at) => at !== i).sort());
  }
  const { many } = await fillAlike();
  await many.put('one-more/0', 1);
  await many.put('one%2F0', 1);
  await many.remove('one');
  expect((await many.entries()).map((e) => e.key)).toEqual(['one-more/0', 'one%2F0']);
});

test('a place that could overlap another use is refused', async () => {
  const { held, open } = fakeCache();
  for (const prefix of ['', '/', 'one/', '/one/two/', '/one/two', '//', '/../', '/a?b', '/一/'])
    expect(() => resultStore({ prefix, cap: 1 }, open)).toThrow('保存先の名前');
  // A single entry has no keys below it, and a use for many has no entry at its own path.
  await expect(resultStore(studyStoreOptions, open).put('a', 1)).rejects.toThrow('保存キー');
  await expect(resultStore({ prefix: '/one/', cap: 9 }, open).put('', 1)).rejects.toThrow(
    '保存キー',
  );
  expect(held.size).toBe(0);
});

test('an entry stored before the shared core is read, replaced and deleted in place', async () => {
  const { held, open } = fakeCache();
  const store = resultStore(studyStoreOptions, open);
  // As #364 wrote it: this path, a size and a digest, no time.
  const before = await encodeArchive({ version: 1, kept: Float64Array.from([1.5]) });
  held.set('/__local-step-archive', before);
  expect(await store.read('')).toEqual({ version: 1, kept: Float64Array.from([1.5]) });
  expect((await store.entries()).map((e) => e.key)).toEqual(['']);
  await store.put('', { version: 1 });
  expect([...held.keys()]).toEqual(['/__local-step-archive']);
  expect(await store.read('')).toEqual({ version: 1 });
  await store.remove();
  expect(held.size).toBe(0);
});
