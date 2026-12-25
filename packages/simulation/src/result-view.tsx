import { useMemo, useState } from 'react';
import { resultBounds, type ResultSource } from './results';

/** One world-space plane for every participating pane. Disable clipping when
 * any side lacks a field, so an uncut fallback never masquerades as a section. */
export function useResultView(sources: readonly (ResultSource | undefined)[], enabled = true) {
  const [selected, cut] = useState<0 | 1 | 2>();
  const [percent, slide] = useState(50);
  const [reverse, flip] = useState(false);
  const [opacity, fade] = useState(100);
  const bounds = useMemo(() => sources.map((s) => s && resultBounds(s)), [sources]);
  const available = enabled && bounds.length > 0 && bounds.every(Boolean);
  const axis = available ? selected : undefined;
  const section = useMemo(() => {
    if (axis === undefined) return;
    const low = Math.min(...bounds.map((b) => b!.lo[axis]!));
    const high = Math.max(...bounds.map((b) => b!.hi[axis]!));
    return { axis, offset: low + ((high - low) * percent) / 100, reverse };
  }, [axis, bounds, percent, reverse]);
  function reset() {
    cut(undefined);
    slide(50);
    flip(false);
    fade(100);
  }
  return { axis, cut, percent, slide, reverse, flip, opacity, fade, available, section, reset };
}
export function ResultViewControls({
  view,
  english = false,
  surfaceOnly = false,
}: {
  view: ReturnType<typeof useResultView>;
  english?: boolean;
  surfaceOnly?: boolean;
}) {
  const { axis, cut, percent, slide, reverse, flip, opacity, fade, section, available } = view;
  const cls = english ? 'simulation-field' : undefined;
  return (
    <>
      {available && (
        <label className={cls}>
          <span>{english ? 'Section' : '断面軸'}</span>
          <select
            aria-label={english ? 'Section axis' : '断面軸'}
            value={axis ?? 'none'}
            onChange={(e) =>
              cut(e.target.value === 'none' ? undefined : (Number(e.target.value) as 0 | 1 | 2))
            }
          >
            <option value="none">{english ? 'None' : '解除'}</option>
            {['X', 'Y', 'Z'].map((a, i) => (
              <option key={a} value={i}>
                {english ? 'Cut along ' : ''}
                {a}
              </option>
            ))}
          </select>
        </label>
      )}
      {section && (
        <>
          <label className={cls}>
            <span>
              {english ? 'Section place' : '位置'} {section.offset.toFixed(2)} mm
            </span>
            <input
              aria-label={english ? 'Section place' : '断面位置'}
              type="range"
              min={english ? 0 : 1}
              max={english ? 1 : 99}
              step={english ? 0.01 : 1}
              value={english ? percent / 100 : percent}
              onChange={(e) => slide(+e.target.value * (english ? 100 : 1))}
            />
          </label>
          <label className={cls}>
            <input type="checkbox" checked={reverse} onChange={(e) => flip(e.target.checked)} />
            {english ? 'Reverse' : '反転'}
          </label>
          {surfaceOnly && <small>外表面のみ · 切断面は未評価</small>}
        </>
      )}
      <label className={cls}>
        <span>
          {english ? 'Transparency' : '透過率'} {100 - opacity}%
        </span>
        <input
          aria-label={english ? 'Transparency' : '透過率'}
          type="range"
          min="0"
          max="90"
          value={100 - opacity}
          onChange={(e) => fade(100 - Number(e.target.value))}
        />
      </label>
    </>
  );
}
