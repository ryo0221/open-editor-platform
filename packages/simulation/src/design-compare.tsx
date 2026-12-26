/**
 * The generations of a design record, side by side (docs/autonomous-design/
 * comparison-history-design.md): one chart per measure, the same values as a table, and the
 * difference of the two chosen generations. Read-only: nothing here changes the record or a CAD
 * document, and every value shown is the record's, through `displayMeasure`.
 */
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import {
  compareGenerations,
  displayMeasure,
  evaluationHistory,
  generationState,
  historyEntries,
  historyLeaves,
  historyPath,
  historyWindow,
  metricSeries,
  playback,
  requirementLine,
  type DesignRecord,
  type GenerationState,
  type MeasureName,
  type PlaybackEvent,
  type ResolvedDesignInputs,
  type ConvergenceJudgement,
} from '@editor-platform/simulation-core';
import {
  axisLabels,
  branchLabel,
  chartGeometry,
  chartWindowText,
  chartSize,
  designSelection,
  type DesignCompareSelection,
  margin,
  measureLabels,
  measureTitle,
  missingLabels,
  requirementText,
  stateLabel,
  verdictMark,
} from './design-chart';
import {
  compareWords,
  generationSourceLabel,
  historyWords,
  provenanceLabels,
  resultReasonText,
} from './design-words';
import { DesignCompare3D, missingSentence } from './design-compare-3d';
import { DesignReplay3D } from './design-replay-3d';
import { DesignDecisions, type DesignDecisionPorts } from './design-decision';
import { DesignReplay } from './design-replay';
import type { GenerationViewSource } from './design-view';
import { deltaText } from './design-summary';
import { DesignVerdictSummary } from './design-verdict';
import { awayProps, TabStrip } from './tabs';

export type { DesignDecisionPorts };

/** Up to this many points a missing value is named on the chart itself. */
const gapWords = 12;
/** #432: the parts of the history, one at a time beside the summary and the 3D view. */
type Part = keyof typeof compareWords.part;
const parts = (Object.keys(compareWords.part) as Part[]).map((id) => ({
  id,
  label: compareWords.part[id],
}));
/** A screen too narrow for two shapes side by side starts with one 3D view. */
const narrowScreen = () =>
  typeof matchMedia === 'function' && matchMedia('(max-width: 760px)').matches;
/**
 * #432: the shapes are seen whole before any scrolling. What stands above the first 3D view
 * (the summary, whose height follows its words) is measured, and the room the screen has left
 * under it is given to the styles as `--design-view-room`; the styles keep their own bounds.
 */
function useStageRoom() {
  const stage = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = stage.current;
    if (!el || typeof ResizeObserver !== 'function') return;
    const measure = () => {
      const view = el.querySelector<HTMLElement>('.simulation-viewport');
      if (!view) return;
      // Where the view is on the page, whatever is scrolled and in whichever box.
      let top = 0;
      for (let at: HTMLElement | null = view; at; at = at.offsetParent as HTMLElement | null)
        top += at.offsetTop;
      el.style.setProperty('--design-view-room', `${Math.round(window.innerHeight - top)}px`);
    };
    // The summary, the controls and the captions are children of the stage: when any of them
    // changes its height the view below it has another room.
    const seen = new ResizeObserver(measure);
    for (const child of el.children) seen.observe(child);
    seen.observe(document.documentElement);
    measure();
    addEventListener('resize', measure);
    return () => {
      seen.disconnect();
      removeEventListener('resize', measure);
    };
  });
  return stage;
}
const charted: MeasureName[] = ['mass', 'max-displacement', 'yield-safety-factor'];
/** A raw record value on a cell, for checking the screen against the record. */
const raw = (value: number | null | undefined) =>
  value === null || value === undefined ? { 'data-missing': '' } : { 'data-value': String(value) };

export { decisionReasonText, designSelection, type DesignCompareSelection } from './design-chart';
export type { GenerationViewSource } from './design-view';

