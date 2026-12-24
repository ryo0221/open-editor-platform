/**
 * The drawing of one measure along a design history (docs/autonomous-design/
 * comparison-history-design.md, 世代別グラフ): where the points, the line runs, the requirement
 * line and the marks of missing values go. It only places what `metricSeries` returns: a missing
 * value has no height, and a line is never drawn across one.
 */
import {
  displayMeasure,
  historyLeaves,
  historyPath,
  seriesSegments,
  type DesignRecord,
  type DesignVerdict,
  type GenerationState,
  type MeasureName,
  type MetricSeries,
  type MissingReason,
  type SeriesPoint,
} from '@editor-platform/simulation-core';

/** A verdict is told by a mark and a word, never by colour alone. */
export const verdictMarks = {
  pass: { mark: '●', label: '適合' },
  fail: { mark: '▲', label: '未達' },
  hold: { mark: '◇', label: '保留' },
  error: { mark: '×', label: '解析失敗' },
  none: { mark: '–', label: '判定なし' },
} as const;
export const verdictMark = (verdict: DesignVerdict) => verdictMarks[verdict ?? 'none'];

export const missingLabels: Record<MissingReason, string> = {
  'no-value': '欠測',
  'no-verdict': '判定なし',
  stale: '失効',
  'not-evaluated': '未評価',
  'other-conditions': '別の荷重条件',
};
const attempts: Partial<Record<NonNullable<GenerationState['attempt']>, string>> = {
  cancelled: '取消',
  'budget-exceeded': '上限到達',
  'host-failed': '実行失敗',
  started: '中断',
};
/** The state of a generation in words, with the attempt that did not end. */
export function stateLabel(state: GenerationState) {
  const attempt = state.attempt ? attempts[state.attempt] : undefined;
  const base =
    state.kind === 'evaluated'
      ? attempt
        ? `評価あり（再評価は${attempt}）`
        : '評価あり'
      : state.kind === 'no-verdict'
        ? `判定なし${attempt ? `（${attempt}）` : ''}`
        : state.kind === 'stale'
          ? `失効${attempt ? `（再評価は${attempt}）` : ''}`
          : '未評価';
  return state.outOfRange ? `${base}・範囲外` : base;
}

export const measureLabels: Record<MeasureName, string> = {
  mass: '質量',
  'max-displacement': '最大変位',
  'max-von-mises': '最大ミーゼス応力',
  'yield-safety-factor': '安全率',
};
/** A measure's name with the unit it is shown in. */
export function measureTitle(metric: MeasureName) {
  const { unit } = displayMeasure(metric, null);
  return unit ? `${measureLabels[metric]} (${unit})` : measureLabels[metric];
}
/** The requirement on a measure in words: which side passes is said, not left to colour. */
export function requirementText(
  metric: MeasureName,
  line: { bound: 'max' | 'min'; value: number } | undefined,
) {
  if (!line) return undefined;
  const { unit } = displayMeasure(metric, null);
  return `${measureLabels[metric]} ${line.value}${unit ? ` ${unit}` : ''} ${line.bound === 'max' ? '以下' : '以上'}`;
}

export interface ChartSize {
  width: number;
  height: number;
  pad: { left: number; right: number; top: number; bottom: number };
}
export const chartSize: ChartSize = {
  width: 320,
  height: 132,
  pad: { left: 44, right: 12, top: 10, bottom: 26 },
};
export interface ChartMark {
  generationId: string;
  index: number;
  x: number;
  y: number;
  /** As shown (mass in g). */
  shown: number;
  verdict: DesignVerdict;
}
export interface ChartGap {
  generationId: string;
  index: number;
  x: number;
  reason: MissingReason;
}
export interface ChartGeometry {
  /** The shown range, widened to hold the requirement line. `undefined` with no value at all. */
  domain: [number, number] | undefined;
  ticks: { value: number; y: number }[];
  marks: ChartMark[];
  /** Missing values, placed on the axis and never at a height. */
  gaps: ChartGap[];
  /** One polyline per run of neighbouring known values. A run of one point has no line. */
  lines: string[];
  requirement: { y: number; value: number; bound: 'max' | 'min' } | undefined;
  /** The lightest passing generation, for the objective's chart only. */
  best: string | undefined;
  x(index: number): number;
}

function niceStep(span: number) {
  const raw = span / 3;
  const power = 10 ** Math.floor(Math.log10(raw));
  const unit = raw / power;
  return (unit >= 5 ? 5 : unit >= 2 ? 2 : 1) * power;
}
const round = (v: number) => Number(v.toFixed(2));

