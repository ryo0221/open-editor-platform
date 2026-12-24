import { useEffect, useRef, useState } from 'react';
import type { CadDocument } from '@editor-platform/cad-core';
import type { replay } from './graded-check';
import CheckWorker from './graded-worker?worker';

type Result = ReturnType<typeof replay>;
const percentages = (xs: number[]) => xs.map((x) => (100 * x).toFixed(3) + '%').join(' / ');
export function GradedPanel({ cad, bodyId }: { cad: CadDocument; bodyId: string }) {
  const body = cad.bodies.find((b) => b.id === bodyId);
  const placement = cad.features.find((f) => f.id === body?.resultFeatureId);
  const source = cad.features.find((f) => f.id === placement?.inputFeatureIds[0]);
  const step =
    source?.type === 'imported'
      ? cad.assets.find((a) => a.id === source.args.sourceAssetId)?.sha256
      : undefined;
  const [message, setMessage] = useState('');
  const [result, setResult] = useState<Result>();
  const active = useRef<Worker | undefined>(undefined);
  useEffect(() => {
    setResult(undefined);
    setMessage('');
    return () => active.current?.terminate();
  }, [step]);
  if (!step) return null;
  function read(file?: File) {
    active.current?.terminate();
    const worker = new CheckWorker();
    active.current = worker;
    setResult(undefined);
    setMessage('全要素の品質と応力を検算中…');
    worker.onmessage = ({
      data,
    }: {
      data: { progress?: string; error?: string; result?: Result };
    }) => {
      if (active.current !== worker) return;
      if (data.progress) {
        setMessage(data.progress);
        return;
      }
      worker.terminate();
      setMessage(data.error ?? (file ? '検算完了' : '独立再解析完了'));
      setResult(data.result);
    };
    worker.onerror = () => {
      worker.terminate();
      setMessage('検算を完了できませんでした');
    };
    worker.postMessage({ step, file });
  }
  return (
    <details className="simulation-optimization">
      <summary>隅Rの検証 · 曲面四面体</summary>
      <p>
        試験用のR1.00 STEPで、R1.01との比較を行います。自由内壁、端面引張500 N、210
        GPa、ν=0。現在のスタディとは独立した参考値です。
      </p>
      <button type="button" onClick={() => read()}>
        独立メッシュで再解析
      </button>
      <p>
        解析サービスで両Rを各3段階求解します。保存済みの変位を検算する場合は下のファイルを選択してください。
      </p>
      <label>
        検算用データ
        <input
          type="file"
          accept=".json"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) read(f);
          }}
        />
      </label>
      <p role="status">{message}</p>
      {result && (
        <>
          <p>ミーゼス / 最大主応力 / 最大変位の順。応力はMPa、変位はmm。</p>
          {result.sides.map((s, i) => (
            <div key={i}>
              <strong>
                R{(1 + i * 0.01).toFixed(2)} mm · {s.levels.length}段階
              </strong>
              <p>
                {s.last.vm.toFixed(4)} / {s.last.principal.toFixed(4)} /{' '}
                {s.last.displacement.toExponential(4)}
              </p>
              <p>変化 {percentages(s.changes)}</p>
              <details>
                <summary>履歴と要素品質</summary>
                {s.levels.map((l) => (
                  <p key={l.h}>
                    {l.elements}要素 · 半径比 {l.radius.toFixed(3)} · 二面角 {l.angle.toFixed(2)}° ·
                    Jacobian比下限 {l.jac.toFixed(3)} · 反力 {l.reaction.toFixed(3)} N · 応力{' '}
                    {l.vm.toFixed(4)} / {l.principal.toFixed(4)}
                  </p>
                ))}
              </details>
            </div>
          ))}
          <p>境界差 {result.errors ? percentages(result.errors) : '未収束のため保留'}</p>
          <p>降伏 / 脆性引張の安全率（仮想強度各250 MPa、20°C、要求2）</p>
          {result.factors ? (
            result.factors.map((v, i) => (
              <p key={i}>
                R{(1 + i * 0.01).toFixed(2)} · {v.map((x) => x.toFixed(3)).join(' / ')}
              </p>
            ))
          ) : (
            <p>安全率は保留</p>
          )}
          <button
            type="button"
            onClick={() => {
              const a = document.createElement('a');
              a.href = URL.createObjectURL(
                new Blob([JSON.stringify(result, null, 2)], { type: 'application/json' }),
              );
              a.download = result.part + '-check.json';
              a.click();
              setTimeout(() => URL.revokeObjectURL(a.href), 1000);
            }}
          >
            検算結果を保存
          </button>
        </>
      )}
    </details>
  );
}
