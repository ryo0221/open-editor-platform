import { useEffect, useRef, useState } from 'react';
import type { SimulationDocument, SimulationStaticStudy } from '@editor-platform/simulation-core';
import type { Allowables, independentAssessment } from './independent';
import { errorLabels, errorMeasures, type ErrorMeasure, type SeparatedError } from './step-errors';
import {
  compareStepSeries,
  solveStepSeries,
  stepSeriesGrid,
  type SeriesSummary,
  type StepSeriesComparison,
  type StepSeriesData,
  type StepVariant,
} from './step-series';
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

export function StepSeriesView({ result }: { result: StepSeriesComparison }) {
  const [chosen, choose] = useState<StepVariant>('shrink30');
  const variant = result.variants.find((v) => v.variant === chosen) ?? result.variants[0];
  if (!variant) return null;
  const series = {
    reference: result.reference as SeriesSummary,
    sensitivity: variant.sensitivity,
    independent: variant.independent,
  };
  return (
    <section className="step-series" aria-label="3系列の比較">
      <label>
        比較する変更案
        <select value={variant.variant} onChange={(e) => choose(e.target.value as StepVariant)}>
          {result.variants.map((v) => (
            <option key={v.variant} value={v.variant}>
              {v.label}
            </option>
          ))}
        </select>
      </label>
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
      <a
        download="independent-step-series.json"
        href={
          'data:application/json;charset=utf-8,' +
          encodeURIComponent(JSON.stringify(result, null, 2))
        }
      >
        3系列の比較をJSONで保存
      </a>
    </section>
  );
}

export function StepSeriesPanel({
  doc,
  study,
  values,
  editor,
  post,
  actions,
}: {
  doc: SimulationDocument;
  study: SimulationStaticStudy;
  values: Allowables;
  editor: ReturnType<typeof independentAssessment>;
  post: (path: 'variant' | 'audit', data: unknown, signal: AbortSignal) => Promise<unknown>;
  actions: unknown;
}) {
  const [data, save] = useState<StepSeriesData>();
  const [status, tell] = useState('');
  const [busy, work] = useState(false);
  const job = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => job.current?.abort(), []);
  const start = async () => {
    const mine = new AbortController();
    job.current = mine;
    save(undefined);
    work(true);
    try {
      const solved = await solveStepSeries(post, editor, actions, mine.signal, (text) => {
        if (job.current === mine) tell(text);
      });
      if (job.current !== mine || mine.signal.aborted) return;
      save(solved);
      tell('3系列の解析完了');
    } catch (e) {
      if (job.current === mine)
        tell(
          mine.signal.aborted
            ? '3系列の解析を中止'
            : '3系列の解析に失敗。判定保留：' + (e instanceof Error ? e.message : '応答なし'),
        );
    } finally {
      if (job.current === mine) work(false);
    }
  };
  let result: StepSeriesComparison | undefined;
  let problem = '';
  try {
    result = data && compareStepSeries(doc, study.id, data, values);
  } catch (e) {
    problem = e instanceof Error ? e.message : '応答を確認できません';
  }
  return (
    <section className="step-series-run">
      <p>
        基準・横収縮0.3 mm・体積補償0.3 mm のSTEPを、それぞれ独立に{' '}
        {stepSeriesGrid.map((g) => g.size).join(' / ')} mm
        で切り直し、三次変位で解きます。収束と誤差が確認できた場合だけ安全率を出します。
      </p>
      {busy ? (
        <button type="button" onClick={() => job.current?.abort()}>
          3系列の解析を中止
        </button>
      ) : (
        <button type="button" onClick={() => void start()}>
          3系列を多段で再解析して安全率を評価
        </button>
      )}
      <p role="status" className="step-series-status">
        {status}
      </p>
      {problem && <p>判定保留：{problem}</p>}
      {result && <StepSeriesView result={result} />}
    </section>
  );
}
