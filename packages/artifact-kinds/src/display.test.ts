import { describe, expect, it } from 'vitest';
import type { ProposalDiffAdapter, SemanticChange } from '@editor-platform/editor-core';
import { registerKind, defineKind } from './index';
import {
  DISPLAY_CONTRACT,
  displayConformanceReport,
  displayOf,
  displayProblems,
  formatChangeSummary,
  summarizeChange,
  summarizeChanges,
  type KindDisplay,
} from './display';

type Deck = { slides: { id: string; title: string; elements?: { id: string; text: string }[] }[] };
const deckKind = (display?: KindDisplay) => ({
  kind: 'deck',
  validate: (c: unknown): c is Deck => !!c,
  ...(display ? { display } : {}),
});
const slides: KindDisplay = {
  family: 'slide',
  units: [{ id: 'slide', label: { ja: '枚', en: 'slide' }, at: '/slides' }],
};
const before: Deck = {
  slides: [
    { id: 's1', title: 'A', elements: [{ id: 'e1', text: 'x' }] },
    { id: 's2', title: 'B' },
    { id: 's3', title: 'C' },
  ],
};
const after: Deck = {
  slides: [
    {
      id: 's1',
      title: 'A',
      elements: [
        { id: 'e1', text: 'changed' },
        { id: 'e2', text: 'new' },
      ],
    },
    { id: 's3', title: 'C' },
    { id: 's4', title: 'D' },
    { id: 's5', title: 'E' },
  ],
};

describe('deliverable display: summary of a change in the kind units', () => {
  it('counts members of a structural collection: added, changed (anything inside), removed', () => {
    const s = summarizeChange(deckKind(slides), before, after);
    expect(s.contract).toBe(DISPLAY_CONTRACT);
    expect(s.basis).toBe('structure');
    expect(s.units).toEqual([
      expect.objectContaining({ unit: 'slide', added: 2, changed: 1, removed: 1 }),
    ]);
    expect(formatChangeSummary(s)).toBe('2枚を追加・1枚を修正・1枚を削除');
    expect(formatChangeSummary(s, 'en')).toBe('2 slides added, 1 slide changed, 1 slide removed');
  });

  it('the longest matching collection wins, so nested members can be counted apart', () => {
    const nested: KindDisplay = {
      family: 'slide',
      units: [
        ...slides.units!,
        { id: 'element', label: { ja: '要素', en: 'element' }, at: '/slides/*/elements' },
      ],
    };
    expect(() => displayProblems(nested)).not.toThrow();
    expect(displayProblems(nested)).toEqual(['unit id "element" is empty or shared']);
    const fixed: KindDisplay = {
      ...nested,
      units: [
        slides.units![0],
        { id: 'shape', label: { ja: '図形', en: 'shape' }, at: '/slides/*/elements' },
      ],
    };
    const s = summarizeChange(deckKind(fixed), before, after);
    expect(formatChangeSummary(s)).toBe('2枚を追加・1枚を削除・1図形を追加・1図形を修正');
  });

  it('without a display every change still counts (elements, settings), nothing is dropped', () => {
    const s = summarizeChange(
      deckKind(),
      { title: 'a', slides: [] } as unknown as Deck,
      {
        title: 'b',
        slides: [{ id: 's1', title: 'A' }],
      } as unknown as Deck,
    );
    expect(s.units.map((u) => [u.unit, u.added, u.changed, u.removed])).toEqual([
      ['element', 1, 0, 0],
      ['setting', 0, 1, 0],
    ]);
    expect(displayOf(deckKind())).toEqual({
      family: 'other',
      iconName: 'other',
      units: [],
      preview: { capability: 'none' },
    });
  });

  it('an added property inside a member does not count the member as added', () => {
    const s = summarizeChange(
      deckKind(),
      { slides: [{ id: 's1', title: 'A' }] },
      { slides: [{ id: 's1', title: 'A', note: 'n' } as never] },
    );
    expect(s.units).toEqual([expect.objectContaining({ unit: 'element', added: 0, changed: 1 })]);
  });

  it('a domain diff is counted by unitOf and elementId; an order change is reported apart', () => {
    const changes: SemanticChange[] = [
      { domain: 'rows', kind: 'added', elementId: 'r1', elementLabel: 'Row 1', property: 'record' },
      { domain: 'rows', kind: 'field', elementId: 'r2', property: 'price' },
      { domain: 'rows', kind: 'field', elementId: 'r2', property: 'name' },
      { domain: 'rows', kind: 'removed', elementId: 'c1', property: 'column' },
      { domain: 'rows', kind: 'property', elementId: '', property: 'title' },
      { domain: 'rows', kind: 'order', elementId: '', property: 'rows' },
    ];
    const display: KindDisplay = {
      family: 'sheet',
      units: [
        { id: 'row', label: { ja: '行', en: 'row' } },
        { id: 'column', label: { ja: '列', en: 'column' } },
      ],
      unitOf: (c) => (c.property === 'column' ? 'column' : 'row'),
    };
    const s = summarizeChanges({ kind: 'data', display }, 'rows', changes);
    expect(formatChangeSummary(s)).toBe('1行を追加・1行を修正・1列を削除・1設定を修正・並びを変更');
    expect(s.units[0].labels).toEqual(['Row 1']);
    expect(s.changes).toBe(6);
  });

  it('rejects an invalid declaration when the kind is registered', () => {
    const base = {
      kind: 'x',
      area: 'office' as const,
      label: 'X',
      icon: 'X',
      description: '',
      creatable: false,
      create: () => ({ name: 'x', content: {} }),
      validate: (c: unknown): c is object => !!c,
    };
    expect(() =>
      registerKind(defineKind({ ...base, display: { family: 'nope' as never } })),
    ).toThrow(/display: unknown family/);
    expect(() =>
      registerKind(
        defineKind({
          ...base,
          display: { family: 'data', units: [{ id: 'a', label: { ja: '', en: 'a' } }] },
        }),
      ),
    ).toThrow(/ja and en labels/);
    const ok = registerKind(defineKind({ ...base, display: slides }));
    expect(Object.isFrozen(ok.display)).toBe(true);
    expect(Object.isFrozen(ok.display!.units![0].label)).toBe(true);
  });

  it('the conformance check fails a summary that would drop or double count a change', () => {
    const report = displayConformanceReport(deckKind(slides), { before, after });
    expect(report.rules).toEqual({
      declaration: 'pass',
      counted: 'pass',
      deterministic: 'pass',
      'no-change': 'pass',
    });
    expect(
      displayConformanceReport(deckKind(slides), { before, after: before }).rules.counted,
    ).toBe('fail');
    // A review diff that reports a change for unchanged content is caught.
    const noisy: ProposalDiffAdapter<Deck> = {
      domain: 'noisy',
      has: () => true,
      diff: () => ({
        changes: [{ domain: 'noisy', kind: 'text', elementId: 'x', property: 'text' }],
        view: [],
        fallback: [],
      }),
    };
    const kind = {
      ...deckKind(slides),
      operations: { declarations: [], adapter: {} as never, review: noisy },
    };
    expect(displayConformanceReport(kind, { before, after }).rules['no-change']).toBe('fail');
  });
});

