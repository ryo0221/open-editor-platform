import { describe, expect, it } from 'vitest';
import {
  designRecordFixtures,
  evaluationHistory,
  generationState,
  historyPath,
  metricSeries,
  requirementLine,
} from '@editor-platform/simulation-core';
import {
  axisLabels,
  branchLabel,
  chartGeometry,
  chartWindowText,
  chartSize,
  designSelection,
  margin,
  measureTitle,
  requirementText,
  stateLabel,
  verdictMark,
} from './design-chart';

function chart(metric: Parameters<typeof metricSeries>[2]) {
  const { record, resolved } = designRecordFixtures();
  const series = metricSeries(record, resolved, metric, historyPath(record, 'G4'));
  return chartGeometry(series, requirementLine(record, metric));
}

describe('the chart of a measure', () => {
  it('breaks the line at a missing value and gives it no height', () => {
    const g = chart('yield-safety-factor');
    expect(g.marks.map((m) => m.generationId)).toEqual(['G0', 'G1', 'G2']);
    expect(g.lines).toHaveLength(1);
    expect(g.lines[0].split(' ')).toHaveLength(3);
    expect(g.gaps).toMatchObject([
      { generationId: 'G3', reason: 'no-value' },
      { generationId: 'G4', reason: 'no-value' },
    ]);
    expect(g.gaps.every((gap) => !('y' in gap))).toBe(true);
    // The gap keeps its place on the axis: G3 is not moved next to G2.
    expect(g.gaps[0].x).toBe(g.x(3));
  });

  it('draws two lines around a gap in the middle and none through a lone point', () => {
    const { record, resolved } = designRecordFixtures();
    const series = metricSeries(record, resolved, 'max-displacement', historyPath(record, 'G4'));
    delete series.points[1].value;
    series.points[1].missing = 'no-value';
    const g = chartGeometry(series, requirementLine(record, 'max-displacement'));
    // G0 alone, then G2–G3: one line of two points, never G0–G2.
    expect(g.lines).toEqual([`${g.x(2)},${g.marks[1].y} ${g.x(3)},${g.marks[2].y}`]);
    expect(g.marks.map((m) => m.generationId)).toEqual(['G0', 'G2', 'G3']);
  });

  it('places the requirement line inside the range and says which side passes', () => {
    const { record } = designRecordFixtures();
    const g = chart('max-displacement');
    const [lo, hi] = g.domain!;
    expect(lo).toBeLessThanOrEqual(0.31);
    expect(hi).toBeGreaterThanOrEqual(0.82);
    expect(g.requirement).toMatchObject({ value: 0.5, bound: 'max' });
    const { pad, height } = chartSize;
    expect(g.requirement!.y).toBeGreaterThan(pad.top);
    expect(g.requirement!.y).toBeLessThan(height - pad.bottom);
    // 0.47 mm passes under the 0.5 mm line and 0.82 mm is over it: higher on screen is larger.
    const y = (id: string) => g.marks.find((m) => m.generationId === id)!.y;
    expect(y('G3')).toBeGreaterThan(g.requirement!.y);
    expect(y('G0')).toBeLessThan(g.requirement!.y);
    expect(requirementText('max-displacement', requirementLine(record, 'max-displacement'))).toBe(
      '最大変位 0.5 mm 以下',
    );
    expect(requirementText('yield-safety-factor', { bound: 'min', value: 2 })).toBe(
      '安全率 2 以上',
    );
    expect(requirementText('mass', undefined)).toBeUndefined();
  });

  it('marks the lightest passing generation on the objective only, in g', () => {
    const mass = chart('mass');
    expect(mass.requirement).toBeUndefined();
    expect(mass.best).toBe('G2');
    expect(measureTitle('mass')).toBe('質量 (g)');
    const { record, resolved } = designRecordFixtures();
    const kg = record.generations[2].evaluations[0].measures.mass.value!;
    expect(mass.marks[2].shown).toBeCloseTo(kg * 1000, 9);
    expect(chart('max-displacement').best).toBeUndefined();
    // No value at all: nothing is drawn and nothing is made up.
    const series = metricSeries(record, resolved, 'mass', historyPath(record, 'G4'));
    for (const p of series.points) delete p.value;
    expect(chartGeometry(series, undefined)).toMatchObject({
      domain: undefined,
      marks: [],
      lines: [],
    });
  });

  it('keeps every mark inside the frame', () => {
    const { pad, width, height } = chartSize;
    for (const metric of ['mass', 'max-displacement', 'yield-safety-factor'] as const)
      for (const m of chart(metric).marks) {
        expect(m.x).toBeGreaterThanOrEqual(pad.left);
        expect(m.x).toBeLessThanOrEqual(width - pad.right);
        expect(m.y).toBeGreaterThanOrEqual(pad.top);
        expect(m.y).toBeLessThanOrEqual(height - pad.bottom);
      }
  });
});

