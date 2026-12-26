import { useEffect, useRef, useState } from 'react';
import {
  outward,
  widthPercent,
  workBoundsStage,
  type CaseBounds,
  type WorkBoundsReport,
} from './work-bounds';
import { stepLoadCases } from './load-cases';
import { stepSeriesGrid } from './step-series';

/** Shown a thousand times larger than saved: mm as µm and rad as mrad. */
const kinds = {
  displacement: { label: '平均変位', unit: 'µm' },
  rotation: { label: '平均回転', unit: 'mrad' },
};
const size = stepSeriesGrid[workBoundsStage]!.size;

/**
 * The bounds of the mean displacement (docs/work-bounds.md), asked for on their own. They stand
 * beside the verdicts of the series and change none of them.
 */
export function WorkBoundsRun({
  kept,
  blocked,
  solve,
}: {
  /** All three shapes are in the store, so that nothing has to be solved. */
  kept: boolean;
  /** Another run uses the same STEPs and the same store. */
  blocked: boolean;
  solve: (signal: AbortSignal, progress: (text: string) => void) => Promise<WorkBoundsReport>;
}) {
  const [report, save] = useState<WorkBoundsReport>();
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
      const answer = await solve(mine.signal, tell);
      mine.signal.throwIfAborted();
      save(answer);
      tell('上下限の計算完了');
    } catch (e) {
      tell(
        mine.signal.aborted
          ? '上下限の計算を中止'
          : '上下限を計算できません：' + (e instanceof Error ? e.message : '応答なし'),
      );
    } finally {
      work(false);
    }
  };
  return (
    <section className="step-series" aria-label="平均変位の上下限">
      <p>
        <strong>荷重面の平均変位・平均回転の上下限</strong>
        ：最大変位、最大応力、安全率の保証ではなく、上の判定にも使いません。
      </p>
      {busy ? (
        <button type="button" onClick={() => job.current?.abort()}>
          上下限の計算を中止
        </button>
      ) : (
        !report && (
          <button type="button" disabled={blocked} onClick={() => void start()}>
            {kept
              ? '保存した上下限を表示（再求解なし）'
              : `平均変位の上下限を計算（3形状・${size} mm）`}
          </button>
        )
      )}
      <p role="status" className="work-bounds-status">
        {status}
      </p>
      {report && <WorkBoundsView report={report} />}
    </section>
  );
}

export function WorkBoundsView({ report }: { report: WorkBoundsReport }) {
  const { shapes } = report;
  const worst = (of: 'residual' | 'closure' | 'rounding') =>
    Math.max(...shapes.flatMap((s) => s.cases.map((c) => c[of]))).toExponential(1);
  return (
    <>
      <div className="step-series-scroll">
        <table className="simulation-levels work-bounds-table" aria-label="平均変位の上下限">
          <thead>
            <tr>
              <th scope="col">荷重条件</th>
              {shapes.map((s) => (
                <th scope="col" key={s.shape}>
                  {s.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {stepLoadCases.map((load, i) => (
              <tr key={load.id} data-load={load.id}>
                <th scope="row">
                  {load.label}
                  <small>{unitOf(shapes[0]?.cases[i])}</small>
                </th>
                {shapes.map((s) => (
                  <td key={s.shape}>
                    <Bounds bounds={s.cases[i]} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <dl className="work-bounds-scope" aria-label="上下限の保証範囲">
        <dt>保証する量</dt>
        <dd>荷重面の変位と回転を面全体で平均した、荷重の向きの成分</dd>
        <dt>保証する形状</dt>
        <dd>要素寸法 {size} mm の、辺がまっすぐな四面体でできた近似形状</dd>
        <dt>幅に含む誤差</dt>
        <dd>要素分割による誤差と、反復計算の残差（相対 {worst('residual')} 以下）の影響</dd>
        <dt>丸め誤差</dt>
        <dd>
          測定値は相対 {worst('rounding')} 以下。上下限を外側へ {shapes[0]?.guard.toExponential(0)}{' '}
          ずつ広げています。丸めまで含めた証明ではありません
        </dd>
        <dt>保証しないもの</dt>
        <dd>元のSTEPの曲面と近似形状との差、最大変位、最大応力、安全率</dd>
      </dl>
      <details>
        <summary>計算の内訳</summary>
        <div className="step-series-scroll">
          <table className="simulation-levels" aria-label="上下限の計算の内訳">
            <thead>
              <tr>
                <th scope="col">形状</th>
                <th scope="col">要素数</th>
                <th scope="col">近似形状の体積 mm³</th>
                <th scope="col">STEPの体積 mm³</th>
                <th scope="col">反復回数</th>
                <th scope="col">メッシュ</th>
              </tr>
            </thead>
            <tbody>
              {shapes.map((s) => (
                <tr key={s.shape}>
                  <th scope="row">{s.label}</th>
                  <td>{s.elements}</td>
                  <td>{s.volume.toFixed(3)}</td>
                  <td>{s.cadVolume.toFixed(3)}</td>
                  <td>{s.iterations}</td>
                  <td>{s.mesh.slice(0, 12)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>
          残差を消すために上限へ加えた量は、相対 {worst('closure')} 以下です。
          体積の差は形状近似の目安で、変位の誤差の上限ではありません。
        </p>
      </details>
      <a
        download="step-work-bounds.json"
        href={
          'data:application/json;charset=utf-8,' +
          encodeURIComponent(JSON.stringify(report, null, 2))
        }
      >
        上下限と保証範囲をJSONで保存
      </a>
    </>
  );
}
const unitOf = (c?: CaseBounds) =>
  c?.mean ? `${kinds[c.mean.kind].label} ${kinds[c.mean.kind].unit}` : '仕事 N·mm';

function Bounds({ bounds }: { bounds?: CaseBounds }) {
  if (!bounds) return '—';
  const range = bounds.mean?.bounds ?? bounds.work;
  const [low, high] = outward(bounds.mean ? [range[0] * 1e3, range[1] * 1e3] : range);
  return (
    <>
      {low}〜
      <br />
      {high}
      <small>幅 {widthPercent(range)}%</small>
    </>
  );
}