describe('deliverable display: entries beside members', () => {
  it('a layout entry counts for the member it lays out (sameMembersAs), not as a member of its own', () => {
    type G = {
      nodes: { id: string; label: string }[];
      presentation: { nodes: Record<string, { x: number }> };
    };
    const display: KindDisplay = {
      family: 'diagram',
      units: [
        { id: 'node', label: { ja: 'ノード', en: 'node' }, at: '/nodes' },
        {
          id: 'node-layout',
          label: { ja: '配置', en: 'layout' },
          at: '/presentation/nodes',
          sameMembersAs: 'node',
        },
      ],
    };
    expect(displayProblems(display)).toEqual([]);
    const kind = { kind: 'g', validate: (c: unknown): c is G => !!c, display };
    const a: G = { nodes: [{ id: 'n1', label: 'A' }], presentation: { nodes: { n1: { x: 0 } } } };
    const added: G = {
      nodes: [...a.nodes, { id: 'n2', label: 'B' }],
      presentation: { nodes: { n1: { x: 0 }, n2: { x: 5 } } },
    };
    expect(formatChangeSummary(summarizeChange(kind, a, added))).toBe('1ノードを追加');
    const moved: G = { ...a, presentation: { nodes: { n1: { x: 9 } } } };
    expect(formatChangeSummary(summarizeChange(kind, a, moved))).toBe('1ノードを修正');
    expect(
      displayProblems({ ...display, units: [{ ...display.units![1], sameMembersAs: 'missing' }] }),
    ).toEqual([expect.stringContaining('sameMembersAs')]);
  });
});