describe('words for verdicts and states', () => {
  it('tells each verdict by a mark and a word', () => {
    const all = (['pass', 'fail', 'hold', 'error', null] as const).map(verdictMark);
    expect(new Set(all.map((m) => m.mark)).size).toBe(5);
    expect(all.map((m) => m.label)).toEqual(['適合', '未達', '保留', '解析失敗', '判定なし']);
  });

  it('names the states of the design table', () => {
    const { record, resolved } = designRecordFixtures();
    const state = generationState(evaluationHistory(record, resolved, 'G2'));
    expect(stateLabel(state)).toBe('評価あり');
    expect(stateLabel({ ...state, attempt: 'cancelled' })).toBe('評価あり（再評価は取消）');
    expect(stateLabel({ ...state, kind: 'no-verdict', attempt: 'cancelled' })).toBe(
      '判定なし（取消）',
    );
    expect(stateLabel({ ...state, kind: 'stale', attempt: 'budget-exceeded' })).toBe(
      '失効（再評価は上限到達）',
    );
    expect(
      stateLabel({ ...state, kind: 'not-evaluated', attempt: undefined, outOfRange: true }),
    ).toBe('未評価・範囲外');
  });

  it('gives the margin to a limit with the passing side positive', () => {
    expect(margin({ bound: 'max', measured: 0.42, limit: 0.5 })).toBeCloseTo(0.08, 12);
    expect(margin({ bound: 'min', measured: 1.5, limit: 2 })).toBeCloseTo(-0.5, 12);
    expect(margin({ bound: 'min', measured: null, limit: 2 })).toBeUndefined();
  });
});

describe('the selection against a record that changes', () => {
  it('starts on the last two generations and has none for an empty record', () => {
    const { record } = designRecordFixtures();
    expect(designSelection(record)).toEqual({ leaf: 'G4', a: 'G3', b: 'G4' });
    expect(designSelection({ ...record, generations: [] })).toBeUndefined();
    expect(designSelection({ ...record, generations: record.generations.slice(0, 1) })).toEqual({
      leaf: 'G0',
      a: 'G0',
      b: 'G0',
    });
  });

  it('opens on a record with a branch of 65 generations, on the long branch and on a short one', () => {
    const { record } = designRecordFixtures();
    const like = structuredClone(record.generations[0]);
    for (let n = 0; n < 65; n++)
      record.generations.push({
        ...structuredClone(like),
        id: `L${n}`,
        parent: n ? `L${n - 1}` : 'G1',
        evaluations: [],
      });
    // Every branch end is walked first: the long one no longer stops the short one from opening.
    expect(designSelection(record)).toEqual({ leaf: 'G4', a: 'G3', b: 'G4' });
    expect(designSelection(record, { leaf: 'G4', a: 'G1', b: 'G2' })).toEqual({
      leaf: 'G4',
      a: 'G1',
      b: 'G2',
    });
    expect(designSelection(record, { leaf: 'L64', a: 'L0', b: 'L64' })).toEqual({
      leaf: 'L64',
      a: 'L0',
      b: 'L64',
    });
  });

  it('names a long branch by its ends and thins the names under a long chart', () => {
    expect(branchLabel(['G0', 'G1', 'G2'])).toBe('G0 → G1 → G2');
    const ids = Array.from({ length: 65 }, (_, n) => `L${n}`);
    expect(branchLabel(ids)).toBe('L0 → … → L64（65世代）');
    expect(axisLabels(5)).toEqual([0, 1, 2, 3, 4]);
    const thinned = axisLabels(64);
    expect(thinned).toHaveLength(8);
    expect([thinned[0], thinned.at(-1)]).toEqual([0, 63]);
    expect(chartWindowText(65, 'L1', 'L64')).toContain('65世代');
    expect(chartWindowText(65, 'L1', 'L64')).toContain('L1〜L64');
  });

  it('gives a selection once the first generations arrive', () => {
    const { record } = designRecordFixtures();
    const empty = designSelection({ ...record, generations: [] });
    expect(designSelection(record, empty)).toEqual({ leaf: 'G4', a: 'G3', b: 'G4' });
  });

  it('keeps what still holds and replaces what is no longer in the record', () => {
    const { record } = designRecordFixtures();
    const chosen = { leaf: 'G4', a: 'G1', b: 'G2' };
    expect(designSelection(record, chosen)).toEqual(chosen);
    // The branch grew by a generation: the same pair, on the longer branch.
    const shorter = { ...record, generations: record.generations.slice(0, 4) };
    expect(
      designSelection(record, designSelection(shorter, { leaf: 'G3', a: 'G1', b: 'G2' })),
    ).toEqual(chosen);
    // Another record altogether: none of the ids exist, so nothing of the old selection is kept.
    const other = structuredClone(record);
    for (const g of other.generations) {
      g.id = `H${g.id.slice(1)}`;
      if (g.parent) g.parent = `H${g.parent.slice(1)}`;
    }
    expect(designSelection(other, chosen)).toEqual({ leaf: 'H4', a: 'H3', b: 'H4' });
    // A shorter record: the side that is gone falls back, the side that holds stays.
    expect(designSelection(shorter, { leaf: 'G4', a: 'G1', b: 'G4' })).toEqual({
      leaf: 'G3',
      a: 'G1',
      b: 'G3',
    });
  });
});