export function DesignCompare({
  record,
  resolved,
  synthetic,
  view3d,
  replayIntervalMs,
  decisions,
  judgement,
  records,
  selection: controlled,
  onSelection,
}: {
  record: DesignRecord;
  resolved: ResolvedDesignInputs;
  /** The record is an example made by hand: said on screen, and never offered for adoption. */
  synthetic?: boolean;
  /**
   * With it, the two compared generations are shown in 3D. The material is the Host's, addressed
   * by the record's Artifact and version.
   */
  view3d?: { recordId: string; recordVersion: string; source: GenerationViewSource };
  /** The pause between generations while playing (2 s by default). */
  replayIntervalMs?: number;
  /**
   * The Host's ports for re-evaluating, adopting and rejecting the generation looked at (比較先).
   * Without them the record is only read.
   */
  decisions?: DesignDecisionPorts;
  /** #395: the version of the convergence judgement the record's analysis is judged by. */
  judgement?: ConvergenceJudgement;
  /** The Host's own parts about the record as a whole (its file, its checks): the last part. */
  records?: ReactNode;
  selection?: DesignCompareSelection;
  onSelection?(selection: DesignCompareSelection): void;
}) {
  const [own, setOwn] = useState<DesignCompareSelection>();
  const [side, setSide] = useState<'a' | 'b'>('b');
  // #432: the comparison takes the room of the base CAD view (the Host's layout hides that view
  // while this is set), and gives it back on request. View state only.
  const [wide, setWide] = useState(!!view3d);
  // #375: the branch in one 3D view, a frame per generation, in place of the two panes.
  const [single, setSingle] = useState(narrowScreen);
  // Which of the compared pair the one 3D view shows.
  const [shownSide, setShownSide] = useState<'a' | 'b'>('b');
  const [part, setPart] = useState<Part>('compare');
  // #374: the changed dimension whose faces are marked in 3D, and those that moved a picked face.
  const [faceFocus, setFaceFocus] = useState<{
    generationId: string;
    focus?: string;
    affecting: readonly string[];
  }>();
  // Held against the record of this render: a record that gains its first generation, or is
  // replaced by one with other generations, never leaves a selection that is not in it.
  const selection = useMemo(
    () => designSelection(record, controlled ?? own),
    [record, controlled, own],
  );
  const view = useMemo(() => {
    if (!selection) return undefined;
    const path = historyPath(record, selection.leaf);
    const states = new Map<string, GenerationState>(
      path.map((g) => [g.id, generationState(evaluationHistory(record, resolved, g.id))]),
    );
    const like = states.get(selection.b)?.current ? selection.b : undefined;
    // The list and the selectors hold the whole branch; only the charts are limited, to a
    // window that holds the generation looked at.
    const window = historyWindow(path, selection.b);
    const series = charted.map((metric) =>
      metricSeries(record, resolved, metric, window.shown, like),
    );
    return {
      path,
      states,
      series,
      window,
      // Every generation of the record, shown on this branch where it is on it.
      entries: historyEntries(record, resolved, selection.leaf),
      issue: evaluationHistory(record, resolved, path[0].id).conditionsIssue,
    };
  }, [record, resolved, selection]);
  // Replay moves the compared pair along the branch: each generation beside the one before it.
  // It is this view's state only, and the same pair the selectors and the charts show.
  const [playing, setPlayingState] = useState(false);
  // Read by a tick that was already on its way when the replay was stopped: it moves nothing.
  const live = useRef(false);
  const setPlaying = useCallback((next: boolean) => {
    live.current = next;
    setPlayingState(next);
  }, []);
  const replay = useCallback(
    (event: PlaybackEvent) => {
      if (!selection || (event.type === 'tick' && !live.current)) return;
      const ids = historyPath(record, selection.leaf).map((g) => g.id);
      const next = playback(
        { path: ids, index: Math.max(ids.indexOf(selection.b), 0), playing },
        event,
      );
      setPlaying(next.playing);
      const b = ids[next.index];
      const moved = { leaf: selection.leaf, a: ids[Math.max(next.index - 1, 0)], b };
      if (b !== selection.b || (event.type !== 'stop' && moved.a !== selection.a)) {
        setOwn(moved);
        onSelection?.(moved);
      }
    },
    [record, selection, playing, onSelection, setPlaying],
  );
  if (!selection || !view) return <p className="simulation-note">世代がありません。</p>;
  const { path, states, series, window, entries, issue } = view;
  // A choice made by hand is kept: it stops the replay, which would move it at the next tick.
  const select = (next: DesignCompareSelection) => {
    setPlaying(false);
    setOwn(next);
    onSelection?.(next);
  };
  const choose = (id: string, to = side) => select({ ...selection, [to]: id });
  const leaves = historyLeaves(record);
  const ids = path.map((g) => g.id);
  const move = (e: KeyboardEvent, to: 'a' | 'b') => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    const at = ids.indexOf(selection[to]);
    if (!step || at < 0) return;
    e.preventDefault();
    choose(ids[Math.min(Math.max(at + step, 0), ids.length - 1)], to);
  };
  const compared = compareGenerations(record, resolved, selection.a, selection.b);
  // A choice made for another generation says nothing of the one looked at now.
  const faces = faceFocus?.generationId === selection.b ? faceFocus : undefined;
  const other = series[0].otherConditions;
  const { width: W, height: H, pad } = chartSize;
  const stage = useStageRoom();

  return (
    <section
      className="design-compare"
      aria-label="世代の比較"
      data-wide={wide || undefined}
      data-part={part}
    >
      <div className="design-compare-stage" ref={stage}>
        <DesignVerdictSummary
          record={record}
          resolved={resolved}
          a={selection.a}
          b={selection.b}
          judgement={judgement}
        />
        {view3d && (
          <div className="design-compare-size">
            <div
              className="design-compare-layout"
              role="radiogroup"
              aria-label={compareWords.layout}
            >
              {[false, true].map((one) => (
                <label key={String(one)}>
                  <input
                    type="radio"
                    name="design-compare-layout"
                    checked={single === one}
                    onChange={() => setSingle(one)}
                  />
                  {one ? compareWords.single : compareWords.pair}
                </label>
              ))}
            </div>
            <button
              type="button"
              className="design-compare-base"
              aria-pressed={!wide}
              onClick={() => setWide(!wide)}
            >
              {wide ? compareWords.narrow : compareWords.wide}
            </button>
          </div>
        )}
        {view3d && single && selection.a !== selection.b && (
          <div
            className="design-compare-layout design-compare-shown"
            role="radiogroup"
            aria-label={compareWords.shown}
          >
            {(['a', 'b'] as const).map((to) => (
              <label key={to}>
                <input
                  type="radio"
                  name="design-compare-shown"
                  checked={shownSide === to}
                  onChange={() => setShownSide(to)}
                />
                {selection[to]}
                <small>{compareWords.shownSide[to]}</small>
              </label>
            ))}
          </div>
        )}
        {view3d && single && (
          <DesignReplay3D
            record={record}
            resolved={resolved}
            recordId={view3d.recordId}
            recordVersion={view3d.recordVersion}
            source={view3d.source}
            // The frames are the whole branch; the view holds a fixed block of it at a time.
            path={path}
            index={path.findIndex((g) => g.id === selection[shownSide])}
            layout={wide ? 'wide' : 'panel'}
            missingText={missingSentence}
          />
        )}
        {view3d && !single && (
          <DesignCompare3D
            comparable={compared.comparable}
            record={record}
            resolved={resolved}
            recordId={view3d.recordId}
            recordVersion={view3d.recordVersion}
            source={view3d.source}
            a={selection.a}
            b={selection.b}
            layout={wide ? 'wide' : 'panel'}
            changeFaces={
              view3d.source.variant
                ? {
                    focus: faces?.focus,
                    // One of them is shown; all of them are named in the list of changes.
                    picked: (affecting, focus) =>
                      setFaceFocus({ generationId: selection.b, focus, affecting }),
                    clear: () => setFaceFocus(undefined),
                  }
                : undefined
            }
          />
        )}
      </div>
      <div className="design-compare-side">
        <TabStrip
          label={compareWords.parts}
          tabs={parts}
          chosen={part}
          onChoose={(next) => {
            // The replay's controls leave with their part: it stops rather than run unseen.
            setPlaying(false);
            setPart(next);
          }}
        />
        <div className="design-compare-part" data-part="compare" {...awayProps(part !== 'compare')}>
          {synthetic && (
            <p className="simulation-note design-compare-synthetic" role="note">
              合成例です。数値は手で作ったもので、解析の結果ではありません。表示専用で、採用はできません。
            </p>
          )}
          {issue && (
            <p className="simulation-note" role="alert" data-issue={issue}>
              要求の条件が基準の解析と合っていないため、現在の評価はありません（{issue}）。
            </p>
          )}
          {leaves.length > 1 && (
            <label className="simulation-field">
              <span>枝</span>
              <select
                aria-label="枝"
                value={selection.leaf}
                onChange={(e) => {
                  const next = historyPath(record, e.currentTarget.value).map((g) => g.id);
                  const keep = (id: string) => (next.includes(id) ? id : next.at(-1)!);
                  select({
                    leaf: e.currentTarget.value,
                    a: keep(selection.a),
                    b: keep(selection.b),
                  });
                }}
              >
                {leaves.map((id) => (
                  <option key={id} value={id}>
                    {branchLabel(historyPath(record, id).map((g) => g.id))}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="design-compare-sides" role="group" aria-label="比較する2世代">
            {(['a', 'b'] as const).map((to) => (
              <label key={to} className="simulation-field">
                <span>{to === 'a' ? '比較元' : '比較先'}</span>
                <select
                  aria-label={to === 'a' ? '比較元の世代' : '比較先の世代'}
                  value={selection[to]}
                  onFocus={() => setSide(to)}
                  onKeyDown={(e) => move(e, to)}
                  onChange={(e) => choose(e.currentTarget.value, to)}
                >
                  {path.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.id}（{verdictMark(states.get(g.id)!.current?.verdict ?? null).label}）
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>

          <DesignReplay
            record={record}
            resolved={resolved}
            path={path}
            state={{ path: ids, index: Math.max(ids.indexOf(selection.b), 0), playing }}
            dispatch={replay}
            intervalMs={replayIntervalMs}
            changeFaces={
              view3d?.source.variant && !single
                ? {
                    focus: faces?.focus,
                    affecting: faces?.affecting ?? [],
                    choose: (focus) =>
                      setFaceFocus({ generationId: selection.b, focus, affecting: [] }),
                  }
                : undefined
            }
          />

          {decisions && (
            <DesignDecisions
              // Another generation starts clean: no confirmation or message of the one before it.
              key={selection.b}
              onConfirming={() => setPlaying(false)}
              record={record}
              resolved={resolved}
              generationId={selection.b}
              ports={decisions}
              judgement={judgement}
            />
          )}
        </div>
        <div className="design-compare-part" data-part="trend" {...awayProps(part !== 'trend')}>
          <div className="design-compare-charts">
            {window.limited && (
              <p
                className="simulation-note design-chart-window"
                role="note"
                data-total={window.total}
                data-from={window.shown[0].id}
                data-to={window.shown.at(-1)!.id}
              >
                {chartWindowText(window.total, window.shown[0].id, window.shown.at(-1)!.id)}
              </p>
            )}
            {series.map((s) => {
              const line = requirementLine(record, s.metric);
              const g = chartGeometry(s, line);
              const text = requirementText(s.metric, line);
              const summary = s.points
                .map((p) =>
                  p.value === undefined
                    ? `${p.generationId} ${missingLabels[p.missing ?? 'no-value']}`
                    : `${p.generationId} ${displayMeasure(s.metric, p.value).text} ${verdictMark(p.verdict).label}`,
                )
                .join('、');
              return (
                <figure key={s.metric} className="design-chart" data-metric={s.metric}>
                  <figcaption>
                    <strong>{measureTitle(s.metric)}</strong>
                    {text && (
                      <span className="design-chart-requirement-text">
                        要求: {text}
                        {line && line.constraints > 1
                          ? `（${line.constraints}件の制約のうち最も厳しい値）`
                          : ''}
                      </span>
                    )}
                    {s.metric === 'mass' && (
                      <span>目的: 最小化{g.best ? `（適合で最軽量: ${g.best}）` : ''}</span>
                    )}
                  </figcaption>
                  <svg
                    viewBox={`0 0 ${W} ${H}`}
                    role="img"
                    aria-label={`${measureTitle(s.metric)}: ${summary}`}
                  >
                    <rect
                      className="design-chart-frame"
                      x={pad.left}
                      y={pad.top}
                      width={W - pad.left - pad.right}
                      height={H - pad.top - pad.bottom}
                    />
                    {g.ticks.map((t) => (
                      <g key={t.value}>
                        <line
                          className="design-chart-grid"
                          x1={pad.left}
                          x2={W - pad.right}
                          y1={t.y}
                          y2={t.y}
                        />
                        <text
                          className="design-chart-tick"
                          x={pad.left - 4}
                          y={t.y + 3}
                          textAnchor="end"
                        >
                          {t.value}
                        </text>
                      </g>
                    ))}
                    {g.requirement && (
                      <line
                        className="design-chart-requirement"
                        data-requirement={g.requirement.value}
                        x1={pad.left}
                        x2={W - pad.right}
                        y1={g.requirement.y}
                        y2={g.requirement.y}
                      />
                    )}
                    {g.lines.map((points) => (
                      <polyline key={points} className="design-chart-line" points={points} />
                    ))}
                    {axisLabels(s.points.length)
                      .map((at) => s.points[at])
                      .map((p) => (
                        <text
                          key={p.generationId}
                          className="design-chart-tick"
                          x={g.x(p.index)}
                          y={H - 4}
                          textAnchor="middle"
                        >
                          {p.generationId}
                        </text>
                      ))}
                    {g.gaps.map((gap) => (
                      <text
                        key={gap.generationId}
                        className="design-chart-gap"
                        data-generation={gap.generationId}
                        data-missing={gap.reason}
                        aria-label={`${gap.generationId}: ${missingLabels[gap.reason]}`}
                        x={gap.x}
                        y={H - pad.bottom - 3}
                        textAnchor={
                          gap.index === 0
                            ? 'start'
                            : gap.index === s.points.length - 1
                              ? 'end'
                              : 'middle'
                        }
                      >
                        {/* Many missing values side by side: a dot each; the word stays in the label. */}
                        {s.points.length > gapWords ? '·' : missingLabels[gap.reason]}
                      </text>
                    ))}
                    {g.marks.map((m) => {
                      const chosen =
                        m.generationId === selection.b
                          ? 'b'
                          : m.generationId === selection.a
                            ? 'a'
                            : undefined;
                      return (
                        <g
                          key={m.generationId}
                          className="design-chart-mark"
                          data-generation={m.generationId}
                          data-verdict={m.verdict ?? 'none'}
                          data-chosen={chosen}
                          data-best={g.best === m.generationId || undefined}
                          onClick={() => choose(m.generationId)}
                        >
                          <title>{`${m.generationId}: ${displayMeasure(s.metric, s.points[m.index].value).text}（${verdictMark(m.verdict).label}）`}</title>
                          <circle className="design-chart-hit" cx={m.x} cy={m.y} r={11} />
                          <text x={m.x} y={m.y + 4} textAnchor="middle">
                            {verdictMark(m.verdict).mark}
                          </text>
                        </g>
                      );
                    })}
                  </svg>
                </figure>
              );
            })}
            <p className="simulation-note design-chart-key">
              {(['pass', 'fail', 'hold', 'error'] as const).map((v) => (
                <span key={v}>
                  {verdictMark(v).mark} {verdictMark(v).label}
                </span>
              ))}
              <span>点を選ぶと{side === 'a' ? '比較元' : '比較先'}に入ります。</span>
            </p>
            {other.length > 0 && (
              <p className="simulation-note" data-other-conditions={other.join(' ')}>
                別の荷重条件で評価した世代（同じ線には載せません）: {other.join('、')}
              </p>
            )}
          </div>

          <div className="design-compare-scroll">
            <table className="design-compare-levels design-compare-table" aria-label="世代の一覧">
              <thead>
                <tr>
                  <th scope="col">世代</th>
                  <th scope="col">判定</th>
                  <th scope="col">状態</th>
                  {charted.map((m) => (
                    <th key={m} scope="col">
                      {measureTitle(m)}
                    </th>
                  ))}
                  <th scope="col">要求との差</th>
                  <th scope="col">理由</th>
                </tr>
              </thead>
              <tbody>
                {path.map((gen) => {
                  const state = states.get(gen.id)!;
                  const e = state.current;
                  const mark = verdictMark(e?.verdict ?? null);
                  const chosen =
                    gen.id === selection.b ? 'b' : gen.id === selection.a ? 'a' : undefined;
                  return (
                    <tr key={gen.id} data-generation={gen.id} data-chosen={chosen}>
                      <th scope="row">
                        <button
                          type="button"
                          className="design-compare-pick"
                          aria-pressed={chosen !== undefined}
                          onClick={() => choose(gen.id)}
                        >
                          {gen.id}
                        </button>
                        <small>{generationSourceLabel(gen)}</small>
                      </th>
                      <td data-verdict={e?.verdict ?? 'none'}>
                        {mark.mark} {mark.label}
                        {e && <small>{provenanceLabels[e.provenance]}</small>}
                      </td>
                      <td data-state={state.kind} data-attempt={state.attempt}>
                        {stateLabel(state)}
                      </td>
                      {charted.map((m) => {
                        const value = e?.measures[m].value;
                        const shown = displayMeasure(m, value);
                        return (
                          <td key={m} data-metric={m} {...raw(value)}>
                            {shown.text}
                          </td>
                        );
                      })}
                      <td>
                        {e?.checks.length
                          ? e.checks.map((c) => {
                              const d = margin(c);
                              return (
                                <span
                                  key={c.constraintId}
                                  className="design-compare-margin"
                                  data-metric={c.metric}
                                  data-limit={c.limit}
                                  {...raw(d)}
                                >
                                  {measureLabels[c.metric]}{' '}
                                  {d === undefined ? '—' : deltaText(c.metric, d)}
                                </span>
                              );
                            })
                          : '—'}
                      </td>
                      <td>
                        {[...(e?.reasons ?? []), ...gen.geometry.reasons]
                          .filter((r, i, a) => a.indexOf(r) === i)
                          .map(resultReasonText)
                          .join('、') || '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="design-compare-scroll">
            <table className="design-compare-levels design-compare-diff" aria-label="2世代の差">
              <caption>
                {selection.a} → {selection.b}
              </caption>
              <thead>
                <tr>
                  <th scope="col">項目</th>
                  <th scope="col">{selection.a}</th>
                  <th scope="col">{selection.b}</th>
                  <th scope="col">差</th>
                </tr>
              </thead>
              <tbody>
                {compared.dimensions.map((d) => (
                  <tr key={d.parameterId} data-parameter={d.parameterId}>
                    <th scope="row">
                      {d.name} ({d.unit})
                    </th>
                    <td {...raw(d.a)}>{d.a ?? '—'}</td>
                    <td {...raw(d.b)}>{d.b ?? '—'}</td>
                    <td {...raw(d.delta)}>
                      {d.delta === undefined
                        ? '—'
                        : `${d.delta > 0 ? '+' : d.delta < 0 ? '−' : '±'}${Math.abs(Number(d.delta.toFixed(6)))}`}
                    </td>
                  </tr>
                ))}
                {compared.measures.map((m) => (
                  <tr key={m.metric} data-metric={m.metric}>
                    <th scope="row">{measureTitle(m.metric)}</th>
                    <td {...raw(m.a)}>{displayMeasure(m.metric, m.a).text}</td>
                    <td {...raw(m.b)}>{displayMeasure(m.metric, m.b).text}</td>
                    <td {...raw(m.delta)}>{deltaText(m.metric, m.delta)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!compared.comparable && (
              <p className="simulation-note" role="note">
                2世代の荷重条件が異なるため、指標の差は出しません。
              </p>
            )}
          </div>
        </div>
        <div className="design-compare-part" data-part="record" {...awayProps(part !== 'record')}>
          {records}
          <div className="design-compare-scroll design-compare-all">
            <p className="simulation-note">{historyWords.allNote}</p>
            <table
              className="design-compare-levels design-compare-table"
              aria-label={historyWords.all}
            >
              <thead>
                <tr>
                  <th scope="col">世代</th>
                  <th scope="col">親</th>
                  <th scope="col">判定</th>
                  <th scope="col">状態</th>
                  <th scope="col">判断</th>
                  <th scope="col">理由</th>
                </tr>
              </thead>
              <tbody>
                {entries.map(({ generation: gen, state, leaf, decisions: made, reasons }) => {
                  const mark = verdictMark(state.current?.verdict ?? null);
                  const here =
                    gen.id === selection.b ? 'b' : gen.id === selection.a ? 'a' : undefined;
                  return (
                    <tr
                      key={gen.id}
                      data-generation={gen.id}
                      data-chosen={here}
                      data-branch={leaf}
                      data-on-branch={path.some((g) => g.id === gen.id)}
                    >
                      <th scope="row">
                        <button
                          type="button"
                          className="design-compare-pick"
                          aria-pressed={here !== undefined}
                          aria-label={historyWords.show(gen.id)}
                          onClick={() => {
                            select(
                              leaf === selection.leaf
                                ? { ...selection, b: gen.id }
                                : { leaf, a: gen.parent ?? gen.id, b: gen.id },
                            );
                            // Shown where it is looked at: its reasons and operations.
                            setPart('compare');
                          }}
                        >
                          {gen.id}
                        </button>
                        <small>{generationSourceLabel(gen)}</small>
                      </th>
                      <td>{gen.parent ?? '—'}</td>
                      <td data-verdict={state.current?.verdict ?? 'none'}>
                        {mark.mark} {mark.label}
                      </td>
                      <td data-state={state.kind} data-attempt={state.attempt}>
                        {stateLabel(state)}
                      </td>
                      <td data-decisions={made.map((d) => d.action).join(' ')}>
                        {made.map((d) => historyWords.decision[d.action]).join('、') || '—'}
                      </td>
                      <td>{reasons.map(resultReasonText).join('、') || '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {record.rejectedProposals.length > 0 && (
              <>
                <p className="simulation-note">{historyWords.refusedNote}</p>
                <ul className="design-compare-refused" aria-label={historyWords.refused}>
                  {record.rejectedProposals.map((p, i) => (
                    <li key={i} data-proposer={p.proposer} data-parent={p.parent ?? ''}>
                      {historyWords.refusedLine(
                        p.proposer,
                        p.parent,
                        p.reasons.map(resultReasonText).join('、'),
                      )}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
