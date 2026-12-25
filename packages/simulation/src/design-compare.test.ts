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
