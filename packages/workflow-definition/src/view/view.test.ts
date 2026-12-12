import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { clone } from '@editor-platform/artifact-core';
import { GraphBinding } from '@editor-platform/structured-graph/model';
import { createOwdGraphAdapter, type OwdDefinition } from '../model';
import { owdCheck, sampleDefinition } from '../model/fixtures';
import {
  WorkflowDefinitionSurface,
  type WorkflowDefinitionProposal,
  type WorkflowDefinitionTab,
  type WorkflowMindmapConnection,
} from './index';
import { WorkflowContext } from './context';
import { OutlineEditor } from './outline';

function render(
  tab: WorkflowDefinitionTab,
  options: {
    definition?: OwdDefinition;
    readOnly?: boolean;
    checked?: boolean;
    baseline?: OwdDefinition;
    mindmap?: WorkflowMindmapConnection;
    proposal?: WorkflowDefinitionProposal;
  } = {},
) {
  const source = options.definition ?? sampleDefinition();
  const binding = new GraphBinding<OwdDefinition>({
    adapter: createOwdGraphAdapter({ check: options.checked === false ? undefined : owdCheck }),
    sourceId: 'definition',
    read: () => ({ content: source, revision: '1', readOnly: !!options.readOnly }),
    execute: () => undefined,
  });
  return renderToStaticMarkup(
    createElement(WorkflowDefinitionSurface, {
      binding,
      revision: '1',
      check: options.checked === false ? undefined : owdCheck,
      baseline: options.baseline,
      initialTab: tab,
      mindmap: options.mindmap,
      proposal: options.proposal,
    }),
  );
}

