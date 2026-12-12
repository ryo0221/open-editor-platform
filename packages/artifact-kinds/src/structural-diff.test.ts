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
});
