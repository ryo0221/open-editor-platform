import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { designRecordFixtures, evaluationHistory } from '@editor-platform/simulation-core';
import { changeTone, deltaText, measureText, verdictSummary } from './design-summary';
import { DesignVerdictSummary, summaryMeaning } from './design-verdict';

const row = (rows: ReturnType<typeof verdictSummary>['rows'], key: string) =>
  rows.find((r) => r.key === key || r.metric === key)!;

describe('the summary of a generation (#432)', () => {
  it('says the values, limits and verdicts of the current evaluation', () => {
    const { record, resolved } = designRecordFixtures();
    const s = verdictSummary(record, resolved, 'G0', 'G1');
    const e = evaluationHistory(record, resolved, 'G1').current!;
    expect(s).toMatchObject({ generationId: 'G1', baseId: 'G0', state: 'evaluated' });
    expect(s.tone).toBe(e.verdict);
    expect(s.earlier).toBe(false);
    expect(s.rows.map((r) => r.kind)).toEqual([
      ...record.requirement.constraints.map(() => 'constraint'),
      'objective',
    ]);
    for (const c of e.checks) {
      const r = row(s.rows, c.constraintId);
      expect(r).toMatchObject({ value: c.measured, limit: c.limit, bound: c.bound });
      expect(r.tone).toBe(c.verdict);
    }
    // The objective is compared, never judged.
    const mass = row(s.rows, 'objective');
    expect(mass).toMatchObject({ value: e.measures.mass.value, tone: 'none' });
    const before = evaluationHistory(record, resolved, 'G0').current!.measures.mass.value!;
    expect(mass.from).toBe(before);
    expect(mass.delta).toBeCloseTo(e.measures.mass.value! - before, 9);
  });

  it('keeps the prediction of the proposer apart from the analysed value', () => {
    const { record, resolved } = designRecordFixtures();
    const g = record.generations.find((x) => x.id === 'G1')!;
    const [metric, predicted] = Object.entries(g.proposal!.predicted)[0] as [
      'max-displacement',
      number,
    ];
    const s = verdictSummary(record, resolved, 'G0', 'G1');
    const r = row(s.rows, metric);
    expect(r.predicted).toBe(predicted);
    expect(r.value).toBe(g.evaluations.at(-1)!.measures[metric].value);
    expect(r.value).not.toBe(predicted);
    expect(s.proposer).toBe('rule');
    // A generation with no proposal predicts nothing.
    expect(
      verdictSummary(record, resolved, 'G0', 'G0').rows.every((x) => !('predicted' in x)),
    ).toBe(true);
  });

  it('tells held, not evaluable and not evaluated apart, and gives no number for a missing one', () => {
    const { record, resolved } = designRecordFixtures();
    const held = verdictSummary(record, resolved, 'G2', 'G3');
    expect(held).toMatchObject({ tone: 'hold', verdict: 'hold', state: 'evaluated' });
    expect(held.reasons.length).toBeGreaterThan(0);
    const failed = verdictSummary(record, resolved, 'G3', 'G4');
    expect(failed).toMatchObject({ tone: 'none', verdict: 'error' });
    for (const r of failed.rows) {
      // Not evaluable is not a hold: no requirement was judged.
      expect(r.tone).toBe('none');
      expect(r.value).toBeNull();
      expect(r.delta).toBeUndefined();
    }
    record.generations.find((g) => g.id === 'G1')!.evaluations = [];
    const never = verdictSummary(record, resolved, 'G0', 'G1');
    expect(never).toMatchObject({ state: 'not-evaluated', tone: 'none', verdict: null });
    expect(never.evaluation).toBeUndefined();
    expect(never.rows.every((r) => r.value === null && r.tone === 'none')).toBe(true);
    // The limits are still the requirement's.
    expect(never.rows[0].limit).toBe(record.requirement.constraints[0].value);
  });

  it('gives an evaluation under other conditions as an earlier one, with no verdict', () => {
    const { record, resolved } = designRecordFixtures();
    const e = record.generations.find((g) => g.id === 'G1')!.evaluations.at(-1)!;
    expect(e.verdict).toBe('pass');
    e.inputHash = 'sha256:other';
    const s = verdictSummary(record, resolved, 'G0', 'G1');
    expect(s).toMatchObject({ state: 'stale', earlier: true, tone: 'none', verdict: null });
    expect(s.evaluation).toBe(e);
    for (const r of s.rows) {
      expect(r.tone).toBe('none');
      expect(r.delta).toBeUndefined();
    }
    expect(row(s.rows, 'objective').value).toBe(e.measures.mass.value);
  });

  it('never breaks a value from its unit', () => {
    expect(measureText('max-displacement', 0.31)).toBe('0.310\u00a0mm');
    expect(measureText('mass', null)).toBe('—');
    expect(deltaText('mass', -0.0187)).toBe('−18.7\u00a0g');
    expect(deltaText('mass', undefined)).toBe('—');
  });
});

