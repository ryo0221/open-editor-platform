import { describe, expect, it } from 'vitest';
import { reviewProposedCommands } from '@editor-platform/editor-core';
import { structuralDiff } from './operations';

describe('agent-operations-design K4 structural diff', () => {
  const diff = structuralDiff<unknown>();
  it('matches members by id; each change has one key and its pointers before and after', () => {
    const before = {
      title: 'a',
      items: [
        { id: 'x', w: 'p' },
        { id: 'y', w: 'q' },
      ],
    };
    const after = {
      title: 'b',
      items: [
        { id: 'y', w: 'r' },
        { id: 'z', w: 's' },
      ],
    };
    expect(diff.diff(before, after).changes).toEqual([
      {
        domain: 'structure',
        kind: 'removed',
        elementId: 'x',
        property: '/items/["x"]',
        propertyLabel: 'before /items/0',
        before: { id: 'x', w: 'p' },
      },
      {
        domain: 'structure',
        kind: 'property',
        elementId: 'y',
        property: '/items/["y"]/w',
        propertyLabel: 'before /items/1/w, after /items/0/w',
        before: 'q',
        after: 'r',
      },
      {
        domain: 'structure',
        kind: 'added',
        elementId: 'z',
        property: '/items/["z"]',
        propertyLabel: 'after /items/1',
        after: { id: 'z', w: 's' },
      },
      {
        domain: 'structure',
        kind: 'property',
        elementId: '',
        property: '/title',
        propertyLabel: 'before /title, after /title',
        before: 'a',
        after: 'b',
      },
    ]);
    // A removed member and a changed member that end up at the same index keep different keys
    const keys = diff.diff(before, after).changes.map((c) => c.property);
    expect(new Set(keys).size).toBe(keys.length);
    // An id with "/" or "~" stays one segment
    expect(
      diff.diff({ l: [{ id: 'a/b', v: 1 }] }, { l: [{ id: 'a/b', v: 2 }] }).changes[0].property,
    ).toBe('/l/["a~1b"]/v');
  });
  it('marks every change holding a number, also inside added or removed values, as unknown units', () => {
    const changes = diff.diff(
      { parts: [{ id: 'a', size: { w: 1 } }] },
      { parts: [{ id: 'b', at: [0, 2] }], scale: 2, name: 'n' },
    ).changes;
    expect(changes.map((c) => [c.kind, c.property, c.units])).toEqual([
      ['added', '/name', undefined],
      ['removed', '/parts/["a"]', 'unknown'],
      ['added', '/parts/["b"]', 'unknown'],
      ['added', '/scale', 'unknown'],
    ]);
  });
  it('orders, nulls, ids with newlines and has()', () => {
    expect(
      diff.diff({ l: [{ id: 'a' }, { id: 'b' }] }, { l: [{ id: 'b' }, { id: 'a' }] }).changes,
    ).toMatchObject([{ kind: 'order', property: '/l', before: ['a', 'b'], after: ['b', 'a'] }]);
    expect(
      diff.diff({ l: [{ id: 'a' }, { id: 'a\na' }] }, { l: [{ id: 'a\na' }, { id: 'a' }] }).changes,
    ).toHaveLength(1);
    expect(diff.diff({ p: null }, {}).changes).toHaveLength(1);
    expect(diff.has({ l: [{ id: 'y' }] }, 'y')).toBe(true);
    expect(diff.has({ l: [{ id: 'y' }] }, 'z')).toBe(false);
  });
  it("tells the root ('') from the empty-string key ('/') in keys and labels", () => {
    const root = diff.diff(1, 2).changes;
    expect(root).toEqual([
      expect.objectContaining({ property: '', propertyLabel: 'before (root), after (root)' }),
    ]);
    const emptyKey = diff.diff({ '': 1 }, { '': 2 }).changes;
    expect(emptyKey).toEqual([
      expect.objectContaining({ property: '/', propertyLabel: 'before /, after /' }),
    ]);
  });
  it('lets reviewProposedCommands give a ready review for any kind', () => {
    const review = reviewProposedCommands(
      { content: { n: 'a' }, base: { artifactId: 'a' } },
      { id: 'p', summary: 's', commands: [{ type: 't', label: 't', apply: () => ({ n: 'b' }) }] },
      diff,
    );
    expect(review).toMatchObject({ status: 'ready', domain: 'structure' });
  });

  it('matches members through an index: 36,000 reordered and changed members in well under 2 s', () => {
    const items = (n: number, tag: string) =>
      Array.from({ length: n }, (_, i) => ({ id: `item-${i}`, title: `${tag} ${i}` }));
    const before = { items: items(36_000, 'b') };
    const after = { items: items(36_000, 'a').reverse() };
    const started = Date.now();
    const result = diff.diff(before, after);
    // A search per member took about 5 s here; with the index it is a few hundred milliseconds.
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(result.changes).toHaveLength(36_001);
    expect(result.changes.at(-1)).toMatchObject({ kind: 'order' });
  });

  it('matches members by a declared key at the declared collections only', () => {
    const keyed = structuralDiff<unknown>([{ at: '/groups/*/items', key: 'key' }]);
    const before = {
      groups: [{ items: [{ key: 'a', v: 1 }] }],
      others: [{ items: [{ key: 'a', v: 1 }] }],
    };
    const after = {
      groups: [
        {
          items: [
            { key: 'x', v: 0 },
            { key: 'a', v: 1 },
          ],
        },
      ],
      others: [
        {
          items: [
            { key: 'x', v: 0 },
            { key: 'a', v: 1 },
          ],
        },
      ],
    };
    const changes = keyed.diff(before, after).changes;
    // The declared collection: one member added by key. Elsewhere: still by position.
    expect(changes.filter((c) => c.property.startsWith('/groups'))).toMatchObject([
      { kind: 'added', elementId: 'x' },
    ]);
    expect(changes.filter((c) => c.property.startsWith('/others')).length).toBeGreaterThan(1);
  });
});
