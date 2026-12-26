import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { optimizationFixture } from '@editor-platform/simulation-core';
import type { Allowables } from './independent';
import {
  compareLoadCases,
  shapeStanding,
  type LoadCaseId,
  type LoadStanding,
  type LoadVerdict,
} from './load-case-series';
import { stepLoadCases } from './load-cases';
import { LoadCaseView } from './step-series-panel';
import type { StepSeriesAnswers } from './step-series';
import solved from './step-series.fixture.json';

const strength: Allowables = {
  yieldMPa: 275,
  tensileMPa: 340,
  required: 2.5,
  source: 'synthetic',
  conditions: '20 C, static',
  applicable: true,
};
function compare(edit?: (data: StepSeriesAnswers) => void, values = strength) {
  const { doc } = optimizationFixture();
  const data = structuredClone(solved) as unknown as StepSeriesAnswers;
  edit?.(data);
  return compareLoadCases(doc, doc.studies[0]!.id, data, values);
}
const shapeOf = (r: ReturnType<typeof compare>, id: string) =>
  r.shapes.find((s) => s.shape === id)!;
const verdicts = (r: ReturnType<typeof compare>, id: string) =>
  Object.fromEntries(shapeOf(r, id).loads.map((l) => [l.load, l.modes.yield.verdict]));

describe('the solved 79.60% bar under every load', () => {
  it('passes the balanced STEP in tension only, and so not as a shape', () => {
    const r = compare();
    expect(verdicts(r, 'balanced')).toEqual({
      tension: 'pass',
      'bend-y': 'held',
      'bend-z': 'held',
      'shear-y': 'held',
      'shear-z': 'held',
    });
    expect(shapeOf(r, 'balanced').verdicts.yield).toBe('held');
    for (const l of shapeOf(r, 'balanced').loads.slice(1)) expect(l.holds.join()).toContain('変位');
  });
  it('names the hardest load of each shape, held or not', () => {
    const r = compare();
    for (const s of r.shapes) {
      expect(s.worst).toMatch(/^shear-/);
      const uses = s.loads.map((l) => l.use!.value);
      expect(s.loads.find((l) => l.load === s.worst)!.use!.value).toBe(Math.max(...uses));
    }
  });
  it('takes the spread of the meshes over both strengths, whichever governs on each', () => {
    const yields = [0.49, 0.49, 0.49];
    const brittle = [0.52, 0.51, 0.48];
    const r = compare((d) => {
      for (const i of [0, 1, 2]) {
        const answer = d.reference.rows[i + 1]!.cases[0]!;
        answer.vm = yields[i]! * strength.yieldMPa;
        answer.trace[4] = brittle[i]! * strength.tensileMPa;
      }
    });
    const use = shapeOf(r, 'reference').loads[0]!.use!;
    expect(use.mode).toBe('yield');
    expect(use.value).toBeCloseTo(0.49, 12);
    expect(use.range[0]).toBeCloseTo(0.49, 12);
    expect(use.range[1]).toBeCloseTo(0.52, 12);
  });
  it('judges each load by the solution of that load', () => {
    const r = compare((d) => {
      d.reference.rows[2]!.cases[3]!.vm *= 1.05;
    });
    const { loads } = shapeOf(r, 'reference');
    expect(loads[3]!.modes.yield.verdict).toBe('held');
    expect(loads[0]!.modes.yield.verdict).toBe('pass');
  });
  it('refuses an answer to other loads', () => {
    expect(() => compare((d) => d.reference.rows[1]!.cases.pop())).toThrow();
    expect(() => compare((d) => d.reference.rows[1]!.cases.reverse())).toThrow();
  });
  it('names no hardest load without a strength', () => {
    const r = compare(undefined, { ...strength, yieldMPa: 0 });
    for (const s of r.shapes) {
      expect(s.worst).toBeUndefined();
      expect(s.verdicts.yield).toBe('held');
    }
  });
  it('shows every load, the hardest one and why others wait', () => {
    const html = renderToStaticMarkup(
      createElement(LoadCaseView, {
        result: compare(),
        chosen: 'balanced',
        choose: () => {},
        load: 'tension',
        chooseLoad: () => {},
      }),
    );
    for (const { label } of stepLoadCases) expect(html).toContain(label);
    expect(html).toContain('最も厳しい条件は');
    expect(html.match(/data-worst="true"/g)).toHaveLength(2);
  });
});

describe('from loads to a shape', () => {
  const ids = stepLoadCases.map((c) => c.id);
  const load = (
    id: LoadCaseId,
    verdict: LoadVerdict,
    value: number | null,
    range: [number, number] = [value ?? 0, value ?? 0],
  ): LoadStanding => ({
    load: id,
    label: id,
    holds: [],
    modes: { yield: { verdict, text: '' }, brittle: { verdict: 'pass', text: '' } },
    use: value === null ? null : { value, mode: 'yield', range },
  });
  const shape = (...v: LoadVerdict[]) =>
    shapeStanding(v.map((x, i) => load(ids[i]!, x, 0.1 * (i + 1)))).verdicts;

  it('passes only when every load passes', () => {
    expect(shape('pass', 'pass')).toEqual({ yield: 'pass', brittle: 'pass' });
    expect(shape('pass', 'outside').yield).toBe('outside');
    expect(shape('outside', 'held').yield).toBe('held');
    expect(shape('held', 'fail').yield).toBe('fail');
  });
  it('names loads that the meshes cannot tell from the hardest one', () => {
    const s = shapeStanding([
      load('tension', 'pass', 0.1),
      load('shear-y', 'pass', 0.5, [0.49, 0.51]),
      load('shear-z', 'pass', 0.495, [0.48, 0.495]),
    ]);
    expect(s.worst).toBe('shear-y');
    expect(s.close).toEqual(['shear-z']);
  });
  it('names no hardest load while one is unknown', () => {
    const s = shapeStanding([load('tension', 'pass', 0.1), load('shear-y', 'held', null)]);
    expect(s.worst).toBeUndefined();
    expect(s.close).toEqual([]);
  });
});