describe('the summary as it is shown (#432)', () => {
  const html = (
    b: string,
    judgement?: 1 | 2,
    edit?: (r: ReturnType<typeof designRecordFixtures>) => void,
  ) => {
    const fixtures = designRecordFixtures();
    edit?.(fixtures);
    const { record, resolved } = fixtures;
    const a = record.generations.find((g) => g.id === b)!.parent ?? b;
    return renderToStaticMarkup(
      createElement(DesignVerdictSummary, { record, resolved, a, b, judgement }),
    );
  };

  it('draws a pass of the old judgement dashed, and never as a pass of the new one', () => {
    const old = html('G1', 1);
    expect(old).toContain('data-judgement="1"');
    expect(old).toContain('data-old="true"');
    expect(old).toContain('判定 版1（旧判定）');
    expect(old).toContain('data-note="old-judgement"');
    expect(old).toContain('data-shown-verdict="pass" data-old="true"');
    expect(old).not.toContain('判定 版2');
    const current = html('G1', 2);
    expect(current).toContain('判定 版2');
    expect(current).not.toContain('data-old');
    expect(current).not.toContain('旧判定');
    // No version is named where the analysis does not say one.
    expect(html('G1')).not.toContain('判定 版');
  });

  it('says of an earlier evaluation that it cannot be used to recommend or adopt', () => {
    const stale = html('G1', 2, ({ record }) => {
      record.generations.find((g) => g.id === 'G1')!.evaluations.at(-1)!.inputHash = 'sha256:x';
    });
    expect(stale).toContain('data-note="earlier"');
    expect(stale).toContain('推薦・採用には使えません');
    expect(stale).toContain('data-earlier="true"');
    expect(stale).toContain('失効');
    expect(stale).toContain('data-old="true"');
    expect(stale).not.toContain('data-tone="pass"');
  });

  it('names a hold and a failure in their own words and tones', () => {
    const held = html('G3', 2);
    expect(held).toContain('data-tone="hold"');
    expect(held).toContain('判定保留');
    const failed = html('G4', 2);
    expect(failed).toContain('評価不能');
    expect(failed).not.toContain('data-tone="hold"');
    expect(failed).toContain('data-missing');
    // A synthetic value is never called an analysed one.
    expect(held).toContain('合成（解析していない値）');
    expect(held).not.toContain('実際に解析した結果');
  });
});

describe('what a difference means (#432)', () => {
  /** G1 against G0 with their verdicts and masses set by hand, the limits as the record has them. */
  const pair = (
    a: 'pass' | 'fail' | 'hold',
    b: 'pass' | 'fail' | 'hold',
    mass: [number, number],
  ) => {
    const { record, resolved } = designRecordFixtures();
    const set = (id: string, verdict: 'pass' | 'fail' | 'hold', kg: number) => {
      const e = record.generations.find((g) => g.id === id)!.evaluations.at(-1)!;
      e.verdict = verdict;
      e.measures.mass.value = kg;
      for (const c of e.checks) c.verdict = verdict;
    };
    set('G0', a, mass[0]);
    set('G1', b, mass[1]);
    return verdictSummary(record, resolved, 'G0', 'G1');
  };
  const kinds = (s: ReturnType<typeof verdictSummary>) =>
    Object.fromEntries(s.rows.map((r) => [r.key === 'objective' ? 'mass' : r.metric, r.change]));

  it('calls added mass the cost of meeting the requirements, not a loss', () => {
    const s = pair('fail', 'pass', [0.05, 0.07]);
    expect(kinds(s).mass).toBe('cost');
    expect(changeTone.cost).toBe('trade');
    expect(s.rows.filter((r) => r.kind === 'constraint').every((r) => r.change === 'reached')).toBe(
      true,
    );
    expect(summaryMeaning(s)).toBe(
      'G0 で未達だった要求をすべて満たしました。そのために質量は 20.0\u00a0g 増えています。',
    );
  });

  it('calls less mass between two passing generations a lightening', () => {
    const s = pair('pass', 'pass', [0.07, 0.06]);
    expect(kinds(s).mass).toBe('lighter');
    expect(summaryMeaning(s)).toBe('適合のまま質量は 10.0\u00a0g 減りました（軽量化）。');
    expect(kinds(pair('pass', 'pass', [0.06, 0.07])).mass).toBe('heavier');
  });

  it('does not call a lighter shape good when it does not pass', () => {
    const s = pair('pass', 'fail', [0.07, 0.05]);
    expect(kinds(s).mass).toBe('unmet-lighter');
    expect(changeTone['unmet-lighter']).not.toBe('good');
    expect(s.rows.filter((r) => r.kind === 'constraint').every((r) => r.change === 'lost')).toBe(
      true,
    );
    expect(summaryMeaning(s)).toBe('G0 は適合でしたが、この世代は要求を満たしません。');
  });

  it('gives the numbers and no worth where one of the two is held', () => {
    const s = pair('fail', 'hold', [0.05, 0.07]);
    expect(s.rows.every((r) => r.delta !== undefined && r.change === undefined)).toBe(true);
    expect(summaryMeaning(s)).toBeUndefined();
    const from = pair('hold', 'pass', [0.05, 0.07]);
    expect(from.rows.every((r) => r.change === undefined)).toBe(true);
    expect(summaryMeaning(from)).toBe('G0 に判定がないため、差の良否は言えません。');
  });

  it('names the dimensions that differ', () => {
    const { record, resolved } = designRecordFixtures();
    const s = verdictSummary(record, resolved, 'G0', 'G1');
    const [g0, g1] = ['G0', 'G1'].map((id) => record.generations.find((g) => g.id === id)!);
    expect(s.changes.map((c) => [c.parameterId, c.from, c.to])).toEqual(
      record.variables.flatMap((v, i) =>
        g0.values[i] === g1.values[i] ? [] : [[v.parameterId, g0.values[i], g1.values[i]]],
      ),
    );
    expect(verdictSummary(record, resolved, 'G1', 'G1').changes).toEqual([]);
  });
});
