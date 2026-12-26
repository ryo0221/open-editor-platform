import { useState } from 'react';
import { canonicalJson } from '@editor-platform/artifact-core';
import { AnimationReactPlayer2 } from '@editor-platform/animation/player-v2';
import { isStructuredData, type StructuredData } from '@editor-platform/structured-data/model';
import { frameTime, time, multiply } from '@editor-platform/video-core';
import { savedAnimationCatalog } from '../../animation-library';
import { inspectLedger } from '../../app/film-ledger';
import { buildAnimatic, animaticFrame, pinTake } from '../../app/film-ledger-animatic';
import type { SurfaceHost } from '../surface-host';

type Props = { host: SurfaceHost; content: StructuredData; shot: boolean };
export default function Animatic({ host, content, shot }: Props) {
  const [row, setRow] = useState('');
  const [pin, setPin] = useState('');
  const [selection, setSelection] = useState('');
  const [frame, setFrame] = useState(0);
  const [fps, setFps] = useState(24);
  const [message, setMessage] = useState('');
  const saved = [...host.savedRecords.current.values()];
  const { sources, unavailable } = savedAnimationCatalog(saved);
  const choices = saved
    .filter((r) => r.kind === 'data')
    .flatMap((r) =>
      r.versions.flatMap((v) =>
        isStructuredData(v.content) && inspectLedger(v.content)?.shot === false
          ? [
              {
                key: canonicalJson([r.id, v.versionId, v.contentHash]),
                label: r.name + ' / ' + v.versionId,
                data: v.content,
              },
            ]
          : [],
      ),
    );
  const take = choices.find((c) => c.key === selection);
  const selected = sources.find((s) => canonicalJson(s.source) === pin);
  const current = content.rows.find((r) => r.id === row);
  const locked = host.readOnly || host.busy || current?.values.decision === '採用';
  function preview() {
    if (!take) return <span>採用済みのテイク台帳の保存版を選択してください。</span>;
    try {
      const { resolved } = buildAnimatic(content, take.data, sources, time(fps));
      const length = multiply(resolved.sequence.duration, time(fps));
      const max = Math.ceil(length.value / length.timescale) - 1;
      const index = Math.min(frame, max);
      const { embed, id, tick } = animaticFrame(resolved, frameTime(index, time(fps)));
      return (
        <div>
          <label>
            フレーム {index + 1} / {max + 1}
            <input
              type="range"
              min={0}
              max={max}
              value={index}
              onChange={(e) => setFrame(e.currentTarget.valueAsNumber)}
            />
          </label>
          <output style={{ display: 'block' }}>
            {id} · {embed.label} · {embed.source.versionId}
          </output>
          <div style={{ width: '100%', maxWidth: 360, height: 'min(202px, 28dvh)' }}>
            <AnimationReactPlayer2
              key={canonicalJson([embed.source, tick])}
              content={embed.snapshot}
              inputs={embed.inputs}
              label={embed.label}
              compositionId={embed.source.compositionId}
              posterTick={tick}
              controls={false}
            />
          </div>
        </div>
      );
    } catch (error) {
      return <span role="alert">{String(error)} 採否・固定版・尺を確認してください。</span>;
    }
  }
  return (
    <div style={{ maxHeight: '48dvh', overflow: 'auto', overflowWrap: 'anywhere' }}>
      {unavailable.map((u, i) => (
        <div key={i}>
          {u.label} {u.reason}
        </div>
      ))}
      {shot ? (
        <>
          <select
            style={{ maxWidth: '100%' }}
            aria-label="テイク台帳の保存版"
            value={selection}
            onChange={(e) => {
              setSelection(e.target.value);
              setFrame(0);
            }}
          >
            <option value="">テイク台帳の保存版</option>
            {choices.map((c) => (
              <option key={c.key} value={c.key}>
                {c.label}
              </option>
            ))}
          </select>
          <select
            aria-label="確認用フレームレート"
            value={fps}
            onChange={(e) => {
              setFps(Number(e.target.value));
              setFrame(0);
            }}
          >
            {[24, 25, 30, 60].map((n) => (
              <option key={n} value={n}>
                {n} fps
              </option>
            ))}
          </select>
          {preview()}
        </>
      ) : (
        <>
          <select
            style={{ maxWidth: '100%' }}
            aria-label="対象テイク"
            value={row}
            onChange={(e) => {
              setRow(e.target.value);
              setPin('');
              setMessage('');
            }}
          >
            <option value="">対象テイク</option>
            {content.rows.map((r) => (
              <option key={r.id} value={r.id}>
                {String(r.values.takeId)} · {String(r.values.title)}
              </option>
            ))}
          </select>
          <select
            style={{ maxWidth: '100%' }}
            aria-label="Animation の保存版"
            value={pin}
            onChange={(e) => {
              setPin(e.target.value);
              setMessage('');
            }}
          >
            <option value="">Animation の保存版</option>
            {sources.map((s) => (
              <option key={canonicalJson(s.source)} value={canonicalJson(s.source)}>
                {s.label} · {s.source.versionId}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={locked || !current || !selected || pin === current.values.animationPin}
            onClick={() => {
              try {
                if (!selected || locked) return;
                if (host.execute(pinTake(content, row, selected)))
                  setMessage('固定版を設定しました。');
              } catch (error) {
                setMessage(String(error));
              }
            }}
          >
            {current?.values.animationPin ? '固定版を変更' : '固定版を設定'}
          </button>
          {current?.values.decision === '採用' && '採用を解除してから変更してください。'}
          {message}
        </>
      )}
    </div>
  );
}
