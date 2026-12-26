import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { designRecordFixtures } from '@editor-platform/simulation-core';
import { DesignCompare } from './design-compare';

/** The fixture with `count` more generations in one line under G1, never evaluated. */
function withLongBranch(count: number) {
  const { record, resolved } = designRecordFixtures();
  const like = structuredClone(record.generations[0]);
  for (let n = 0; n < count; n++)
    record.generations.push({
      ...structuredClone(like),
      id: `L${n}`,
      parent: n ? `L${n - 1}` : 'G1',
      evaluations: [],
    });
  return { record, resolved };
}
const options = (html: string, label: string) =>
  html
    .split(`aria-label="${label}"`)[1]
    .split('</select>')[0]
    .match(/<option/g)!.length;

describe('the comparison of a long record', () => {
  it('draws a short branch whole beside a branch of 65 generations', () => {
    const { record, resolved } = withLongBranch(63);
    const html = renderToStaticMarkup(createElement(DesignCompare, { record, resolved }));
    expect(html).toContain('G0 → … → L62（65世代）');
    expect(html).not.toContain('design-chart-window');
    expect(options(html, '比較先の世代')).toBe(5);
    // A mark's tooltip is one string: the generation, its value and its verdict.
    expect(html).toContain('<title>G1: 74.1（適合）</title>');
  });

  it('keeps every generation selectable and says which part the charts draw', () => {
    const { record, resolved } = withLongBranch(63);
    const selection = { leaf: 'L62', a: 'L61', b: 'L62' };
    const html = renderToStaticMarkup(
      createElement(DesignCompare, { record, resolved, selection }),
    );
    expect(options(html, '比較元の世代')).toBe(65);
    expect(options(html, '比較先の世代')).toBe(65);
    expect(html).toContain('data-total="65"');
    expect(html).toContain('data-from="G1"');
    expect(html).toContain('data-to="L62"');
    expect(html).toContain('この枝は65世代あります');
    // The window moves with the generation looked at: the root is drawn when it is chosen.
    const early = renderToStaticMarkup(
      createElement(DesignCompare, {
        record,
        resolved,
        selection: { leaf: 'L62', a: 'G0', b: 'G0' },
      }),
    );
    expect(early).toContain('data-from="G0"');
    expect(early).toContain('data-to="L61"');
  });

  it('says nothing about a limit at exactly 64 generations', () => {
    const { record, resolved } = withLongBranch(62);
    const html = renderToStaticMarkup(
      createElement(DesignCompare, {
        record,
        resolved,
        selection: { leaf: 'L61', a: 'L60', b: 'L61' },
      }),
    );
    expect(options(html, '比較先の世代')).toBe(64);
    expect(html).not.toContain('design-chart-window');
  });
});

it('uses one comparison decision for the legend and numerical deltas without editing the record', () => {
  const { record, resolved } = designRecordFixtures();
  record.generations.find((g) => g.id === 'G1')!.evaluations[0].conditionsHash = 'other-load-case';
  const before = structuredClone(record);
  const html = renderToStaticMarkup(
    createElement(DesignCompare, {
      record,
      resolved,
      selection: { leaf: 'G4', a: 'G1', b: 'G2' },
      view3d: {
        recordId: 'example',
        recordVersion: 'v1',
        source: {
          shape: async () => ({ missing: 'failed' as const }),
          fields: async () => ({ missing: 'failed' as const }),
        },
      },
    }),
  );
  expect(html).toContain('荷重条件が異なるため、形状だけを比べます');
  expect(html).not.toContain('design-compare-legend');
  expect(record).toEqual(before);
});

