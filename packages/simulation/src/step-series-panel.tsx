import { useEffect, useRef, useState } from 'react';
import type { SimulationDocument, SimulationStaticStudy } from '@editor-platform/simulation-core';
import { stepControlInput, type Allowables, type independentAssessment } from './independent';
import { ResultWorkspace, type StudyFrame } from './result-workspace';
import { errorLabels, errorMeasures, type ErrorMeasure, type SeparatedError } from './step-errors';
import {
  compareLoadCases,
  strengthModes,
  type LoadCaseComparison,
  type LoadCaseId,
  type LoadVerdict,
  type StrengthMode,
} from './load-case-series';
import { stepLoadCases } from './load-cases';
import {
  forLoadCase,
  seriesShapes,
  solveStepSeries,
  stepSeriesFrames,
  stepSeriesGrid,
  stepSeriesVariants,
  trialsOf,
  type SeriesSummary,
  type StepSeriesComparison,
  type SeriesShape,
  type StepSeriesAnswers,
  type StepSeriesPost,
  type StepVariant,
} from './step-series';
import {
  seriesStageCount,
  solverVersions,
  stepSeriesStore,
  type KeptStages,
  type StepSeriesStore,
} from './step-series-store';
import { storedStudy, type StudyEntry } from './study-archive';
import { solveWorkBounds } from './work-bounds';
import { WorkBoundsRun } from './work-bounds-panel';
import { seriesChart, seriesChartSize, seriesKeys, type SeriesKey } from './step-series-chart';

const names: Record<SeriesKey, string> = {
  reference: '基準形状',
  sensitivity: '感度試験（節点移動）',
  independent: '変更STEPの独立再解析',
};
const units: Record<ErrorMeasure, string> = {
  vonMises: 'MPa',
  principal: 'MPa',
  displacement: 'mm',
};
const verdicts: Record<SeparatedError['verdict'], string> = {
  within: '✓ 許容差以内',
  exceeded: '✕ 許容差を超過',
  unresolved: '？ 判断できない',
};
const percent = (v: number | null, signed = false) =>
  v === null ? '未評価' : (signed && v > 0 ? '+' : '') + (v * 100).toFixed(3) + '%';
const number = (v: number | null) => (v === null ? '未評価' : v.toPrecision(6));
const place = (p: number[]) => p.map((x) => x.toFixed(2)).join(', ');

function Mark({ series, x, y }: { series: SeriesKey; x: number; y: number }) {
  const shape = {
    className: 'step-series-mark',
    'data-series': series,
  };
  if (series === 'reference') return <circle {...shape} cx={x} cy={y} r={4} />;
  if (series === 'sensitivity') return <rect {...shape} x={x - 4} y={y - 4} width={8} height={8} />;
  return <path {...shape} d={`M${x} ${y - 5.5}L${x + 5} ${y + 4}H${x - 5}Z`} />;
}

