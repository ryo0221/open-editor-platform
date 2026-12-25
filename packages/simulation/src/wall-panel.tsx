import { useEffect, useRef, useState } from 'react';
import type { SimulationRunner } from './run-panel';

type WallResult = {
  status: 'conditional' | 'thin-sample' | 'allowance-not-met' | 'unresolved';
  conditionalLowerMm: number | null;
  measuredUpperMm: number | null;
  requiredStepMm: number;
  samples?: { count: number; shortest?: { faces: number[] } };
  proof?: {
    pairs: number;
    guardedTrimJoins?: number;
    trimJoinGuardUv?: number;
    patches?: number;
    stoppedAt?: { face: number; depth: number; boxMm: [number, number][] }[];
  };
  unresolved: string[];
  stepHash: string;
  conversionCheck?: {
    mode: string;
    upperMm: number | null;
    withinAllowance?: boolean;
    faces?: unknown[];
  };
};

export function WallPanel({
  run,
  bodies,
}: {
  run: NonNullable<SimulationRunner['wallCheck']>;
  bodies: string[];
}) {
  const [selected, select] = useState(0);
  const [oblique, include] = useState(false);
  const [fields, edit] = useState({
    minimumMm: '0.24',
    conversionMm: '0',
    numericalMm: '0.0000001',
    manufacturingMm: '0',
  });
  const [reference, setReference] = useState<File>();
  const [message, show] = useState('');
  const [result, set] = useState<WallResult>();
  const job = useRef<AbortController | undefined>(undefined);
  useEffect(
    () => () => {
      job.current?.abort();
      job.current = undefined;
    },
    [],
  );
  const clear = () => {
    job.current?.abort();
    job.current = undefined;
    show('');
    set(undefined);
  };
  const valid =
    Object.values(fields).every(
      (x) => x.trim() !== '' && Number.isFinite(Number(x)) && Number(x) >= 0,
    ) && Number(fields.minimumMm) > 0;
  const start = async () => {
    if (!valid || job.current) return;
    const controller = new AbortController();
    set(undefined);
    job.current = controller;
    show('肉厚を検査中');
    try {
      let sourceStep: string | undefined;
      if (reference) {
        if (!reference.size || reference.size > 4500000) throw Error();
        const bytes = new Uint8Array(await reference.arrayBuffer());
        if (controller.signal.aborted) return;
        const chunks = [];
        for (let i = 0; i < bytes.length; i += 8192)
          chunks.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
        sourceStep = btoa(chunks.join(''));
      }
      const response = (await run(
        selected,
        {
          ...Object.fromEntries(Object.entries(fields).map(([key, v]) => [key, Number(v)])),
          oblique,
          sourceStep,
        },
        controller.signal,
      )) as WallResult;
      if (job.current !== controller) return;
      if (
        !response.stepHash ||
        (reference &&
          response.status === 'conditional' &&
          response.conversionCheck?.withinAllowance !== true) ||
        !Array.isArray(response.unresolved) ||
        !Number.isFinite(response.requiredStepMm)
      )
        throw Error();
      set(response);
      show('肉厚検査完了');
    } catch {
      if (job.current === controller) show('検査を完了できません。全域の判定を保留します。');
    } finally {
      if (job.current === controller) job.current = undefined;
    }
  };
  return (
    <details>
      <summary>STEPの最小肉厚</summary>
      <p>
        選択した立体の材料内部を通り、両端の面法線が対向する線分を調べます。空隙やボディ間の距離は対象外です。
      </p>
      <label className="simulation-field">
        対象ボディ
        <select
          value={selected}
          onChange={(e) => {
            clear();
            select(Number(e.target.value));
          }}
        >
          {bodies.map((name, i) => (
            <option key={i} value={i}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <label className="simulation-field">
        変換前の参照STEP（任意、4.5 MB以下）
        <input
          type="file"
          accept=".step,.stp"
          onChange={(event) => {
            clear();
            setReference(event.currentTarget.files?.[0]);
          }}
        />
      </label>
      <p>
        参照ファイルも検査時に送信します。凸多角形の平面を対応付け、読込頂点に基づく両方向の上限を検査します。曲面や対応不明の面は保留します。
      </p>
      {(
        [
          ['minimumMm', '必要肉厚'],
          ['conversionMm', 'CAD変換誤差'],
          ['numericalMm', '数値誤差'],
          ['manufacturingMm', '製造公差'],
        ] as const
      ).map(([k, label]) => (
        <label className="simulation-field" key={k}>
          {label} (mm)
          <input
            step="any"
            type="number"
            min="0"
            value={fields[k]}
            onChange={(e) => {
              clear();
              edit({ ...fields, [k]: e.target.value });
            }}
          />
        </label>
      ))}
      <label>
        <input
          type="checkbox"
          checked={oblique}
          onChange={(e) => {
            clear();
            include(e.target.checked);
          }}
        />
        斜交も含む（法線の内積 ≤ {oblique ? '−0.25' : '−0.5'}）
      </label>
      <p>
        誤差・公差は片面ごとの上限を入力してください。下限は対向関係と形状の位相が変わらない場合の条件付きです。
      </p>
      {job.current ? (
        <button
          type="button"
          onClick={() => {
            clear();
            show('中止');
          }}
        >
          肉厚検査を中止
        </button>
      ) : (
        <button type="button" disabled={!valid} onClick={start}>
          STEPを送信して肉厚を検査
        </button>
      )}
      <p role="status">{message}</p>
      {result && (
        <div>
          <p>
            {!reference
              ? 'CAD変換誤差は入力値を仮定（参照なし）'
              : result.conversionCheck?.upperMm == null
                ? '変換前の面対応を確認できません'
                : `変換差の上限 ${result.conversionCheck.upperMm.toPrecision(7)} mm（${result.conversionCheck.faces?.length} 面）・${result.conversionCheck.withinAllowance ? '入力公差内' : '入力公差を確認できないため保留'}`}
          </p>
          <p>STEP上の必要厚さ {result.requiredStepMm} mm</p>
          <p>
            {result.status === 'conditional' &&
            !result.unresolved.length &&
            result.conditionalLowerMm === Number(fields.minimumMm)
              ? '条件付き保証下限 ' + result.conditionalLowerMm + ' mm'
              : result.status === 'thin-sample'
                ? '必要肉厚を下回る線分を検出'
                : result.status === 'allowance-not-met'
                  ? '公差を含む必要厚さに不足'
                  : '全域の保証下限は未確定'}
          </p>
          <p>
            実測上限{' '}
            {result.measuredUpperMm == null
              ? '未取得'
              : result.measuredUpperMm.toPrecision(7) + ' mm'}
            {result.samples?.shortest && <>（面 {result.samples.shortest.faces.join(' / ')}）</>}
          </p>
          <p>
            未評価領域 {result.unresolved.length ? result.unresolved.join('、') : 'なし'}
            {result.proof && <> · 比較 {result.proof.pairs} 組</>}
          </p>
          {!!result.proof?.guardedTrimJoins && (
            <p>
              トリム端点の接続 {result.proof.guardedTrimJoins} 件。接続が各端点の周囲
              {result.proof.trimJoinGuardUv}（曲面のUV座標）内に収まることが保証の前提です。
            </p>
          )}
          {result.proof?.stoppedAt?.map((region, i) => (
            <p key={i}>
              検査停止位置 面 {region.face}、分割深さ {region.depth}、XYZ (mm){' '}
              {region.boxMm.map(([a, b]) => `[${a}, ${b}]`).join(' ')}
            </p>
          ))}
          <a
            download="wall.json"
            href={
              'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(result))
            }
          >
            肉厚検査JSON
          </a>
        </div>
      )}
    </details>
  );
}