export function chartGeometry(
  series: MetricSeries,
  line: { bound: 'max' | 'min'; value: number } | undefined,
  size: ChartSize = chartSize,
): ChartGeometry {
  const { width, height, pad } = size;
  const count = series.points.length;
  const inner = width - pad.left - pad.right;
  const x = (index: number) =>
    round(count <= 1 ? pad.left + inner / 2 : pad.left + (inner * index) / (count - 1));
  const shownOf = (p: SeriesPoint) => displayMeasure(series.metric, p.value).shown;
  const known = series.points.flatMap((p) => {
    const shown = shownOf(p);
    return shown === undefined ? [] : [{ p, shown }];
  });
  const gaps = series.points.flatMap((p): ChartGap[] =>
    p.value === undefined
      ? [
          {
            generationId: p.generationId,
            index: p.index,
            x: x(p.index),
            reason: p.missing ?? 'no-value',
          },
        ]
      : [],
  );
  const values = [...known.map((k) => k.shown), ...(line ? [line.value] : [])];
  if (!known.length)
    return {
      domain: undefined,
      ticks: [],
      marks: [],
      gaps,
      lines: [],
      requirement: undefined,
      best: undefined,
      x,
    };
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  if (lo === hi) {
    const d = Math.abs(lo) > 0 ? Math.abs(lo) * 0.1 : 1;
    lo -= d;
    hi += d;
  }
  const step = niceStep(hi - lo);
  lo = Math.floor(lo / step) * step;
  hi = Math.ceil(hi / step) * step;
  const y = (v: number) =>
    round(height - pad.bottom - ((v - lo) / (hi - lo)) * (height - pad.top - pad.bottom));
  const ticks: ChartGeometry['ticks'] = [];
  for (let n = 0; lo + n * step <= hi + step * 1e-9; n++) {
    const value = Number((lo + n * step).toPrecision(12));
    ticks.push({ value, y: y(value) });
  }
  const mark = ({ p, shown }: (typeof known)[number]): ChartMark => ({
    generationId: p.generationId,
    index: p.index,
    x: x(p.index),
    y: y(shown),
    shown,
    verdict: p.verdict,
  });
  const marks = known.map(mark);
  const byId = new Map(marks.map((m) => [m.generationId, m]));
  const lines = seriesSegments(series.points)
    .filter((run) => run.length > 1)
    .map((run) =>
      run.map((p) => `${byId.get(p.generationId)!.x},${byId.get(p.generationId)!.y}`).join(' '),
    );
  const passing = marks.filter((m) => m.verdict === 'pass');
  const best =
    series.metric === 'mass' && passing.length
      ? passing.reduce((a, b) => (b.shown < a.shown ? b : a)).generationId
      : undefined;
  return {
    domain: [lo, hi],
    ticks,
    marks,
    gaps,
    lines,
    requirement: line ? { y: y(line.value), value: line.value, bound: line.bound } : undefined,
    best,
    x,
  };
}

/** How far a measured value is inside its limit: positive passes, in the limit's unit. */
export function margin(check: { bound: 'max' | 'min'; measured: number | null; limit: number }) {
  if (check.measured === null || !Number.isFinite(check.measured)) return undefined;
  return check.bound === 'max' ? check.limit - check.measured : check.measured - check.limit;
}

export interface DesignCompareSelection {
  /** The end of the shown branch. */
  leaf: string;
  /** The two compared generations: `a` is the earlier side by convention, not by rule. */
  a: string;
  b: string;
}
/**
 * A selection that holds for this record: the given one where it still does, the last two
 * generations of the branch otherwise. `undefined` only for a record with no generation.
 */
export function designSelection(
  record: DesignRecord,
  previous?: DesignCompareSelection,
): DesignCompareSelection | undefined {
  const leaves = historyLeaves(record);
  if (!leaves.length) return undefined;
  const paths = leaves.map((leaf) => historyPath(record, leaf).map((g) => g.id));
  // A branch that grew keeps being shown: its old end is now inside the longer path.
  const at = previous ? paths.findIndex((ids) => ids.at(-1) === previous.leaf) : -1;
  const grown = previous && at < 0 ? paths.findIndex((ids) => ids.includes(previous.leaf)) : at;
  const ids = paths[Math.max(grown, 0)];
  const leaf = ids.at(-1)!;
  const keep = (id: string | undefined, fallback: string) =>
    id !== undefined && ids.includes(id) ? id : fallback;
  return {
    leaf,
    a: keep(previous?.a, ids.at(-2) ?? leaf),
    b: keep(previous?.b, leaf),
  };
}

const decisionReasons: Record<string, string> = {
  'read-only': '読み取り専用のため操作できません。',
  running: '再評価の実行中です。',
  'no-draft': 'CADの下書きを確かめられません。',
  pending: '採用済みで未保存の世代があります。保存するか、Undoで戻してください。',
  applied: 'この世代はいまのCADに適用中です。',
  unconfirmed: '要求の確認が外れています。要求を確認し直してください。',
  conditions: '要求の条件が基準の解析と合っていません。',
  'out-of-range': 'いまの設計変数の範囲に入らないため、閲覧だけできます。',
  'no-current-evaluation': '現在の評価がありません。再評価してください。',
  synthetic: '合成の評価は採用できません。実際に解いた評価が必要です。',
  'not-passing': '判定が適合ではありません。',
  stale: 'CADの下書きが基準版から変更されています。',
  candidate: '候補を再現できません。',
  'evaluation-changed': '確認中に評価が変わりました。内容を確かめ直してください。',
  'draft-changed': '確認中にCADの下書きが変わりました。内容を確かめ直してください。',
  dimension: 'CADの下書きから寸法を読めないため、確認を始められません。',
  rejected: 'この評価は却下済みです。',
  'not-saved': '保存できなかったため、記録していません。',
  'volume-unverified':
    '形状の体積をこの環境でまだ測り直していません。「設計実行」を開くと測り直します。',
  base: '解析が、設計記録の基準にした版と違います。',
};
/** Why an entry is closed, in words. A reason without words of its own is shown by its code. */
export const decisionReasonText = (reason: string) =>
  decisionReasons[reason] ?? `操作できません（${reason}）。`;
