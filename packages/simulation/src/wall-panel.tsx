import { useEffect, useRef, useState } from 'react';
import type { SimulationRunner } from './run-panel';

type WallResult = {
  status: 'conditional' | 'thin-sample' | 'allowance-not-met' | 'unresolved';
  conditionalLowerMm: number | null;
  measuredUpperMm: number | null;
  requiredStepMm: number;
  samples?: { count: number; shortest?: { faces: number[] } };
  proof?: { pairs: number; patches?: number };
  unresolved: string[];
  stepHash: string;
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
      const response = (await run(
        selected,
        {
          ...Object.fromEntries(Object.entries(fields).map(([key, v]) => [key, Number(v)])),
          oblique,
        },
        controller.signal,
      )) as WallResult;
      if (job.current !== controller) return;
      if (
        !response.stepHash ||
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
