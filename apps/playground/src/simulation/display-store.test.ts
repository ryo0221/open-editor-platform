import { expect, it } from 'vitest';
import { DisplayStore, bufferBytes } from './display-store';
it('charges the whole backing store once and evicts least recently used entries', () => {
  const a = new Uint8Array(12);
  expect(bufferBytes([a.subarray(1, 4), a])).toBe(12);
  const cache = new DisplayStore<Uint8Array>(4, 24);
  cache.set('a', a);
  cache.set('b', a.slice());
  cache.get('a');
  cache.set('c', a.slice());
  expect(cache.get('b')).toBeUndefined();
  expect(cache.get('a')).toBe(a);
  cache.set('a', new Uint8Array(25));
  expect(cache.get('a')).toBeUndefined();
  cache.clear();
  expect(cache.get('c')).toBeUndefined();
});
it('bounds repeated switches even for zero byte entries', () => {
  const cache = new DisplayStore<number>();
  for (let i = 0; i < 100; i++) cache.set(String(i), i);
  expect(cache.get('95')).toBeUndefined();
  expect(cache.get('96')).toBe(96);
});
it('discards all retained generations on repeated design changes', () => {
  const cache = new DisplayStore<Uint8Array>(4, 48);
  for (let design = 0; design < 25; design++) {
    for (let i = 0; i < 40; i++) {
      const field = new Uint8Array(12).fill(design);
      cache.set(String(i), field);
      expect(cache.get(String(i))).toBe(field);
      expect(cache.get(String(i - 4))).toBeUndefined();
    }
    cache.clear();
    for (let i = 36; i < 40; i++) expect(cache.get(String(i))).toBeUndefined();
  }
});