describe('every generation and every refused proposal stay in the history (#376)', () => {
  it('lists all generations across branches with their state, decision and reason', () => {
    const { record, resolved } = designRecordFixtures();
    const held = record.generations.find((g) => g.id === 'G3')!.evaluations.at(-1)!;
    record.decisions.push({
      generationId: 'G3',
      actor: null,
      at: '2026-12-25T00:00:00.000Z',
      evaluationId: held.id,
      action: 'rejected',
    });
    record.rejectedProposals.push({
      at: '2026-12-25T00:00:01.000Z',
      after: 'G3',
      parent: 'G1',
      proposer: 'rule',
      reasons: ['out-of-range'],
    });
    const html = renderToStaticMarkup(createElement(DesignCompare, { record, resolved }));
    const all = html.split('aria-label="すべての世代"')[1].split('</table>')[0];
    for (const g of record.generations) expect(all).toContain(`data-generation="${g.id}"`);
    const row = (id: string) => all.split(`data-generation="${id}"`)[1].split('</tr>')[0];
    expect(row('G3')).toContain('data-verdict="hold"');
    expect(row('G3')).toContain('data-decisions="rejected"');
    expect(row('G3')).toContain('却下');
    // No shape was made for G4: it is listed as failed, with the reason.
    expect(row('G4')).toContain('data-verdict="error"');
    expect(row('G1')).toContain('data-decisions=""');
    const refused = html.split('aria-label="受け付けなかった提案"')[1].split('</ul>')[0];
    expect(refused).toContain('data-proposer="rule"');
    expect(refused).toContain('out-of-range');
  });

  it('puts the kind of a run check in words and keeps its text', async () => {
    const { resultReasonText } = await import('./design-words');
    const text = 'convergence: max-von-mises changed 3.59% (limit 2%)';
    expect(resultReasonText(text)).toBe(`2段のメッシュで結果が収束していません（${text}）`);
    expect(resultReasonText('mesh-quality: 1 elements below radius ratio 0.05')).toContain(
      'メッシュの品質が検査を通りません（mesh-quality: 1 elements',
    );
    expect(resultReasonText('something else')).toBe('something else');
  });
});

it('replays on the shared result timeline controls, with no transport or speed of its own', () => {
  const { record, resolved } = designRecordFixtures();
  const html = renderToStaticMarkup(createElement(DesignCompare, { record, resolved }));
  const replay = html.split('aria-label="履歴の再生"')[1];
  expect(replay.split('class="result-transport"')).toHaveLength(2);
  expect(replay.split('aria-label="再生速度"')).toHaveLength(2);
  expect(replay).toContain('aria-label="世代の位置"');
  for (const own of ['前の世代', '次の世代', '再生の操作']) expect(replay).not.toContain(own);
});

describe('the changed dimensions as a way into the 3D (#374)', () => {
  const source = (variant: boolean) => ({
    shape: () => new Promise<never>(() => {}),
    fields: () => new Promise<never>(() => {}),
    ...(variant ? { variant: () => new Promise<never>(() => {}) } : {}),
  });
  const render = (variant: boolean) => {
    const { record, resolved } = designRecordFixtures();
    return renderToStaticMarkup(
      createElement(DesignCompare, {
        record,
        resolved,
        selection: { leaf: 'G1', a: 'G0', b: 'G1' },
        view3d: { recordId: 'record', recordVersion: 'v1', source: source(variant) },
      }),
    );
  };

  it('offers each changed dimension of the generation only when the Host can make its shape', () => {
    const { record } = designRecordFixtures();
    const changed = record.generations.find((g) => g.id === 'G1')!.changes;
    expect(changed.length).toBeGreaterThan(0);
    const offered = render(true);
    for (const c of changed) {
      const name = record.variables.find((v) => v.parameterId === c.parameterId)!.name;
      expect(offered).toContain(`aria-label="${name} が動かす面を3Dで示す"`);
    }
    expect(offered.match(/class="design-replay-change"/g)).toHaveLength(changed.length);
    // Nothing is chosen at first, and nothing is marked.
    expect(offered.match(/class="design-replay-change" aria-pressed="false"/g)).toHaveLength(
      changed.length,
    );
    expect(offered).not.toContain('data-change-focus');
    expect(render(false)).not.toContain('class="design-replay-change"');
  });
});
