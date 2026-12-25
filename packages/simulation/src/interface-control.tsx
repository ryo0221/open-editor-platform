import { useEffect, useState, useRef } from 'react';

const examples = {
  strips: {
    model: 'strips',
    area: 1,
    maxCompression: 0.005,
    E: 200000,
    length: 20,
    kt: 4000,
    mu: 0.25,
    gaps: [0, 0.003],
    path: [
      [0.002, 0],
      [0.002, 0.01],
      [0, 0.01],
      [0.004, 0.01],
    ],
  },
  cantilevers: {
    model: 'cantilevers',
    E: 70000,
    width: 20,
    arm: 3,
    crack: 20,
    loads: [50, 500],
    GIc: 0.3,
    GIIc: 0.8,
    eta: 1.5,
    source: 'synthetic N/mm',
  },
};
type Report = {
  laminate?: {
    cases: {
      modeII: number;
      experimentalPeakN: number;
      onsetN: number;
      relativeDifference: number;
      converged: boolean;
    }[];
  };
  notch?: {
    dcb?: {
      widthMm: number;
      openingDeg: number;
      radiusMm: number;
      loadConverged: boolean;
      levels: { angleDeg: number; angularLoadN: number }[];
      relativeLoadError: number;
      angleErrorDeg: number;
      experimentalN: number[];
    }[];
    specimens: {
      radiusMm: number;
      angleDeg: number;
      assumedHoleRadiusMm: number;
      experimentalN: number[] | null;
      converged: boolean;
      maximumRelativeChanges: number[];
      levels: { pointLoadN: number; xMm: number; hoopMPaPerN: number }[];
    }[];
  };
  strips?: { pressure: number; shear: number; state: string; opening: number }[][];
  results?: { G: number[]; onsetMultiplier: number; unstableMultiplier: number | null }[];
};
export function InterfaceControl({
  post,
}: {
  post: (data: unknown, signal: AbortSignal) => Promise<unknown>;
}) {
  const [input, edit] = useState(JSON.stringify(examples.strips, null, 2));
  const [report, save] = useState<Report>();
  const [message, set] = useState('');
  const active = useRef<AbortController | undefined>(undefined);
  useEffect(
    () => () => {
      active.current?.abort();
      active.current = undefined;
    },
    [],
  );
  function change(s: string) {
    edit(s);
    save(undefined);
    set('');
  }
  async function run() {
    const job = new AbortController();
    active.current = job;
    set('計算中');
    save(undefined);
    try {
      const data = (await post(JSON.parse(input), job.signal)) as Report;
      if (
        data.laminate?.cases.length !== 5 &&
        !data.strips?.length &&
        !data.results?.length &&
        data.notch?.specimens.length !== 10
      )
        throw Error();
      if (job === active.current) {
        save(data);
        set('対照計算完了');
      }
    } catch {
      if (job === active.current) set('条件・収束・サービスを確認してください。判定保留');
    } finally {
      if (job === active.current) active.current = undefined;
    }
  }
  const last = report?.results?.at(-1);
  return (
    <details>
      <summary>接触・き裂の対照試験</summary>
      <p>
        完全接着した実部品とは別の試験片です。合成値の例を編集し、同一サイトのNGSolveに送信します。実部品の剥離・進展・寿命判定は保留です。
      </p>
      <fieldset disabled={message === '計算中'} style={{ minWidth: 0 }}>
        <button type="button" onClick={() => change(JSON.stringify(examples.strips, null, 2))}>
          部分接触の例
        </button>
        <button type="button" onClick={() => change(JSON.stringify(examples.cantilevers, null, 2))}>
          初期き裂の例
        </button>
        <button type="button" onClick={() => change(JSON.stringify({ model: 'pmma-ct' }))}>
          PMMA切欠き試験
        </button>
        <button type="button" onClick={() => change(JSON.stringify({ model: 'as4-peek' }))}>
          AS4/PEEK 層間剥離試験
        </button>
        <p>
          単位
          N、mm、MPa。接触は各棒の隙間と押込み・横移動の履歴。き裂は直線前縁、開口・軸力の順で荷重を指定し、靱性は
          N/mm。
        </p>
        <textarea
          aria-label="対照試験入力"
          value={input}
          rows={9}
          style={{ width: '100%' }}
          onChange={(e) => change(e.target.value)}
        />
        <button type="button" onClick={() => void run()}>
          対照計算を実行
        </button>
      </fieldset>
      <p>{message}</p>
      {report?.strips?.map((s, i) => (
        <p key={i}>
          棒 {i + 1} ·{' '}
          {s
            .map(
              (p) =>
                (p.state === 'open' ? '離間' : p.state === 'slide' ? '滑り' : '固着') +
                ' ' +
                p.pressure.toFixed(2) +
                ' MPa',
            )
            .join(' → ')}
        </p>
      ))}
      {report?.laminate && (
        <section aria-label="層間剥離照合">
          <h4>AS4/PEEK 層間剥離</h4>
          <p>
            NASA/TM-2002-211737
            表2〜5。直線前縁の梁モデルで計算した進展開始と実験最大荷重を比較。実部品の破断荷重と安全率は保留。
          </p>
          {report.laminate.cases.map((r) => (
            <p key={r.modeII}>
              モードII {Math.round(100 * r.modeII)}% · 実験最大 {r.experimentalPeakN.toFixed(2)} N ·{' '}
              {r.converged
                ? '解析開始荷重 ' +
                  r.onsetN.toFixed(2) +
                  ' N · 差 ' +
                  (100 * r.relativeDifference).toFixed(2) +
                  '%'
                : '未収束'}
            </p>
          ))}
        </section>
      )}
      {report?.notch && (
        <section aria-label="PMMA切欠き照合">
          <h4>PMMA・CT試験片の有限距離応力</h4>
          <p>
            出典 DOI 10.3390/polym13173017。厚さ5 mm、平面応力、引張強度26.5
            MPa、切欠き深さは先端まで15 mm。先端の前方0.35 mmで評価。ピン穴径と支持方法は仮定です。
          </p>
          <p>
            線形換算荷重は実験と差があるため参考値です。旧鋭角形状のピーク安全率は保留し、この結果を転用しません。
          </p>
          {report.notch.specimens.map((row, i) => {
            const p = row.levels.at(-1)!;
            return (
              <p key={i}>
                開き角 {row.angleDeg}°・隅R {row.radiusMm}・穴R {row.assumedHoleRadiusMm} mm、1
                N当たりの周方向応力 {p.hoopMPaPerN.toFixed(5)} MPa。最終2段の最大変化率{' '}
                {row.maximumRelativeChanges
                  .slice(-2)
                  .map((x) => (100 * x).toFixed(3) + '%')
                  .join(' / ')}
                。換算 {row.converged ? p.pointLoadN.toFixed(2) + ' N' : '保留'}、実験{' '}
                {row.experimentalN ? row.experimentalN.join(' / ') + ' N' : 'なし'}
              </p>
            );
          })}
          {report.notch.dcb && (
            <details>
              <summary>DCB試験片の破壊荷重と進展開始角の照合</summary>
              <p>
                同論文の表2と比較。幅の半分を切欠き深さとし、穴R3 mm、溝幅上限10
                mmを仮定。角度は左右を区別しない絶対値です。荷重の分割収束と実験の一致を別々に確認してください。
              </p>
              {report.notch.dcb.map((r, i) => {
                const p = r.levels.at(-1)!;
                return (
                  <p key={i}>
                    幅{r.widthMm} mm・開き角{r.openingDeg}°・隅R{r.radiusMm} mm。換算{' '}
                    {r.loadConverged ? p.angularLoadN.toFixed(2) + ' N' : '保留'}、実験{' '}
                    {r.experimentalN.join(' / ')} N。平均との差{' '}
                    {(100 * r.relativeLoadError).toFixed(2)}%。開始角{' '}
                    {Math.abs(p.angleDeg).toFixed(1)}°、平均との差 {r.angleErrorDeg.toFixed(1)}
                    °。安全率は保留。
                  </p>
                );
              })}
            </details>
          )}
        </section>
      )}
      {last && (
        <p>
          G I・G II {last.G.map((v) => v.toPrecision(4)).join(' / ')} N/mm · 進展開始倍率{' '}
          {last.onsetMultiplier.toFixed(3)} · 不安定化倍率{' '}
          {last.unstableMultiplier?.toFixed(3) ?? '保留'}
        </p>
      )}
      {report && (
        <a
          download="interface-control.json"
          href={'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(report))}
        >
          対照条件と結果を保存
        </a>
      )}
    </details>
  );
}
