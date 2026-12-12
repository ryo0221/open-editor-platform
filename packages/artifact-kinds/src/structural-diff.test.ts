import { describe, expect, it } from 'vitest';
import { reviewProposedCommands } from '@editor-platform/editor-core';
import { structuralDiff } from './operations';

describe('agent-operations-design K4 structural diff', () => {
  const diff = structuralDiff<unknown>();
  it('matches members by id, names changes by JSON Pointer and marks numbers as unknown units', () => {
    const before = {
      title: 'a',
      items: [
        { id: 'x', w: 1 },
        { id: 'y', w: 2 },
      ],
    };
    const after = {
      title: 'b',
      items: [
        { id: 'y', w: 3 },
        { id: 'z', w: 4 },
      ],
    };
    expect(diff.diff(before, after).changes).toEqual([
      {
        domain: 'structure',
        kind: 'removed',
        elementId: 'x',
        property: '/items/0',
        before: { id: 'x', w: 1 },
      },
      {
        domain: 'structure',
        kind: 'property',
        elementId: 'y',
        property: '/items/0/w',
        before: 2,
        after: 3,
        units: 'unknown',
      },
      {
        domain: 'structure',
        kind: 'added',
        elementId: 'z',
        property: '/items/1',
        after: { id: 'z', w: 4 },
      },
      {
        domain: 'structure',
        kind: 'property',
        elementId: '',
        property: '/title',
        before: 'a',
        after: 'b',
      },
    ]);
    expect(
      diff.diff({ l: [{ id: 'a' }, { id: 'b' }] }, { l: [{ id: 'b' }, { id: 'a' }] }).changes,
    ).toEqual([
      {
        domain: 'structure',
        kind: 'order',
        elementId: '',
        property: '/l',
        before: ['a', 'b'],
        after: ['b', 'a'],
      },
    ]);
    // IDs are compared one by one (no joined string)
    expect(
      diff.diff({ l: [{ id: 'a' }, { id: 'a\na' }] }, { l: [{ id: 'a\na' }, { id: 'a' }] }).changes,
    ).toHaveLength(1);
    // A member set to null is a change, not "absent both times"
    expect(diff.diff({ p: null }, {}).changes).toHaveLength(1);
    expect(diff.has(before, 'y')).toBe(true);
    expect(diff.has(before, 'z')).toBe(false);
  });
  it('lets reviewProposedCommands give a ready review for any kind', () => {
    const review = reviewProposedCommands(
      { content: { n: 1 }, base: { artifactId: 'a' } },
      { id: 'p', summary: 's', commands: [{ type: 't', label: 't', apply: () => ({ n: 2 }) }] },
      diff,
    );
    expect(review).toMatchObject({ status: 'ready', domain: 'structure' });
  });
});