function Chart({
  measure,
  series,
  tolerance,
}: {
  measure: ErrorMeasure;
  series: Record<SeriesKey, SeriesSummary | undefined>;
  tolerance: number;
}) {
  const count = series.reference?.levels.length ?? 0;
  const [column, look] = useState(count - 1);
  const { width, height, pad } = seriesChartSize;
  const g = seriesChart(measure, series, tolerance);
  const half = g.columns.length > 1 ? (g.columns[1]! - g.columns[0]!) / 2 : width / 2;
  return (
    <figure className="step-series-chart" data-measure={measure}>
      <figcaption>
        <strong>{errorLabels[measure]}</strong> 基準の最細段との差（%）
      </figcaption>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={errorLabels[measure] + 'の収束グラフ。値は下の表にもあります'}
      >
        <rect
          className="step-series-band"
          x={pad.left}
          width={width - pad.left - pad.right}
          y={g.band.top}
          height={g.band.bottom - g.band.top}
        />
        {g.ticks.map((t) => (
          <g key={t.value}>
            <line
              className="design-chart-grid"
              x1={pad.left}
              x2={width - pad.right}
              y1={t.y}
              y2={t.y}
            />
            <text className="design-chart-tick" x={pad.left - 5} y={t.y + 3} textAnchor="end">
              {t.value}
            </text>
          </g>
        ))}
        {g.columns.map((x, i) => (
          <text
            key={i}
            className="design-chart-tick"
            x={x}
            y={height - pad.bottom + 14}
            textAnchor="middle"
          >
            {series.reference!.levels[i]!.size}
          </text>
        ))}
        <text
          className="design-chart-tick"
          x={(pad.left + width - pad.right) / 2}
          y={height - 4}
          textAnchor="middle"
        >
          要素寸法 mm（右ほど細かい）
        </text>
        <line
          className="step-series-cross"
          x1={g.columns[column]}
          x2={g.columns[column]}
          y1={pad.top}
          y2={height - pad.bottom}
        />
        {g.lines.map((l) => (
          <g key={l.key}>
            {l.runs.map((points) => (
              <polyline
                key={points}
                className="step-series-line"
                data-series={l.key}
                points={points}
              />
            ))}
            {l.points.map((p, i) => p && <Mark key={i} series={l.key} x={p.x} y={p.y} />)}
          </g>
        ))}
        {g.columns.map((x, i) => (
          <rect
            key={i}
            className="design-chart-hit"
            data-column={i}
            x={x - half}
            y={0}
            width={2 * half}
            height={height}
            onPointerEnter={() => look(i)}
            onClick={() => look(i)}
          />
        ))}
      </svg>
      <p className="step-series-readout">
        {series.reference?.levels[column]?.size} mm：
        {g.lines.map((l) => {
          const p = l.points[column];
          return (
            <span key={l.key}>
              <i className="step-series-key" data-series={l.key} /> {names[l.key]}{' '}
              {p ? (p.value > 0 ? '+' : '') + p.value.toFixed(3) + '%' : '未評価'}
            </span>
          );
        })}
      </p>
    </figure>
  );
}

function Safety({ title, summary }: { title: string; summary: SeriesSummary | undefined }) {
  const factor = (r: SeriesSummary['yield']) =>
    'factor' in r && r.factor !== undefined ? r.factor.toFixed(3) + ' · ' + r.result : r.result;
  return (
    <tr>
      <th scope="row">{title}</th>
      <td>{summary ? factor(summary.yield) : '未評価'}</td>
      <td>{summary ? factor(summary.brittle) : '未評価'}</td>
      <td>{summary?.holds.length ? summary.holds.join(' / ') : summary ? '—' : '系列なし'}</td>
    </tr>
  );
}

const standings: Record<LoadVerdict, string> = {
  pass: '✓ 指定基準内',
  fail: '✕ 指定基準未達',
  held: '？ 保留',
  outside: '— 適用外',
};
const modeKeys = Object.keys(strengthModes) as StrengthMode[];
const loadLabel = (id: LoadCaseId) => stepLoadCases.find((c) => c.id === id)!.label;

