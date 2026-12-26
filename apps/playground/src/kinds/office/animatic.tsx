import { useState } from 'react';
import { canonicalJson } from '@editor-platform/artifact-core';
import { AnimaticPlayback } from './animatic-playback';
import { isStructuredData, type StructuredData } from '@editor-platform/structured-data/model';
import { time } from '@editor-platform/video-core';
import { savedAnimationCatalog } from '../../animation-library';
import { inspectLedger } from '../../app/film-ledger';
import { buildAnimatic, pinTake } from '../../app/film-ledger-animatic';
import type { SurfaceHost } from '../surface-host';

type Props = { host: SurfaceHost; content: StructuredData; shot: boolean };
export default function Animatic({ host, content, shot }: Props) {
  const [row, setRow] = useState('');
  const [pin, setPin] = useState('');
  const [selection, setSelection] = useState('');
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
      // Start at the beginning when the projection changes, including edits to shot order.
      return (
        <AnimaticPlayback
          key={canonicalJson([selection, fps, content.rows])}
          resolved={resolved}
          fps={fps}
        />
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
