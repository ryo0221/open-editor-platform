import type { FrameEvent } from './history-geometry';
import { useEffect, useState, useMemo, useCallback, useRef } from 'react';
import { playback, type PlaybackEvent } from '@editor-platform/simulation-core';
function useReducedMotion() {
  const query = '(prefers-reduced-motion: reduce)';
  const [reduced, setReduced] = useState(
    () => typeof matchMedia === 'function' && matchMedia(query).matches,
  );
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const media = matchMedia(query);
    const changed = () => setReduced(media.matches);
    media.addEventListener('change', changed);
    return () => media.removeEventListener('change', changed);
  }, []);
  return reduced;
}

export function usePlaybackClock(
  playing: boolean,
  dispatch: (event: PlaybackEvent) => void,
  intervalMs: number,
) {
  const reduced = useReducedMotion();
  useEffect(() => {
    if (!playing) return;
    const pause = () => dispatch({ type: 'stop' });
    if (reduced || document.hidden) {
      pause();
      return;
    }
    const timer = setInterval(() => dispatch({ type: 'tick' }), intervalMs);
    document.addEventListener('visibilitychange', pause);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', pause);
    };
  }, [playing, reduced, intervalMs, dispatch]);
  return reduced;
}

/**
 * For a timeline whose position and playing are held by its owner (a selection other controls
 * move too): the controls keep the clock, the speed and the buttons, and send every event to the
 * owner instead of moving the frame themselves. A `go` names the frame by its index.
 */
export interface TimelineTransport {
  playing: boolean;
  send(event: PlaybackEvent): void;
}

export function ResultTimelineControls({
  count,
  index,
  seek,
  axis,
  label,
  events,
  onEvent,
  interval = 600,
  transport,
}: {
  count: number;
  index: number;
  seek: (index: number) => void;
  axis: string;
  label: string;
  events?: FrameEvent[];
  onEvent?: (e: FrameEvent) => void;
  interval?: number;
  transport?: TimelineTransport;
}) {
  const [own, play] = useState(false);
  const owner = useRef(transport);
  owner.current = transport;
  const playing = transport?.playing ?? own;
  const [speed, setSpeed] = useState(1);
  const path = useMemo(() => Array.from({ length: count }, (_, i) => String(i)), [count]);
  const send = useCallback(
    (event: PlaybackEvent) => {
      if (owner.current) return owner.current.send(event);
      const next = playback({ index, playing, path }, event);
      play(next.playing);
      if (next.index !== index) seek(next.index);
    },
    [index, playing, path, seek],
  );
  const reduced = usePlaybackClock(playing, send, interval / speed);
  const go = (i: number) => send({ type: 'go', generationId: String(i) });
  const jump = (e?: FrameEvent) => {
    if (e) {
      send({ type: 'stop' });
      seek(e.index);
      onEvent?.(e);
    }
  };
  const prev = events?.filter((e) => e.index < index).at(-1),
    next = events?.find((e) => e.index > index);
  if (!count) return null;
  return (
    <div className="result-transport" data-frame={index} data-playing={playing}>
      <label>
        <span>
          <span>{axis}</span> · {index + 1}/{count}
        </span>
        <input
          type="range"
          aria-label={label}
          min={0}
          max={count - 1}
          value={index}
          onChange={(e) => go(+e.currentTarget.value)}
        />
      </label>
      <div>
        <button type="button" aria-label="先頭" onClick={() => go(0)}>
          ⏮
        </button>
        <button type="button" aria-label="前のコマ" onClick={() => send({ type: 'previous' })}>
          ◀
        </button>
        <button
          type="button"
          disabled={reduced || count < 2}
          onClick={() => send({ type: playing ? 'stop' : 'play' })}
        >
          {playing ? '一時停止' : '再生'}
        </button>
        <button type="button" onClick={() => go(0)}>
          停止
        </button>
        <button type="button" aria-label="次のコマ" onClick={() => send({ type: 'next' })}>
          ▶
        </button>
        <button type="button" aria-label="末尾" onClick={() => go(count - 1)}>
          ⏭
        </button>
        <select aria-label="再生速度" value={speed} onChange={(e) => setSpeed(+e.target.value)}>
          {[0.5, 1, 2, 4].map((s) => (
            <option key={s} value={s}>
              {s}×
            </option>
          ))}
        </select>
      </div>
      {!!events?.length && (
        <div className="cae-events">
          <button type="button" disabled={!prev} onClick={() => jump(prev)}>
            前の変化
          </button>
          <select aria-label="変化点" value="" onChange={(e) => jump(events[+e.target.value])}>
            <option value="" disabled>
              変化点
            </option>
            {events.map((e, i) => (
              <option value={i} key={i}>
                増分{e.index + 1} {e.label} {e.points.length}点 · {e.reason}
              </option>
            ))}
          </select>
          <button type="button" disabled={!next} onClick={() => jump(next)}>
            次の変化
          </button>
        </div>
      )}
      {reduced && <small>動きを減らす設定 · 手動送り</small>}
    </div>
  );
}

export function FrameDownload({
  index,
  axis,
  snapshot,
}: {
  index: number;
  axis: string;
  snapshot: () => unknown;
}) {
  return (
    <button
      type="button"
      onClick={() => {
        const link = document.createElement('a');
        const url = URL.createObjectURL(
          new Blob([JSON.stringify({ index, axis, frame: snapshot() })], {
            type: 'application/json',
          }),
        );
        link.href = url;
        link.download = 'frame-' + (index + 1) + '.json';
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 0);
      }}
    >
      表示フレームJSON
    </button>
  );
}