/** Every load on one shape in one table: the verdicts, the hardest one, and why others wait. */
function Loads({
  result,
  shape,
  load,
  chooseLoad,
}: {
  result: LoadCaseComparison;
  shape: SeriesShape;
  load: LoadCaseId;
  chooseLoad: (load: LoadCaseId) => void;
}) {
  const s = result.shapes.find((x) => x.shape === shape);
  if (!s) return null;
  return (
    <section className="step-series-loads" aria-label={s.label + 'の荷重条件ごとの判定'}>
      <p>
        <strong>{s.label}</strong>（全 {s.loads.length} 条件）：
        {modeKeys.map((m) => strengthModes[m] + ' ' + standings[s.verdicts[m]]).join('、')}。
        {s.worst ? (
          <>
            最も厳しい条件は<strong>{loadLabel(s.worst)}</strong>
            {s.close.length > 0 && (
              <>（{s.close.map(loadLabel).join('・')}との差は、メッシュによるばらつきの範囲内）</>
            )}
          </>
        ) : (
          '最も厳しい条件は、強度と全条件の応力がそろうまで決められません'
        )}
        。
      </p>
      <div className="step-series-scroll">
        <table className="simulation-levels" aria-label={s.label + 'の荷重条件'}>
          <thead>
            <tr>
              <th scope="col">荷重条件</th>
              <th scope="col">応力 / 強度</th>
              {modeKeys.map((m) => (
                <th scope="col" key={m}>
                  {strengthModes[m]}
                </th>
              ))}
              <th scope="col">保留の理由</th>
            </tr>
          </thead>
          <tbody>
            {s.loads.map((l) => (
              <tr key={l.load} data-load={l.load} data-worst={l.load === s.worst || undefined}>
                <th scope="row">
                  <button
                    type="button"
                    aria-pressed={l.load === load}
                    onClick={() => chooseLoad(l.load)}
                  >
                    {l.label}
                  </button>
                  {l.load === s.worst && <small>最も厳しい</small>}
                </th>
                <td>{l.use ? `${(l.use.value * 100).toFixed(2)}%` : '未評価'}</td>
                {modeKeys.map((m) => {
                  const { verdict, factor } = l.modes[m];
                  return (
                    <td key={m}>
                      {/* The words of the mark are in the line above; a phone shows both columns. */}
                      {factor === undefined
                        ? standings[verdict]
                        : factor.toFixed(3) + ' ' + standings[verdict][0]}
                    </td>
                  );
                })}
                <td>{l.holds.join(' / ') || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** Which shape and which load the tables, the graphs and the 3D view show. */
export function LoadCaseView({
  result,
  chosen,
  choose,
  load,
  chooseLoad,
  open,
}: {
  result: LoadCaseComparison;
  chosen: StepVariant;
  choose: (variant: StepVariant) => void;
  load: LoadCaseId;
  chooseLoad: (load: LoadCaseId) => void;
  open?: () => void;
}) {
  const now = result.loads.find((l) => l.id === load);
  if (!now) return null;
  return (
    <section className="step-series" aria-label="荷重条件ごとの判定">
      <label>
        比較する変更案
        <select value={chosen} onChange={(e) => choose(e.target.value as StepVariant)}>
          {Object.entries(stepSeriesVariants).map(([id, v]) => (
            <option key={id} value={id}>
              {v.label}
            </option>
          ))}
        </select>
      </label>
      {([chosen, 'reference'] as const).map((shape) => (
        <Loads key={shape} {...{ result, shape, load, chooseLoad }} />
      ))}
      <p>
        応力 /
        強度は、最細段の応力が強度の何%かを示し、荷重条件の順位だけに使います。安全率ではありません。右の2列は安全率で、✓は指定基準内、✕は指定基準未達です。「適用外」は、圧縮が引張より大きく、引張の強度では判定できない状態です。
      </p>
      <label>
        詳しく見る荷重条件
        <select value={load} onChange={(e) => chooseLoad(e.target.value as LoadCaseId)}>
          {result.loads.map((l) => (
            <option key={l.id} value={l.id}>
              {l.label}
            </option>
          ))}
        </select>
      </label>
      <p>
        {now.label}：合力 ({now.force.join(', ')}) N、荷重面の重心まわりのモーメント (
        {now.moment.join(', ')}) N·mm
      </p>
      <StepSeriesView result={now.comparison} chosen={chosen} open={open} />
      <a
        download="load-case-step-series.json"
        href={
          'data:application/json;charset=utf-8,' +
          encodeURIComponent(JSON.stringify(result, null, 2))
        }
      >
        全荷重条件の比較をJSONで保存
      </a>
    </section>
  );
}

export function StepSeriesView({
  result,
  chosen,
  open,
}: {
  result: StepSeriesComparison;
  chosen: StepVariant;
  open?: () => void;
}) {
  const variant = result.variants.find((v) => v.variant === chosen) ?? result.variants[0];
  if (!variant) return null;
  const series = {
    reference: result.reference as SeriesSummary,
    sensitivity: variant.sensitivity,
    independent: variant.independent,
  };
  return (
    <section className="step-series" aria-label="3系列の比較">
      {open && (
        <button type="button" onClick={open}>
          最細段の応力・変位・変形を3Dで比較
        </button>
      )}
      <div className="step-series-scroll">
        <table className="simulation-levels step-series-safety" aria-label="安全率と判定">
          <thead>
            <tr>
              <th scope="col">系列</th>
              <th scope="col">降伏</th>
              <th scope="col">脆性引張</th>
              <th scope="col">保留の理由</th>
            </tr>
          </thead>
          <tbody>
            {seriesKeys.map((k) => (
              <Safety key={k} title={names[k]} summary={series[k]} />
            ))}
          </tbody>
        </table>
      </div>
      <p className="step-series-legend">
        {seriesKeys.map((k) => (
          <span key={k}>
            <svg width="20" height="12" viewBox="0 0 20 12" aria-hidden="true">
              <line className="step-series-line" data-series={k} x1="0" x2="20" y1="6" y2="6" />
              <Mark series={k} x={10} y={6} />
            </svg>{' '}
            {names[k]}
          </span>
        ))}
        <span>
          <i className="step-series-band-key" /> 基準から±{result.tolerance * 100}%
        </span>
      </p>
      <div className="step-series-charts">
        {errorMeasures.map((m) => (
          <Chart key={m} measure={m} series={series} tolerance={result.tolerance} />
        ))}
      </div>
      <div className="step-series-scroll">
        <table className="simulation-levels" aria-label="誤差の内訳">
          <caption>形状とメッシュの影響（最細段）</caption>
          <thead>
            <tr>
              <th scope="col">指標</th>
              <th scope="col">独立STEPの差</th>
              <th scope="col">±{result.tolerance * 100}%の判定</th>
              <th scope="col">うち形状の影響</th>
              <th scope="col">残り（再メッシュ・変形方法）</th>
              <th scope="col">離散化の幅 基準 / 変更</th>
              <th scope="col">幅を含む差</th>
              <th scope="col">形状差とメッシュ誤差</th>
            </tr>
          </thead>
          <tbody>
            {errorMeasures.map((m) => {
              const e = variant.errors[m];
              return (
                <tr key={m}>
                  <th scope="row">{errorLabels[m]}</th>
                  <td>{percent(e.independent, true)}</td>
                  <td>{verdicts[e.verdict]}</td>
                  <td>{percent(e.shape, true)}</td>
                  <td>{percent(e.remesh, true)}</td>
                  <td>
                    {percent(e.reference)} / {percent(e.changed)}
                  </td>
                  <td>{percent(e.upper)}</td>
                  <td>
                    {e.distinguishable === null
                      ? '未評価'
                      : e.distinguishable
                        ? '区別できる'
                        : '区別できない'}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <details>
        <summary>段ごとの数値</summary>
        {seriesKeys.map((k) => (
          <div className="step-series-scroll" key={k}>
            <table className="simulation-levels" aria-label={names[k] + 'の段ごとの数値'}>
              <caption>{names[k]}</caption>
              <thead>
                <tr>
                  <th scope="col">寸法 mm</th>
                  <th scope="col">要素数</th>
                  <th scope="col">体積 mm³</th>
                  {errorMeasures.map((m) => (
                    <th scope="col" key={m}>
                      {errorLabels[m]} {units[m]}
                    </th>
                  ))}
                  <th scope="col">ミーゼス最大の位置 mm</th>
                  <th scope="col">その位置の要素寸法 mm</th>
                  <th scope="col">検査</th>
                </tr>
              </thead>
              <tbody>
                {series[k]?.levels.map((l) => (
                  <tr key={l.mesh}>
                    <td>{l.size}</td>
                    <td>{l.elements}</td>
                    <td>{l.volume.toFixed(3)}</td>
                    {errorMeasures.map((m) => (
                      <td key={m}>{number(l[m])}</td>
                    ))}
                    <td>{place(l.vonMisesPoint)}</td>
                    <td>{l.peakSizeMm.toFixed(2)}</td>
                    <td>
                      {l.checks
                        .filter((c) => !c.pass)
                        .map((c) => c.name)
                        .join(', ') || '全て合格'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </details>
      <p>
        離散化の幅は最後の3段と最細段の差の最大で、観測した範囲です。真の誤差の上界ではありません。対応点の移動{' '}
        {variant.boundary.lowerMm.toPrecision(5)}〜{variant.boundary.upperMm.toPrecision(5)} mm。
      </p>
    </section>
  );
}

/** The frames of one comparison, each with the reader of its own detail. */
async function finestFrames(
  store: StepSeriesStore,
  doc: SimulationDocument,
  studyId: string,
  solved: StepSeriesAnswers,
  values: Allowables,
  variant: StepVariant,
  load: LoadCaseId,
  versus?: LoadCaseId,
): Promise<StudyFrame[]> {
  const base = solved.reference.rows.at(-1);
  const [moved] = trialsOf(base?.trials, variant);
  const own = solved.variants.find((v) => v.variant === variant)?.series.rows.at(-1);
  const under = async (load: LoadCaseId, whole: boolean) => {
    const [reference, sensitivity, independent] = await Promise.all([
      whole ? store.skin('reference', 'own', base, load) : undefined,
      whole ? store.skin('reference', variant, moved, load) : undefined,
      store.skin(variant, 'own', own, load),
    ]);
    if ((whole && !reference) || !independent) throw Error('表面のデータがありません');
    const details = new Map(
      [reference, sensitivity, independent].flatMap((s) =>
        s ? [[s.source.sampling.frameId, s.detail] as const] : [],
      ),
    );
    const asked = stepLoadCases.find((c) => c.id === load)!;
    return stepSeriesFrames(
      doc,
      studyId,
      forLoadCase(solved, asked),
      values,
      variant,
      {
        reference: reference?.source,
        sensitivity: sensitivity?.source,
        independent: independent.source,
      },
      asked,
    ).map((f) => ({ ...f, detail: details.get(f.mesh) }));
  };
  // Two loads are compared on one shape: the changed STEP, which is what is judged.
  return versus
    ? [...(await under(load, false)), ...(await under(versus, false))]
    : under(load, true);
}

/**
 * Holds the skins only while it is mounted. State of the panel itself would keep the last ones
 * until its next render, because React keeps the previous state of a mounted component.
 */
function FinestView({
  read,
  name,
  load,
  chooseLoad,
  worst,
  tell,
  close,
}: {
  read: (load: LoadCaseId, versus?: LoadCaseId) => Promise<StudyFrame[]>;
  name: string;
  load: LoadCaseId;
  chooseLoad: (load: LoadCaseId) => void;
  worst?: LoadCaseId;
  tell: (text: string) => void;
  close: () => void;
}) {
  const [versus, compareWith] = useState<LoadCaseId>();
  const other = versus === load ? undefined : versus;
  const [shown, show] = useState<{ frames: StudyFrame[]; load: LoadCaseId; other?: LoadCaseId }>();
  useEffect(() => {
    let current = true;
    tell('3D表示を準備中');
    read(load, other).then(
      (frames) => {
        if (!current) return;
        show({ frames, load, other });
        tell('');
      },
      (e: unknown) => {
        if (!current) return;
        tell(
          `3D表示なし：${e instanceof Error ? e.message : '読み込めません'}。最初から解析し直すと取得できます`,
        );
        close();
      },
    );
    // An answer to the choice before is dropped. Another variant or strength mounts this anew
    // (`key` below), so the name always belongs to the frames.
    return () => {
      current = false;
    };
  }, [load, other]);
  if (!shown) return null;
  const option = (id: LoadCaseId) => (
    <option key={id} value={id}>
      {loadLabel(id)}
      {id === worst && '（最も厳しい）'}
    </option>
  );
  return (
    <ResultWorkspace
      name={name}
      frames={shown.frames}
      close={close}
      pairOf={shown.other && [loadLabel(shown.load), loadLabel(shown.other)]}
      tools={
        <>
          <select
            aria-label="荷重条件"
            value={load}
            onChange={(e) => chooseLoad(e.target.value as LoadCaseId)}
          >
            {stepLoadCases.map((c) => option(c.id))}
          </select>
          <select
            aria-label="比較する荷重条件"
            value={other ?? ''}
            onChange={(e) => compareWith((e.target.value || undefined) as LoadCaseId | undefined)}
          >
            <option value="">荷重を比較しない</option>
            {stepLoadCases.filter((c) => c.id !== load).map((c) => option(c.id))}
          </select>
        </>
      }
    />
  );
}

const mib = (bytes: number) => (bytes / 1024 / 1024).toFixed(1) + ' MiB';

export function StepSeriesPanel({
  doc,
  study,
  values,
  solved,
  editor,
  post,
}: {
  doc: SimulationDocument;
  study: SimulationStaticStudy;
  values: Allowables;
  solved?: StudyEntry;
  editor: ReturnType<typeof independentAssessment>;
  post: StepSeriesPost;
}) {
  const [data, save] = useState<StepSeriesAnswers>();
  const [status, tell] = useState('');
  const [busy, work] = useState(false);
  const [bounding, bound] = useState(false);
  const [kept, keep] = useState<KeptStages & { bytes: number }>();
  const [unsaved, warn] = useState('');
  const [viewing, view] = useState(false);
  const [chosen, choose] = useState<StepVariant>('shrink30');
  const [picked, chooseLoad] = useState<LoadCaseId>();
  const job = useRef<AbortController | undefined>(undefined);
  const [store] = useState(() => stepSeriesStore(doc, study.id));

  /** What is kept and still valid. The STEP service is asked only when something is kept. */
  const look = async (signal: AbortSignal) => {
    const input = stepControlInput(editor);
    const versions = solverVersions(await post('versions', {}, signal));
    const found = await store.load(input, versions);
    signal.throwIfAborted();
    return { input, versions, found };
  };
  const show = async (found: KeptStages) => keep({ ...found, bytes: await store.bytes() });
  useEffect(() => {
    const mine = new AbortController();
    job.current = mine;
    void (async () => {
      try {
        if (!(await store.any()) || mine.signal.aborted) return;
        const { found } = await look(mine.signal);
        if (job.current === mine) await show(found);
      } catch (e) {
        if (job.current === mine && !mine.signal.aborted)
          tell('保存した段は使いません：' + (e instanceof Error ? e.message : '確認できません'));
      }
    })();
    return () => job.current?.abort();
    // The panel is mounted anew for every document it is given (`key` in independent-panel).
  }, []);

  /** The kept stages for a run, with the base study kept beside them. */
  const openStages = async (signal: AbortSignal, failed: (reason: string) => void) => {
    const { input, versions, found } = await look(signal);
    if (solved) await store.base.put(storedStudy(solved)).catch((e: Error) => failed(e.message));
    return store.stages(input, versions, found, failed);
  };

  const start = async (fresh: boolean) => {
    job.current?.abort();
    const mine = new AbortController();
    job.current = mine;
    const mineStill = () => job.current === mine;
    save(undefined);
    view(false);
    warn('');
    work(true);
    // Until the store is known to be usable, the skins of this run stay in memory.
    let stages = store.unkept();
    let keeping = false;
    try {
      if (fresh) await store.clear();
      try {
        stages = await openStages(mine.signal, (reason) => mineStill() && warn(reason));
        keeping = true;
      } catch (e) {
        mine.signal.throwIfAborted();
        // Without the versions a kept stage could not be checked later: solve, keep nothing.
        warn(e instanceof Error ? e.message : '保存先を開けません');
      }
      let posted = 0;
      const answer = await solveStepSeries(
        (...request) => {
          posted++;
          return post(...request);
        },
        editor,
        mine.signal,
        (text) => mineStill() && tell(text),
        stages,
      );
      if (!mineStill() || mine.signal.aborted) return;
      save(answer);
      tell(posted ? '3系列の解析完了' : '保存した結果を復元（再求解なし）');
    } catch (e) {
      if (mineStill())
        tell(
          mine.signal.aborted
            ? '3系列の解析を中止'
            : '3系列の解析に失敗。判定保留：' + (e instanceof Error ? e.message : '応答なし'),
        );
    } finally {
      if (mineStill()) {
        work(false);
        try {
          if (keeping) await show((await look(new AbortController().signal)).found);
        } catch {
          keep(undefined);
        }
      }
    }
  };
  /** Bounds of the mean displacement, on the STEPs and in the store of the series. */
  const solveBounds = async (signal: AbortSignal, progress: (text: string) => void) => {
    bound(true);
    try {
      let stages;
      try {
        stages = await openStages(signal, warn);
      } catch (e) {
        signal.throwIfAborted();
        warn(e instanceof Error ? e.message : '保存先を開けません');
      }
      return await solveWorkBounds(post, editor, signal, progress, stages);
    } finally {
      bound(false);
      // Also after a stop: what was finished until then is kept.
      await look(new AbortController().signal).then(
        ({ found }) => show(found),
        () => keep(undefined),
      );
    }
  };
  const discard = async () => {
    try {
      await store.clear();
      keep(undefined);
      view(false);
      tell('保存した段を削除しました');
    } catch (e) {
      tell(e instanceof Error ? e.message : '削除できません');
    }
  };
  let result: LoadCaseComparison | undefined;
  let problem = '';
  try {
    result = data && compareLoadCases(doc, study.id, data, values);
  } catch (e) {
    problem = e instanceof Error ? e.message : '応答を確認できません';
  }
  // Until one is picked, the hardest load of the chosen shape is the one to look at.
  const worst = result?.shapes.find((s) => s.shape === chosen)?.worst;
  const load = picked ?? worst ?? stepLoadCases[0].id;
  const usable = kept?.rows.size ?? 0;
  const rest = seriesStageCount - usable;
  return (
    <section className="step-series-run">
      <p>
        基準・横収縮0.3 mm・体積補償0.3 mm のSTEPを、それぞれ独立に{' '}
        {stepSeriesGrid.map((g) => g.size).join(' / ')} mm で切り直し、
        {stepLoadCases.map((c) => c.label).join('・')}の {stepLoadCases.length}{' '}
        つの荷重条件を三次変位で解きます。収束と誤差が確認できた場合だけ安全率を出します。終わった段はこのブラウザに保存し、次は残りだけを解きます。
      </p>
      {busy ? (
        <button type="button" onClick={() => job.current?.abort()}>
          3系列の解析を中止
        </button>
      ) : (
        <>
          {!(data && !rest) && (
            <button type="button" disabled={bounding} onClick={() => void start(false)}>
              {!usable
                ? '3系列を多段で再解析して安全率を評価'
                : rest
                  ? `続きから解析（残り ${rest} 段）`
                  : '保存した結果を復元（再求解なし）'}
            </button>
          )}
          {usable > 0 && (
            <button type="button" disabled={bounding} onClick={() => void start(true)}>
              最初から解析し直す
            </button>
          )}
          {!!kept?.bytes && (
            <button type="button" disabled={bounding} onClick={() => void discard()}>
              保存した段を削除
            </button>
          )}
        </>
      )}
      {!busy && !!kept?.bytes && (
        <p className="step-series-kept">
          保存済み {usable} / {seriesStageCount} 段 · {mib(kept.bytes)}
          {kept.found > usable && kept.changed.length > 0 && (
            <>
              {' '}
              · {kept.changed.join('・')}が変わったため {kept.found - usable} 段は使いません
            </>
          )}
          {kept.damaged > 0 && <> · 壊れた保存 {kept.damaged} 件は使いません</>}
        </p>
      )}
      <p role="status" className="step-series-status">
        {status}
      </p>
      {unsaved && <p>この結果の一部は保存していません：{unsaved}</p>}
      {problem && <p>判定保留：{problem}</p>}
      {result && (
        <LoadCaseView
          result={result}
          {...{ chosen, choose, load, chooseLoad }}
          open={busy ? undefined : () => view(true)}
        />
      )}
      <WorkBoundsRun
        kept={kept?.bounds.size === seriesShapes.length}
        blocked={busy}
        solve={solveBounds}
      />
      {viewing && data && (
        <FinestView
          key={JSON.stringify([chosen, values])}
          read={(...loads) => finestFrames(store, doc, study.id, data, values, chosen, ...loads)}
          {...{ load, chooseLoad, worst }}
          name={'3系列の最細段 · ' + stepSeriesVariants[chosen].label}
          tell={tell}
          close={() => view(false)}
        />
      )}
    </section>
  );
}
