import { describe, expect, it } from 'vitest';
import type { ProposalDiffAdapter, SemanticChange } from '@editor-platform/editor-core';
import { registerKind, defineKind } from './index';
import {
  DISPLAY_CONTRACT,
  displayConformanceReport,
  kindDisplayConformanceReport,
  displayOf,
  displayProblems,
  formatChangeSummary,
  summarizeChange,
  summarizeChanges,
  summarizeDiff,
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
    // The preview input names are copied: changing the caller's array changes nothing.
    const names = ['font'];
    const withInputs = registerKind(
      defineKind({
        ...base,
        display: {
          family: 'design',
          preview: { capability: 'image', inputs: names, image: () => '' },
        },
      }),
    );
    names.push('secret');
    expect(withInputs.display!.preview!.inputs).toEqual(['font']);
    expect(Object.isFrozen(withInputs.display!.preview!.inputs)).toBe(true);
  });

  it('the conformance check fails a summary that would drop or double count a change', () => {
    const report = displayConformanceReport(deckKind(slides), { before, after });
    expect(report.rules).toEqual({
      declaration: 'pass',
      counted: 'pass',
      deterministic: 'pass',
      'no-change': 'pass',
      units: 'pass',
    });
    expect(report.units).toEqual({ slide: 'pass' });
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

describe('deliverable display: collections and kinds with their own review diff', () => {
  it('a collection added whole (absent before) counts each of its members as added', () => {
    type W = { phases: { id: string }[]; gates?: { name: string }[] };
    const display: KindDisplay = {
      family: 'diagram',
      units: [
        { id: 'phase', label: { ja: 'フェーズ', en: 'phase' }, at: '/phases' },
        { id: 'gate', label: { ja: 'ゲート', en: 'gate' }, at: '/gates' },
      ],
    };
    const kind = { kind: 'w', validate: (c: unknown): c is W => !!c, display };
    const s = summarizeChange<W>(
      kind,
      { phases: [{ id: 'a' }] },
      { phases: [{ id: 'a' }], gates: [{ name: 'x' }, { name: 'y' }] },
    );
    expect(formatChangeSummary(s)).toBe('2ゲートを追加');
  });

  it('a change of a kind diff is counted in the unit whose collection holds that ID', () => {
    type P = { lanes: { id: string }[]; steps: { id: string; title: string }[] };
    const entries: ProposalDiffAdapter<P> = {
      domain: 'process',
      has: () => true,
      diff: (a, b) => ({
        changes: [
          ...b.steps
            .filter((x) => !a.steps.some((y) => y.id === x.id))
            .map((x) => ({
              domain: 'process',
              kind: 'added' as const,
              elementId: x.id,
              property: 'step',
            })),
          ...a.steps
            .filter((x) => !b.steps.some((y) => y.id === x.id))
            .map((x) => ({
              domain: 'process',
              kind: 'removed' as const,
              elementId: x.id,
              property: 'step',
            })),
          ...b.steps
            .filter((x) => a.steps.some((y) => y.id === x.id && y.title !== x.title))
            .map((x) => ({
              domain: 'process',
              kind: 'text' as const,
              elementId: x.id,
              property: 'title',
            })),
        ],
        view: [],
        fallback: [],
      }),
    };
    const display: KindDisplay = {
      family: 'diagram',
      units: [
        { id: 'lane', label: { ja: 'レーン', en: 'lane' }, at: '/lanes' },
        { id: 'step', label: { ja: '工程', en: 'step' }, at: '/steps' },
      ],
    };
    const kind = {
      kind: 'p',
      validate: (c: unknown): c is P => !!c,
      display,
      operations: { declarations: [], adapter: {} as never, review: entries },
    };
    const a: P = { lanes: [], steps: [{ id: 's1', title: 'A' }] };
    const b: P = { lanes: [], steps: [{ id: 's2', title: 'B' }] };
    expect(formatChangeSummary(summarizeChange(kind, a, b))).toBe('1工程を追加・1工程を削除');
    // Without the contents a Host still gets a summary, counted as elements.
    const changes = entries.diff(a, b).changes;
    expect(formatChangeSummary(summarizeChanges(kind, 'process', changes))).toBe(
      '1要素を追加・1要素を削除',
    );
    const report = displayConformanceReport(kind, undefined, a);
    // No lane to copy in this content: that unit is not checked (never counted as passing).
    expect(report.units).toEqual({ lane: 'not-run', step: 'pass' });
    expect(report.rules.units).toBe('pass');
  });

  it('the unit check fails a unit whose added or removed member is counted elsewhere', () => {
    const wrong: KindDisplay = {
      family: 'slide',
      units: [...slides.units!, { id: 'page', label: { ja: 'ページ', en: 'page' } }],
      unitOf: (c) => (c.property.startsWith('/slides') ? 'page' : undefined),
    };
    const report = displayConformanceReport(deckKind(wrong), undefined, before);
    expect(report.units).toEqual({ slide: 'fail' });
    expect(report.rules.units).toBe('fail');
    expect(report.rules.counted).toBe('not-run');
  });
});

describe('deliverable display: changes a review diff lists apart', () => {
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
    // The same diff for an unchanged content is caught as a change.
    expect(report.rules['no-change']).toBe('fail');
  });

  it('a keyed collection (an object by member ID) counts and checks its members', () => {
    type M = { nodes: Record<string, { label: string }> };
    const display: KindDisplay = {
      family: 'diagram',
      units: [{ id: 'node', label: { ja: 'ノード', en: 'node' }, at: '/nodes' }],
    };
    const kind = { kind: 'm', validate: (c: unknown): c is M => !!c, display };
    const a: M = { nodes: { n1: { label: 'A' } } };
    const b: M = { nodes: { n2: { label: 'B' } } };
    expect(formatChangeSummary(summarizeChange(kind, a, b))).toBe('1ノードを追加・1ノードを削除');
    expect(displayConformanceReport(kind, undefined, a).units).toEqual({ node: 'pass' });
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
});

describe('deliverable display: whole members only when the member itself is added', () => {
  it('a property added to a member chosen by unitOf changes it, not adds it', () => {
    type F = { id: string; name: string; originalData?: string };
    const display: KindDisplay = {
      family: 'other',
      units: [{ id: 'file', label: { ja: 'ファイル', en: 'file' } }],
      unitOf: () => 'file',
    };
    const kind = { kind: 'f', validate: (c: unknown): c is F => !!c, display };
    const before: F = { id: 'f1', name: 'a.txt' };
    const after: F = { ...before, originalData: 'x' };
    expect(formatChangeSummary(summarizeChange(kind, before, after))).toBe('1ファイルを修正');
    expect(formatChangeSummary(summarizeChange(kind, after, before))).toBe('1ファイルを修正');
  });

  it('a container added or removed with collections inside counts their members', () => {
    type S = {
      tasks: { id: string }[];
      site?: { boundary: number[]; earthworks: { id: string }[]; cranes: { id: string }[] };
    };
    const display: KindDisplay = {
      family: 'bim',
      units: [
        { id: 'task', label: { ja: '作業', en: 'task' }, at: '/tasks' },
        { id: 'earthwork', label: { ja: '土工', en: 'earthwork' }, at: '/site/earthworks' },
        { id: 'crane', label: { ja: 'クレーン', en: 'crane' }, at: '/site/cranes' },
      ],
    };
    const kind = { kind: 's', validate: (c: unknown): c is S => !!c, display };
    const before: S = { tasks: [] };
    const after: S = {
      tasks: [],
      site: { boundary: [0], earthworks: [{ id: 'e1' }], cranes: [{ id: 'c1' }, { id: 'c2' }] },
    };
    expect(formatChangeSummary(summarizeChange(kind, before, after))).toBe(
      '1土工を追加・2クレーンを追加',
    );
    expect(formatChangeSummary(summarizeChange(kind, after, before))).toBe(
      '1土工を削除・2クレーンを削除',
    );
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

describe('deliverable display: the unit check runs only on contents the kind accepts', () => {
  type R = { rows: { id: string; code: string; name: string }[] };
  const valid = (c: unknown): c is R => {
    const rows = (c as R).rows;
    return new Set(rows.map((r) => r.code)).size === rows.length;
  };
  const content: R = { rows: [{ id: 'r1', code: 'A', name: 'one' }] };
  const unit = { id: 'row', label: { ja: '行', en: 'row' }, at: '/rows' };

  it('a copy that breaks a uniqueness rule is not run, never passed', () => {
    const kind = {
      kind: 'r',
      validate: valid,
      display: { family: 'data', units: [unit] } as KindDisplay,
    };
    const report = displayConformanceReport(kind, undefined, content);
    expect(report.unitChecks.row).toMatchObject({
      added: 'not-run',
      changed: 'pass',
      removed: 'pass',
    });
    expect(report.unitChecks.row.notes).toEqual(['added: no generated content the kind accepts']);
    expect(report.units.row).toBe('not-run');
  });

  it('a kind declares how to make a valid new member', () => {
    const display: KindDisplay = {
      family: 'data',
      units: [{ ...unit, sampleMember: (copy, id) => ({ ...(copy as object), code: id }) }],
    };
    const report = displayConformanceReport(
      { kind: 'r', validate: valid, display },
      undefined,
      content,
    );
    expect(report.units.row).toBe('pass');
  });

  it('the declared new-member function survives registering the kind', () => {
    const registered = registerKind(
      defineKind<R>({
        kind: 'r',
        area: 'office',
        label: 'R',
        icon: 'R',
        description: '',
        creatable: false,
        create: () => ({ name: 'r', content }),
        validate: valid,
        display: {
          family: 'data',
          units: [{ ...unit, sampleMember: (copy, id) => ({ ...(copy as object), code: id }) }],
        },
      }),
    );
    expect(typeof registered.display!.units![0].sampleMember).toBe('function');
    expect(displayConformanceReport(registered, undefined, content).units.row).toBe('pass');
  });

  it('a check fails when something else is added or removed too', () => {
    // A review diff that also reports a phantom member of another unit whenever rows change.
    const noisy: ProposalDiffAdapter<R> = {
      domain: 'noisy',
      has: () => true,
      diff: (a, b) => ({
        changes:
          a.rows.length === b.rows.length
            ? JSON.stringify(a) === JSON.stringify(b)
              ? []
              : [{ domain: 'noisy', kind: 'text', elementId: b.rows.at(-1)!.id, property: 'name' }]
            : [
                {
                  domain: 'noisy',
                  kind: a.rows.length < b.rows.length ? 'added' : 'removed',
                  elementId: 'x',
                  property: 'row',
                },
                { domain: 'noisy', kind: 'added', elementId: 'ghost', property: 'note' },
              ],
        view: [],
        fallback: [],
      }),
    };
    const display: KindDisplay = {
      family: 'data',
      units: [
        { ...unit, sampleMember: (copy, id) => ({ ...(copy as object), code: id }) },
        { id: 'note', label: { ja: '注記', en: 'note' } },
      ],
      unitOf: (c) => (c.property === 'note' ? 'note' : 'row'),
    };
    const kind = {
      kind: 'r',
      validate: valid,
      display,
      operations: { declarations: [], adapter: {} as never, review: noisy },
    };
    const report = displayConformanceReport(kind, undefined, content);
    expect(report.unitChecks.row).toMatchObject({
      added: 'fail',
      changed: 'pass',
      removed: 'fail',
    });
    expect(report.units.row).toBe('fail');
  });
});

describe('deliverable display: unit check samples that keep the content valid', () => {
  type G = {
    nodes: { id: string; name: string }[];
    edges: { id: string; from: string; to: string }[];
  };
  // Every edge must point at existing nodes, so removing a node with edges is not accepted.
  const valid = (c: unknown): c is G => {
    const g = c as G;
    const ids = new Set(g.nodes.map((n) => n.id));
    return g.edges.every((e) => ids.has(e.from) && ids.has(e.to));
  };
  const content: G = {
    nodes: [
      { id: 'a', name: 'A' },
      { id: 'b', name: 'B' },
    ],
    edges: [{ id: 'e', from: 'a', to: 'b' }],
  };
  const display: KindDisplay = {
    family: 'diagram',
    units: [
      { id: 'node', label: { ja: 'ノード', en: 'node' }, at: '/nodes' },
      { id: 'edge', label: { ja: '線', en: 'edge' }, at: '/edges' },
    ],
  };
  it('a member others refer to is not removed; the added copy is removed again instead', () => {
    const report = displayConformanceReport(
      { kind: 'g', validate: valid, display },
      undefined,
      content,
    );
    expect(report.unitChecks.node).toMatchObject({
      added: 'pass',
      changed: 'pass',
      removed: 'pass',
    });
    // An edge has only references to change: that check cannot run, so the unit is not passed.
    expect(report.unitChecks.edge).toMatchObject({
      added: 'pass',
      changed: 'not-run',
      removed: 'pass',
    });
    expect(report.units).toEqual({ node: 'pass', edge: 'not-run' });
  });

  it('members of collections inside the member come and go with it', () => {
    type V = { variants: { id: string; title: string; lanes: { id: string }[] }[] };
    const nested: KindDisplay = {
      family: 'diagram',
      units: [
        { id: 'variant', label: { ja: '案', en: 'variant' }, at: '/variants' },
        { id: 'lane', label: { ja: 'レーン', en: 'lane' }, at: '/variants/*/lanes' },
      ],
    };
    const v: V = { variants: [{ id: 'v1', title: 'A', lanes: [{ id: 'l1' }] }] };
    const report = displayConformanceReport(
      { kind: 'v', validate: (c: unknown): c is V => !!c, display: nested },
      undefined,
      v,
    );
    expect(report.unitChecks.variant).toMatchObject({ added: 'pass', removed: 'pass' });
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

describe('counting cost', () => {
  it('counts a large diff over large contents with one index per count, not a scan per change', () => {
    const display = {
      family: 'document' as const,
      units: [{ id: 'item', label: { ja: '項目', en: 'item' }, at: '/items' }],
    };
    const items = (n: number, tag: string) =>
      Array.from({ length: n }, (_, i) => ({ id: `item-${i}`, title: `${tag} ${i}` }));
    const contents = {
      before: { items: items(18_000, 'b') },
      after: { items: items(18_000, 'a') },
    };
    const named = (prefix: string, n: number): SemanticChange[] =>
      Array.from({ length: n }, (_, i) => ({
        domain: 'x',
        kind: 'text',
        elementId: `${prefix}-${i}`,
        property: 'title',
      }));
    const started = Date.now();
    const missing = summarizeDiff(
      { kind: 'x', display },
      'x',
      {
        changes: named('missing', 4_500),
        view: [],
        fallback: [],
      },
      contents,
    );
    const real = summarizeDiff(
      { kind: 'x', display },
      'x',
      {
        changes: named('item', 10_000),
        view: [],
        fallback: [],
      },
      contents,
    );
    // A scan per change took about 10 s here; with the index it is tens of milliseconds.
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(missing.units).toMatchObject([{ unit: 'element', changed: 4_500 }]);
    expect(real.units).toMatchObject([{ unit: 'item', changed: 10_000 }]);
  });
});

describe('deliverable display: sample changes, companions and unit contents a kind declares', () => {
  // A tree: every node but the root has exactly one parent, and node IDs are `n<number>`.
  type T = { rootId: string; nodes: Record<string, { id: string; text: string; kids: string[] }> };
  const tree = (c: unknown): c is T => {
    const t = c as T;
    const ids = Object.keys(t.nodes);
    const parents = new Map(ids.map((id) => [id, 0]));
    for (const n of Object.values(t.nodes))
      for (const k of n.kids) parents.set(k, (parents.get(k) ?? 99) + 1);
    return (
      ids.every((id) => /^n\d+$/.test(id) && t.nodes[id].id === id) &&
      [...parents].every(([id, n]) => n === (id === t.rootId ? 0 : 1))
    );
  };
  const content: T = {
    rootId: 'n1',
    nodes: {
      n1: { id: 'n1', text: 'root', kids: ['n2'] },
      n2: { id: 'n2', text: 'leaf', kids: [] },
    },
  };
  // A new node gets an ID of the tree's form and hangs under the root.
  const hang = (copy: unknown, _id: string, whole: unknown) => {
    const t = whole as T;
    let n = 1;
    while (t.nodes[`n${n}`]) n++;
    t.nodes[t.rootId].kids.push(`n${n}`);
    return { ...(copy as object), id: `n${n}`, kids: [] };
  };
  const nodeUnit = { id: 'node', label: { ja: 'ノード', en: 'node' }, at: '/nodes' };
  const report = (units: KindDisplay['units']) =>
    displayConformanceReport(
      { kind: 't', validate: tree, display: { family: 'diagram', units } },
      undefined,
      content,
    );

  it('a new member that always changes its parent passes only with that companion declared', () => {
    // Without a way to make a valid new node, adding is not run.
    expect(report([nodeUnit]).unitChecks.node).toMatchObject({ added: 'not-run' });
    // The new node is valid, but its parent changes too: 1 added and 1 changed is not "1 added".
    expect(report([{ ...nodeUnit, sampleMember: hang }]).unitChecks.node).toMatchObject({
      added: 'fail',
      changed: 'pass',
      removed: 'fail',
    });
    const declared = report([
      { ...nodeUnit, sampleMember: hang, companions: [{ unit: 'node', changed: 1 }] },
    ]);
    expect(declared.unitChecks.node).toMatchObject({
      added: 'pass',
      changed: 'pass',
      removed: 'pass',
    });
    expect(declared.units.node).toBe('pass');
    // A companion count that does not happen fails.
    expect(
      report([{ ...nodeUnit, sampleMember: hang, companions: [{ unit: 'node', changed: 2 }] }])
        .units.node,
    ).toBe('fail');
  });

  it('a member with only references to change is checked with the change the kind declares', () => {
    type L = { rows: { id: string; to: string; style: 'solid' | 'dashed' }[] };
    const valid = (c: unknown): c is L =>
      (c as L).rows.every((r) => r.to === 'x' && ['solid', 'dashed'].includes(r.style));
    const rows: L = { rows: [{ id: 'a', to: 'x', style: 'solid' }] };
    const unit = { id: 'row', label: { ja: '行', en: 'row' }, at: '/rows' };
    const check = (u: NonNullable<KindDisplay['units']>[number]) =>
      displayConformanceReport(
        { kind: 'l', validate: valid, display: { family: 'data', units: [u] } },
        undefined,
        rows,
      ).unitChecks.row;
    expect(check(unit).changed).toBe('not-run');
    const restyle = (copy: unknown) => ({ ...(copy as object), style: 'dashed' });
    expect(check({ ...unit, sampleChange: restyle })).toMatchObject({
      added: 'pass',
      changed: 'pass',
      removed: 'pass',
    });
    // A declared change the kind does not accept is still not run, never passed.
    expect(
      check({ ...unit, sampleChange: (c) => ({ ...(c as object), style: 'wavy' }) }),
    ).toMatchObject({ changed: 'not-run' });
  });

  it('a unit the sample leaves empty is checked on the unit content', async () => {
    type E = { items: { id: string; name: string }[]; notes: { id: string; text: string }[] };
    const empty: E = { items: [{ id: 'i', name: 'item' }], notes: [] };
    const withNotes: E = { ...empty, notes: [{ id: 'n', text: 'note' }] };
    const display: KindDisplay = {
      family: 'data',
      units: [
        { id: 'item', label: { ja: '項目', en: 'item' }, at: '/items' },
        { id: 'note', label: { ja: '注記', en: 'note' }, at: '/notes' },
      ],
    };
    const kind = { kind: 'e', validate: (c: unknown): c is E => !!c, display };
    expect(displayConformanceReport(kind, undefined, empty).unitChecks.note.notes).toEqual([
      'no member to copy',
    ]);
    expect(displayConformanceReport(kind, undefined, empty, [withNotes]).units).toEqual({
      item: 'pass',
      note: 'pass',
    });
    // A unit content the kind does not accept is not used.
    const strict = { ...kind, validate: (c: unknown): c is E => (c as E).notes.length === 0 };
    expect(displayConformanceReport(strict, undefined, empty, [withNotes]).units.note).toBe(
      'not-run',
    );
    // The kind's conformance declares it (possibly made asynchronously).
    const declared = await kindDisplayConformanceReport({
      ...kind,
      operations: {
        declarations: [],
        adapter: {} as never,
        conformance: {
          content: () => structuredClone(empty),
          unitContent: async () => structuredClone(withNotes),
          outside: { exempt: 'test' },
        },
      },
    });
    expect(declared.units).toEqual({ item: 'pass', note: 'pass' });
  });

  it('registering a kind keeps its sample functions and companions', () => {
    const registered = registerKind(
      defineKind<T>({
        kind: 't',
        area: 'office',
        label: 'T',
        icon: 'T',
        description: '',
        creatable: false,
        create: () => ({ name: 't', content }),
        validate: tree,
        display: {
          family: 'diagram',
          units: [
            {
              ...nodeUnit,
              sampleMember: hang,
              sampleChange: (c) => ({ ...(c as object), text: 'renamed' }),
              companions: [{ unit: 'node', changed: 1 }],
            },
          ],
        },
      }),
    );
    const unit = registered.display!.units![0];
    expect(typeof unit.sampleChange).toBe('function');
    expect(unit.companions).toEqual([{ unit: 'node', changed: 1 }]);
    expect(displayConformanceReport(registered, undefined, content).units.node).toBe('pass');
  });

  it('a companion must name a unit with members and a count', () => {
    expect(
      displayProblems({
        family: 'diagram',
        units: [
          { ...nodeUnit, companions: [{ unit: 'missing', added: 1 }] },
          {
            id: 'edge',
            label: { ja: '線', en: 'edge' },
            at: '/edges',
            companions: [{ unit: 'node' }],
          },
        ],
      }),
    ).toEqual([
      'unit node: companion missing is not a unit with at',
      'unit edge: companion node needs whole counts above zero',
    ]);
  });
});
