import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { indexedDbCitationStores } from './data-source';

describe('IndexedDB citation store (O2c)', () => {
  it('keeps the exact projection bytes and the operation across a reopen', async () => {
    const name = `citations-${crypto.randomUUID()}`;
    const first = indexedDbCitationStores(name);
    const bytes = new Uint8Array([1, 2, 3, 250]);
    await first.citations.put({
      id: 'h1',
      envelope: { handle: 'h1' } as never,
      bytes,
      state: 'committed',
      operationId: 'op1',
      versions: ['d1'],
    });
    await first.operations.put({ id: 'op1', request: '{}', handle: 'h1' });
    const reopened = indexedDbCitationStores(name);
    const record = await reopened.citations.get('h1');
    expect(record?.bytes).toBeInstanceOf(Uint8Array);
    expect([...record!.bytes]).toEqual([1, 2, 3, 250]);
    expect(record?.versions).toEqual(['d1']);
    expect(await reopened.operations.get('op1')).toEqual({
      id: 'op1',
      request: '{}',
      handle: 'h1',
    });
  });
});
