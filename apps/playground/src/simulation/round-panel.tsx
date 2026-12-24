import { useEffect, useRef, useState } from 'react';
import type { FacetShell } from '@editor-platform/cad-core';
import { ShellPreview } from './shell-preview';
import { downloadBlob } from '../download-blob';

type Candidate = {
  method: string;
  radius: number;
  volume: number;
  original: number;
  sha256: string;
  step: string;
  preview: FacetShell;
  sampleRadius?: number;
  edges?: number;
  cavities: number;
  passes?: number;
  compensationEdges?: number;
  compensationRadius?: number;
  shellClearance?: { mm: number; shells: number[]; points: [number, number, number][] };
  originalShellClearance?: { mm: number; shells: number[] };
};
export function RoundPanel({
  onPreview,
  shell,
  protectedFaces,
  designVolume,
}: {
  onPreview: (step: Uint8Array, radius: number) => void;
  shell: FacetShell;
  protectedFaces: number[];
  designVolume: number;
}) {
  const [radius, setRadius] = useState(1),
    [refit, setRefit] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [output, setResult] = useState<{ parts: Candidate[]; volume: number; original: number }>(),
    [index, setIndex] = useState(0);
  const result = output?.parts[index];
  const active = useRef<AbortController | null>(null);
  useEffect(() => {
    setResult(undefined);
    setError('');
    setBusy(false);
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [shell]);
  async function apply() {
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError('');
    setResult(undefined);
    try {
      const res = await fetch('/__simp-round', {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ shell, protected: protectedFaces, radius, refit }),
      });
      if (!res.headers.get('content-type')?.includes('application/json'))
        throw Error('隅R計算サービスが利用できません。');
      const value = await res.json();
      if (!res.ok || value.error) throw Error(value.error || '計算失敗');
      if (!controller.signal.aborted) {
        setIndex(0);
        setResult(
          value.parts ? value : { parts: [value], volume: value.volume, original: value.original },
        );
      }
    } catch (e) {
      if (!controller.signal.aborted) setError((e as Error).message);
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  }
  return (
    <details>
      <summary>最小隅R · 等体積のSTEP候補</summary>
      <p>
        再構成の三角形外皮を使用します。入り隅を丸め、自由な凸稜線で体積を補正します。保護面{' '}
        {protectedFaces.length} 件。
      </p>
      <fieldset disabled={busy}>
        <label>
          最小隅R (mm)
          <input
            type="number"
            min={0.001}
            max={10000}
            step="any"
            value={radius}
            onChange={(e) => {
              setRadius(Number(e.target.value));
              setResult(undefined);
              setError('');
            }}
          />
        </label>
        <label>
          <input
            type="checkbox"
            checked={refit}
            onChange={(e) => {
              setRefit(e.target.checked);
              setResult(undefined);
              setError('');
            }}
          />
          矩形両端の棒は自由曲面で再設計する
        </label>
        {refit && (
          <p>最初の交点を使い、張り出しや細部も変化します。採用前に形状を確認してください。</p>
        )}
        <button
          type="button"
          disabled={!(radius >= 0.001 && radius <= 10000)}
          onClick={() => void apply()}
        >
          隅Rを自動適用
        </button>
      </fieldset>
      {busy && (
        <button type="button" onClick={() => active.current?.abort()}>
          計算を取消
        </button>
      )}
      <p role="status">{busy ? 'OCCT で体積補正中…' : error}</p>
      {result && (
        <>
          {output && output.parts.length > 1 && (
            <>
              <p>
                全 {output.parts.length} ボディ · 合計体積率{' '}
                {((100 * output.volume) / designVolume).toFixed(4)}% · 立体ごとに確認・保存します。
              </p>
              <label>
                確認するボディ
                <select value={index} onChange={(e) => setIndex(Number(e.target.value))}>
                  {output.parts.map((p, i) => (
                    <option key={p.sha256} value={i}>
                      {i + 1} · 内殻 {p.cavities} · {p.volume.toFixed(3)} mm³
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          <ShellPreview shell={result.preview} clearance={result.shellClearance?.points} />
          <button
            type="button"
            onClick={() => onPreview(new TextEncoder().encode(result.step), result.radius)}
          >
            隅R付き立体をCADで確認
          </button>
          <p>
            {result.method} · R {result.radius} mm ·{' '}
            {result.edges === 0
              ? '変更なし'
              : result.edges
                ? '入り隅 ' + result.edges + ' 本 / 補正R ' + result.compensationRadius?.toFixed(3)
                : '標本最小R ' + result.sampleRadius?.toFixed(3)}{' '}
            {result.edges === 0 ? '' : 'mm'}
          </p>
          {result.shellClearance && result.originalShellClearance && (
            <p>
              殻間最小距離（赤線） {result.originalShellClearance.mm.toFixed(5)} →{' '}
              {result.shellClearance.mm.toFixed(5)} mm（再読込後の殻{' '}
              {result.shellClearance.shells.join(' / ')}）。同一殻の肉厚は別途確認してください。
            </p>
          )}
          {result.passes && (
            <p>
              内殻 {result.cavities} · フィレット {result.passes} 工程 · 体積補正{' '}
              {result.compensationEdges} 本
            </p>
          )}
          <p>
            外皮 → STEP {result.original.toFixed(4)} → {result.volume.toFixed(4)} mm³ · 体積率{' '}
            {((100 * result.volume) / designVolume).toFixed(4)}%
          </p>
          <p>
            CADのSTEP読込で別立体として開き、荷重・拘束・肉厚を再確認してください。元形状の安全率は引き継ぎません。
          </p>
          <button
            type="button"
            onClick={() =>
              downloadBlob(
                output && output.parts.length > 1
                  ? 'rounded-' + (index + 1) + '.step'
                  : 'rounded.step',
                new Blob([result.step], { type: 'model/step' }),
              )
            }
          >
            隅R付きSTEPを保存
          </button>
          <button
            type="button"
            onClick={() =>
              downloadBlob(
                'rounded.json',
                new Blob(
                  [
                    JSON.stringify({
                      ...result,
                      part: index + 1,
                      totalVolume: output?.volume,
                      step: undefined,
                      preview: undefined,
                      designVolume,
                      protectedFaces,
                      refit,
                    }),
                  ],
                  { type: 'application/json' },
                ),
              )
            }
          >
            隅Rの検証記録を保存
          </button>
        </>
      )}
    </details>
  );
}