describe('deliverable display: member IDs from object keys and changes listed apart', () => {
  it('an object key that looks like an encoded array member keeps its own identity', () => {
    type G = { nodes: { id: string }[]; presentation: { nodes: Record<string, { x: number }> } };
    const display: KindDisplay = {
      family: 'diagram',
      units: [
        { id: 'node', label: { ja: 'ノード', en: 'node' }, at: '/nodes' },
        {
          id: 'node-layout',
          label: { ja: '配置', en: 'layout' },
          at: '/presentation/nodes',
          sameMembersAs: 'node',
        },
      ],
    };
    const kind = { kind: 'g', validate: (c: unknown): c is G => !!c, display };
    const before: G = {
      nodes: [{ id: 'x' }, { id: '["x"]' }],
      presentation: { nodes: { x: { x: 0 }, '["x"]': { x: 0 } } },
    };
    const after: G = {
      ...before,
      presentation: { nodes: { x: { x: 1 }, '["x"]': { x: 1 } } },
    };
    expect(formatChangeSummary(summarizeChange(kind, before, after))).toBe('2ノードを修正');
  });

  it('display-setting changes and raw fallback changes are shown, never dropped as no change', () => {
    const apart: ProposalDiffAdapter<Deck> = {
      domain: 'apart',
      has: () => true,
      diff: () => ({
        changes: [],
        view: [{ domain: 'apart', kind: 'property', elementId: '', property: 'zoom' }],
        fallback: [
          { path: 'a', reason: 'unsupported' },
          { path: 'b', reason: 'unsupported' },
        ],
      }),
    };
    const kind = {
      ...deckKind(slides),
      operations: { declarations: [], adapter: {} as never, review: apart },
    };
    const s = summarizeChange(kind, before, after);
    expect(s.units).toEqual([]);
    expect(s.unlisted).toBe(2);
    expect(s.viewChanged).toBe(true);
    expect(formatChangeSummary(s)).toBe('ほかに2件の変更・表示の設定を変更');
    expect(formatChangeSummary(s, 'en')).toBe('2 other changes, view settings changed');
    const report = displayConformanceReport(kind, { before, after });
    expect(report.rules.counted).toBe('pass');
    expect(report.rules['no-change']).toBe('fail');
  });
});

describe('deliverable display: members with the same ID under different parents', () => {
  type N = { groups: { id: string; items: { id: string; value: number }[] }[] };
  const before: N = {
    groups: [
      { id: 'A', items: [{ id: 'same', value: 1 }] },
      { id: 'B', items: [{ id: 'same', value: 1 }] },
    ],
  };
  const after: N = {
    groups: [
      { id: 'A', items: [{ id: 'same', value: 2 }] },
      { id: 'B', items: [{ id: 'same', value: 2 }] },
    ],
  };
  // Expected values are written out, not computed with the summary's own way of telling members apart.
  it('are counted apart in a declared nested unit', () => {
    const display: KindDisplay = {
      family: 'data',
      units: [{ id: 'item', label: { ja: '項目', en: 'item' }, at: '/groups/*/items' }],
    };
    const kind = { kind: 'n', validate: (c: unknown): c is N => !!c, display };
    const s = summarizeChange(kind, before, after);
    expect(s.units).toEqual([expect.objectContaining({ unit: 'item', changed: 2 })]);
    expect(formatChangeSummary(s)).toBe('2項目を修正');
    // Two changes of the same member still count once.
    const twice: N = structuredClone(after);
    (twice.groups[0].items[0] as { note?: string }).note = 'x';
    expect(formatChangeSummary(summarizeChange(kind, before, twice))).toBe('2項目を修正');
  });

  it('are counted apart without units (shared element unit)', () => {
    const kind = { kind: 'n', validate: (c: unknown): c is N => !!c };
    expect(formatChangeSummary(summarizeChange(kind, before, after))).toBe('2要素を修正');
  });

  it('the conformance check counts the two changes, not one', () => {
    const kind = { kind: 'n', validate: (c: unknown): c is N => !!c };
    const report = displayConformanceReport(kind, { before, after });
    expect(report.rules.counted).toBe('pass');
    const s = summarizeChange(kind, before, after);
    expect(s.units.reduce((n, u) => n + u.changed, 0)).toBe(2);
  });

  it('a layout beside members must point at a unit with one collection', () => {
    expect(
      displayProblems({
        family: 'diagram',
        units: [
          { id: 'item', label: { ja: '項目', en: 'item' }, at: '/groups/*/items' },
          {
            id: 'item-layout',
            label: { ja: '配置', en: 'layout' },
            at: '/layout',
            sameMembersAs: 'item',
          },
        ],
      }),
    ).toEqual(['unit item-layout: sameMembersAs needs a unit whose at names one collection']);
  });
});

describe('deliverable display: same IDs under object keys', () => {
  it('objects with the same ID under different keys are counted apart', () => {
    type O = { groups: Record<string, { id: string; value: number }> };
    const kind = { kind: 'o', validate: (c: unknown): c is O => !!c };
    const before: O = { groups: { A: { id: 'same', value: 1 }, B: { id: 'same', value: 1 } } };
    const after: O = { groups: { A: { id: 'same', value: 2 }, B: { id: 'same', value: 2 } } };
    expect(formatChangeSummary(summarizeChange(kind, before, after))).toBe('2要素を修正');
  });
});
