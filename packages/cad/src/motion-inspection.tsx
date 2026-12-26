import { useEffect, useRef, useState } from 'react';
import {
  cadSweepLimits,
  motionStateAt,
  type CadDocument,
  type CadMotion,
  type CadSweepReport,
} from '@editor-platform/cad-core';
import type { CadAssembly } from './assembly';

export function MotionInspection({
  assembly,
  doc,
  draft,
  disabled,
  seek,
}: {
  assembly: CadAssembly;
  doc: CadDocument;
  draft: CadMotion;
  disabled: boolean;
  seek: (ms: number) => void;
}) {
  const [divisions, setDivisions] = useState(4);
  const [report, setReport] = useState<CadSweepReport>();
  const [coarse, setCoarse] = useState(false);
  const [hitIndex, setHitIndex] = useState(0);
  const [note, setNote] = useState('');
  const [running, setRunning] = useState(false);
  const active = useRef<AbortController | undefined>(undefined);
  const samples = 1 + draft.steps.length * divisions;
  const saved = doc.motions?.some((m) => JSON.stringify(m) === JSON.stringify(draft));
  useEffect(() => {
    setReport(undefined);
    setNote('');
    setRunning(false);
    return () => {
      active.current?.abort();
      active.current = undefined;
      assembly.highlightInterference(undefined);
    };
  }, [assembly, doc, draft, divisions]);
  async function run() {
    if (disabled || samples > cadSweepLimits.samples || active.current) return;
    const ctrl = new AbortController();
    active.current = ctrl;
    setRunning(true);
    setReport(undefined);
    setNote('');
    assembly.highlightInterference(undefined);
    try {
      let start = 0;
      const times = [0];
      for (const step of draft.steps) {
        for (let i = 1; i <= divisions; i++) times.push(start + (step.durationMs * i) / divisions);
        start += step.durationMs;
      }
      // The sweep accepts caller-defined sample IDs. Use the editor's millisecond positions.
      const points = times.map((tick) => {
        const state = motionStateAt(doc, draft, tick);
        if (!state) throw Error('参照する姿勢を確認してください。');
        return {
          tick,
          values: Object.fromEntries(state.values),
          ...(state.mounts ? { mounts: { ...state.mounts } } : {}),
        };
      });
      const result = await assembly.checkInterferenceAlong(points, ctrl.signal);
      if (ctrl.signal.aborted) return;
      if ('error' in result) throw Error(result.error);
      if (result.content !== doc) throw Error('組立が更新されました。再検査してください。');
      setCoarse(result.coarse);
      setHitIndex(0);
      setReport(result.report);
    } catch (error) {
      if (!ctrl.signal.aborted)
        setNote('検査できません。部品の読込と姿勢を確認してください。 ' + String(error));
    } finally {
      if (active.current === ctrl) {
        active.current = undefined;
        setRunning(false);
        if (ctrl.signal.aborted) setNote('検査を中止しました。');
      }
    }
  }
  return (
    <details className="cad-form">
      <summary>補間中の干渉</summary>
      <p className="cad-muted">
        {saved ? '組立に記録された経路' : '編集中の試験経路'} ・
        メッシュ上のサンプル検査です。時点間の非干渉は保証しません。
      </p>
      <div className="cad-row">
        <label>
          区間の分割数
          <select
            disabled={running}
            value={divisions}
            onChange={(e) => setDivisions(Number(e.target.value))}
          >
            {[1, 4, 10, 20].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <button
          type="button"
          disabled={running || disabled || samples > cadSweepLimits.samples}
          onClick={() => void run()}
        >
          {samples} 時点を検査
        </button>
        {running && (
          <>
            <progress aria-label="干渉検査中" />
            <button type="button" onClick={() => active.current?.abort()}>
              検査を中止
            </button>
          </>
        )}
      </div>
      {samples > cadSweepLimits.samples && (
        <p>分割数を下げてください。上限は {cadSweepLimits.samples} 時点です。</p>
      )}
      {note && <p role="status">{note}</p>}
      {report?.status === 'refused' && (
        <p role="alert">
          検査未完了 {report.code} ・ {report.tick} ms
        </p>
      )}
      {report?.status === 'ok' && (
        <>
          <p role="status">
            {coarse ? '簡易メッシュを含む近似検査' : '標準メッシュの検査'} ・ {report.samples} 時点
            ・ 所見 {report.hits.length} 時点 ・ 未検査 {report.unchecked.length} 部品 ・
            無効な許容範囲 {report.stale.length} 件 ・ 持ち替えの跳び {report.jumps.length} 件
          </p>
          {report.hits.length > 0 && (
            <label>
              所見の時刻
              <select
                value={hitIndex}
                disabled={disabled}
                onChange={(e) => {
                  const index = Number(e.target.value);
                  setHitIndex(index);
                  assembly.highlightInterference(undefined);
                  seek(report.hits[index]!.tick);
                }}
              >
                {report.hits.map((hit, i) => (
                  <option key={hit.tick} value={i}>
                    {Number(hit.tick.toFixed(3))} ms ・ {hit.findings.length} 件
                  </option>
                ))}
              </select>
            </label>
          )}
          {report.hits.slice(hitIndex, hitIndex + 1).map((h) => (
            <div key={h.tick} className="cad-row">
              {h.findings.map((f, i) => (
                <button
                  key={i}
                  disabled={disabled}
                  type="button"
                  onClick={() => {
                    seek(h.tick);
                    assembly.highlightInterference([f.a, f.b]);
                  }}
                >
                  {Number(h.tick.toFixed(3))} ms ・ {f.a.join('/') || '本体'} ↔{' '}
                  {f.b.join('/') || '本体'} ・{' '}
                  {f.kind === 'unknown' ? '判定不能' : f.kind === 'contain' ? '包含' : '交差'}
                </button>
              ))}
            </div>
          ))}
          <button type="button" onClick={() => assembly.highlightInterference(undefined)}>
            強調を解除
          </button>
        </>
      )}
    </details>
  );
}
