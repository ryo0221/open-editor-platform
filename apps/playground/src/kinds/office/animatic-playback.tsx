import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { canonicalJson } from '@editor-platform/artifact-core';
import { prepareAnimation2, type AnimationEmbed2 } from '@editor-platform/animation-core/v2';
import { useAnimationPlayer2 } from '@editor-platform/animation/player-v2';
import { createPreviewTransport } from '@editor-platform/animation-player/transport';
import { frameTime, time, multiply, type VideoContentV3 } from '@editor-platform/video-core';
import { animaticFrame } from '../../app/film-ledger-animatic';

/** The Host owns the playhead. Seek the existing player without fetching assets on each frame. */
function Picture({
  embed,
  tick,
  fail,
}: {
  embed: AnimationEmbed2;
  tick: number;
  fail: (error: unknown) => void;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const source = useMemo(() => prepareAnimation2(embed.snapshot), [embed.snapshot]);
  const player = useAnimationPlayer2(stage, {
    source,
    compositionId: embed.source.compositionId,
    inputs: embed.inputs,
    label: embed.label,
    initialTick: () => tick,
    onPreparing: () => {},
    onError: fail,
    onInputError: fail,
    onInputsApplied: () => {},
    onReady(p) {
      if (p.tick !== tick) p.seek(tick);
    },
  });
  useLayoutEffect(() => {
    const p = player.current;
    if (p && p.tick !== tick) {
      try {
        p.seek(tick);
      } catch (e) {
        fail(e);
      }
    }
  }, [player, tick, fail]);
  return <div ref={stage} style={{ width: '100%', maxWidth: 360, height: 'min(202px, 28dvh)' }} />;
}

export function AnimaticPlayback({ resolved, fps }: { resolved: VideoContentV3; fps: number }) {
  const [index, setIndex] = useState(0);
  const [anchor, setAnchor] = useState<number | null>(null);
  const [error, setError] = useState('');
  const length = multiply(resolved.sequence.duration, time(fps));
  const count = Math.ceil(length.value / length.timescale);
  const max = count - 1;
  useLayoutEffect(() => {
    if (anchor === null) return;
    const clock = createPreviewTransport(
      count,
      fps,
      {
        now: () => performance.now(),
        request: (cb) => requestAnimationFrame(cb),
        cancel: (id) => cancelAnimationFrame(id),
      },
      (frame) => {
        setIndex(Math.min(frame, max));
        if (frame === count) setAnchor(null);
      },
      false,
      undefined,
      anchor,
    );
    const hidden = () => {
      if (document.hidden) {
        clock.dispose();
        setAnchor(null);
      }
    };
    document.addEventListener('visibilitychange', hidden);
    clock.play();
    return () => {
      clock.dispose();
      document.removeEventListener('visibilitychange', hidden);
    };
  }, [anchor, count, max, fps]);
  function seek(frame: number) {
    setAnchor(null);
    setIndex(frame);
  }
  function fail(e: unknown) {
    setAnchor(null);
    setError(String(e));
  }
  if (error) return <span role="alert">{error} 固定版を選び直してください。</span>;
  const { embed, id, tick } = animaticFrame(resolved, frameTime(index, time(fps)));
  return (
    <div>
      <button
        type="button"
        onClick={() => {
          if (anchor !== null) {
            setAnchor(null);
            return;
          }
          const start = index === max ? 0 : index;
          setIndex(start);
          setAnchor(start);
        }}
      >
        {anchor === null ? 'Animatic 再生' : 'Animatic 一時停止'}
      </button>
      <button type="button" disabled={!index} onClick={() => seek(index - 1)}>
        前のフレーム
      </button>
      <button type="button" disabled={index === max} onClick={() => seek(index + 1)}>
        次のフレーム
      </button>
      <label
        style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', maxWidth: 360 }}
      >
        <span>
          フレーム {index + 1} / {count}
        </span>
        <input
          style={{ flex: '1 1 120px', minWidth: 0 }}
          type="range"
          min={0}
          max={max}
          value={index}
          onChange={(e) => seek(e.currentTarget.valueAsNumber)}
        />
      </label>
      <output style={{ display: 'block' }}>
        {id} · {embed.label} · {embed.source.versionId}
      </output>
      <Picture key={canonicalJson(embed.source)} embed={embed} tick={tick} fail={fail} />
    </div>
  );
}