describe('the workflow definition Surface', () => {
  it('lists every phase, deliverable, acceptance and role', () => {
    const html = render('lists');
    const d = sampleDefinition();
    for (const p of d.phases) expect(html).toContain(p.name);
    for (const x of d.deliverables) expect(html).toContain(x.name);
    for (const a of d.acceptance) expect(html).toContain(a.id);
    expect(html).toContain('リーダー');
  });
  it('draws the matrices with their pairs', () => {
    const html = render('matrix');
    expect(html).toContain('req-cites-fact');
    expect(html).toContain('fact-covered');
    for (const p of sampleDefinition().phases) expect(html).toContain(`>${p.id}</th>`);
  });
  it('shows the definition fields and the read-only gates', () => {
    const html = render('info');
    expect(html).toContain('sample-plan');
    expect(html).toContain('npm run lint');
  });
  it('says in words when each read-only gate runs (OWD gate.when; omitted means both)', () => {
    const d = sampleDefinition();
    d.gates = [
      { name: '関連', run: 'a' },
      { name: '全体', run: 'b', when: 'integration' },
      { name: '下書き', run: 'c', when: 'work' },
      { name: '配備', run: 'd', when: 'deploy' },
    ];
    const html = render('info', { definition: d });
    expect(html).toMatch(/data-timing="both"[^>]*>関連：流す時点 作業中と取り込み時</);
    expect(html).toMatch(/data-timing="integration"[^>]*>全体：流す時点 取り込み時だけ</);
    expect(html).toMatch(/data-timing="work"[^>]*>下書き：流す時点 作業中だけ</);
    expect(html).toContain('配備：流す時点 不明な値 &quot;deploy&quot;');
    // Gates given only through placements show their timings too (no top-level gates).
    const placed = sampleDefinition();
    delete placed.gates;
    placed.placements = [
      { id: 'repo', name: 'リポジトリ', gates: [{ name: '全体', run: 'b', when: 'integration' }] },
    ];
    expect(render('info', { definition: placed })).toMatch(
      /data-timing="integration"[^>]*>repo：全体：流す時点 取り込み時だけ</,
    );
  });
  it('shows changes from the baseline', () => {
    const baseline = sampleDefinition();
    const d = clone(baseline);
    d.phases[0].name = '新しい名前';
    const html = render('changes', { definition: d, baseline });
    expect(html).toMatch(new RegExp(`変更</span><button[^>]*>工程 ${d.phases[0].id}<`));
    expect(render('changes', { baseline })).toContain('版から変わっていません');
    // Without a baseline there is no changes tab.
    expect(render('changes')).not.toContain('差分');
  });
  it('says when the Host gives no check, and shows structure problems', () => {
    // Without a check, the one diagnostic says the definition is not checked.
    expect(render('lists', { checked: false })).toContain('診断 1 件');
    expect(render('lists')).toContain('診断 0 件');
    const d = sampleDefinition();
    d.phases[1].after = ['gone'];
    expect(render('lists', { definition: d })).toMatch(/構造の問題 1/);
  });
  it('has no edit controls when read only', () => {
    const html = render('lists', { readOnly: true });
    expect(html).toContain('読み取り専用');
    expect(html).not.toMatch(/<button[^>]*>削除/);
    expect(html).not.toMatch(/aria-label="New element ID"(?![^>]*disabled)/);
  });
  it('shows Mind Map branches with their link state only when the Host connects one', () => {
    const mindmap: WorkflowMindmapConnection = {
      branches: [
        {
          nodeId: 'a',
          title: '調べる',
          link: { namespace: 'owd:sample-plan', id: 'phase:research' },
        },
        { nodeId: 'b', title: '消えた', link: { namespace: 'owd:sample-plan', id: 'phase:gone' } },
        { nodeId: 'c', title: '未対応' },
      ],
      requestLinks: () => undefined,
    };
    const html = render('mindmap', { mindmap });
    expect(html).toContain('対応あり 1・対応先が無い 1・対応が付いていない 1');
    expect(html).toContain('Add branch 未対応');
    expect(render('mindmap', { mindmap, readOnly: true })).not.toContain('Add branch');
    expect(render('mindmap')).not.toContain('マインドマップ');
  });
  it('previews a proposal and refuses one that does not apply', () => {
    const proposal: WorkflowDefinitionProposal = {
      label: '役割を足す',
      intents: [{ type: 'add', kind: 'role', id: 'owner', fields: { name: '責任者' } }],
    };
    expect(render('lists', { proposal })).toContain('追加 役割 owner');
    const stale = {
      ...proposal,
      intents: [{ type: 'delete' as const, kind: 'role' as const, id: 'nobody' }],
    };
    expect(render('lists', { proposal: stale })).toContain('適用できません');
  });
  it('shows a gate proposal with its full commands, phases and how it checks less before it can be applied (Codex on #176)', () => {
    const d = sampleDefinition();
    d.gates = [{ name: 'unit', run: 'npm test -- --coverage', limitSeconds: 60 }];
    const proposal: WorkflowDefinitionProposal = {
      label: 'ゲートを直す',
      intents: [
        {
          type: 'set-gate',
          name: 'unit',
          gate: { name: 'unit', run: 'npm test', limitSeconds: 600 },
        },
        {
          type: 'add-gate',
          gate: { name: '測定', run: 'bash tools/measure.sh', phases: [d.phases[0].id] },
        },
      ],
    };
    const html = render('lists', { definition: d, proposal });
    expect(html).toContain('ゲートの変更');
    expect(html).toContain('確かめが弱くなります');
    expect(html).toContain('<code>npm test -- --coverage</code>');
    expect(html).toContain('<code>npm test</code>');
    expect(html).toContain('<code>bash tools/measure.sh</code>');
    expect(html).toContain('コマンドが変わる、時間の上限が上がる');
    expect(html).toContain(`すべての工程 → すべての工程`);
    // Every side's whole record is shown, for an added gate too (so its when and limit are visible).
    expect(html).toContain('後の記録');
    const added = render('lists', {
      definition: d,
      proposal: {
        label: 'x',
        intents: [
          { type: 'add-gate', gate: { name: 'w', run: 'true', when: 'work', limitSeconds: 5 } },
        ],
      },
    });
    expect(added).toContain('&quot;when&quot;:&quot;work&quot;');
    expect(added).toContain('&quot;limitSeconds&quot;:5');
    expect(html).toContain(`— → ${d.phases[0].id}`);
    // A proposal that does not touch gates shows no gate section.
    const plain = render('lists', {
      definition: d,
      proposal: {
        label: 'x',
        intents: [{ type: 'add', kind: 'role', id: 'owner', fields: { name: '責任者' } }],
      },
    });
    expect(plain).not.toContain('ゲートの変更');
  });
  it('shows a malformed outline entry as broken and offers to remove it', () => {
    const d = sampleDefinition();
    const deliverable = d.deliverables[0];
    deliverable.outline = [null as never, { heading: '残る', describe: '', item: 'fact' }];
    const html = renderToStaticMarkup(
      createElement(
        WorkflowContext.Provider,
        {
          value: {
            definition: d,
            readOnly: false,
            edit: () => undefined,
            select: () => undefined,
            diagnostics: [],
            notify: () => undefined,
          },
        },
        createElement(OutlineEditor, { deliverable }),
      ),
    );
    expect(html).toContain('壊れた見出し：null');
    expect(html).toContain('aria-label="Delete heading 1"');
    expect(html).toContain('残る');
    // Children that are not a list are shown with a repair, and nothing can be added inside.
    deliverable.outline = [{ heading: '章', describe: '', children: {} as never }];
    const broken = renderToStaticMarkup(
      createElement(
        WorkflowContext.Provider,
        {
          value: {
            definition: d,
            readOnly: false,
            edit: () => undefined,
            select: () => undefined,
            diagnostics: [],
            notify: () => undefined,
          },
        },
        createElement(OutlineEditor, { deliverable }),
      ),
    );
    expect(broken).toContain('壊れた下の見出し：{}');
    expect(broken).toContain('aria-label="Remove broken headings inside heading 1"');
    expect(broken).toMatch(/aria-label="Add a heading inside heading 1"[^>]*disabled/);
  });
});
