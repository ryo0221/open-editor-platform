import { useEffect, useMemo, useRef, useState } from 'react';
import { SimulationViewport } from './viewport';
import {
  sampleLocation,
  fitSharedSources,
  sharedViews,
  sharedRange,
  type SharedView,
} from './design-view';
import { resultBounds, resultDisplay, resultGradient, type ResultSource } from './results';
import './result-workspace.css';

type Peak = { at: readonly number[]; value: number };
export type StudyFrame = {
  title: string;
  source: ResultSource;
  peaks: Record<string, Peak>;
  hold: string[];
  heldModes: string[];
  sensitivity: boolean;
  error?: number;
  tolerance?: number;
  force: number;
  mesh: string;
};
const marks: never[] = [];
const pct = (x: number) => (x * 100).toFixed(3) + '%';
export function ResultWorkspace({
  frames,
  name,
  close,
}: {
  frames: StudyFrame[];
  name: string;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [index, choose] = useState(frames.length - 1);
  const [field, select] = useState('displacement');
  const lastSize = useRef<[number, number]>([0, 0]);
  const [axis, cut] = useState<0 | 1 | 2 | undefined>();
  const [percent, slide] = useState(50);
  const [reverse, flip] = useState(false);
  const [opacity, fade] = useState(100);
  const [controls, showControls] = useState(false);
  const [shape, showShape] = useState(false);
  const [detail, expand] = useState(false);
  const [view, move] = useState<SharedView>();
  const frame = frames[index] ?? frames[0];
  const scalar = frame.source.scalars.find((x) => x.id === field)!;
  const peak = frame.peaks[field];
  const sources = useMemo(() => frames.map((f) => f.source), [frames]);
  const range = useMemo(() => sharedRange(sources, field)!, [sources, field]);
  const bounds = useMemo(() => resultBounds(frame.source), [frame.source]);
  const section = useMemo(
    () =>
      axis === undefined
        ? undefined
        : {
            axis,
            offset: bounds.lo[axis] + ((bounds.hi[axis] - bounds.lo[axis]) * percent) / 100,
            reverse,
          },
    [bounds, axis, percent, reverse],
  );
  const clipped = section && (peak.at[section.axis] - section.offset) * (reverse ? -1 : 1) > 0;
  const display = useMemo(
    () => resultDisplay(frame.source, field, 0, range, section),
    [frame.source, field, range, section],
  );
  const reset = (key = '等角') => {
    const el = stage.current;
    if (el) move(fitSharedSources(sources, el.clientWidth, el.clientHeight, key));
  };
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    const observer = new ResizeObserver(() => {
      const area = stage.current!;
      const [w, h] = lastSize.current;
      const width = area.clientWidth,
        height = area.clientHeight;
      lastSize.current = [width, height];
      if (width && height)
        move((old) =>
          old && w && h
            ? { ...old, pxPerMm: (old.pxPerMm * Math.min(width, height)) / Math.min(w, h) }
            : fitSharedSources(sources, width, height, '等角'),
        );
    });
    observer.observe(stage.current!);
    return () => {
      observer.disconnect();
      el.close();
    };
  }, []);
  const location = useMemo(() => sampleLocation(frame.source, peak.at), [frame.source, peak.at]);
  const pin = useRef<HTMLDivElement>(null);
  const failure = frame.hold.length > 0 || frame.heldModes.length > 0;
  const bytes = sources.reduce(
    (n, s) =>
      n +
      s.nodes.byteLength +
      s.triangles.byteLength +
      (s.displacement?.byteLength ?? 0) +
      s.scalars.reduce((m, f) => m + f.values.byteLength, 0),
    0,
  );
  return (
    <dialog
      ref={dialog}
      className="cae-review"
      aria-label="解析結果の3D表示"
      onCancel={close}
      data-field={field}
      data-section={axis === undefined ? 'off' : 'XYZ'[axis]}
      data-opacity={opacity}
      data-origin="solver"
      onKeyDown={(e) => {
        if (
          e.key === 'Home' &&
          !(e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement)
        ) {
          e.preventDefault();
          reset();
        }
      }}
      data-mesh={frame.mesh}
      data-source-bytes={bytes}
    >
      <header>
        <div>
          <small>NGSolve&#x3000;/&#x3000;静解析&#x3000;·&#x3000;{frame.force.toFixed(0)} N</small>
          <strong>{name}</strong>
        </div>
        <button onClick={close} type="button">
          閉じる ×
        </button>
      </header>
      <div className="cae-tools">
        <select
          aria-label="表示する物理量"
          value={field}
          onChange={(e) => {
            showShape(false);
            select(e.target.value);
          }}
        >
          {frame.source.scalars.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
        <select aria-label="視点" value="" onChange={(e) => reset(e.target.value)}>
          <option disabled value="">
            視点
          </option>
          {Object.keys(sharedViews).map((k) => (
            <option key={k}>{k}</option>
          ))}
        </select>
        <button type="button" onClick={() => reset()}>
          全体表示
        </button>
        <button type="button" aria-expanded={controls} onClick={() => showControls(!controls)}>
          断面・透過
        </button>
      </div>
      <div className="cae-stage" ref={stage}>
        {view && (
          <SimulationViewport
            mesh={display.mesh}
            opacity={opacity / 100}
            colors={shape ? undefined : display.colors}
            outline={false}
            shared={view}
            onShared={move}
            annotation={{ point: peak.at, ref: pin }}
            label="解析表面"
            marks={marks}
            picking={false}
            onPickFace={() => {}}
          />
        )}
        {!shape && (
          <div className="cae-legend">
            <b>
              {scalar.label} · {scalar.unit}（変形なし）
            </b>
            <div style={{ background: resultGradient }} />
            <span>
              {range[0].toPrecision(3)}&#x3000;—&#x3000;{range[1].toPrecision(4)}
            </span>
          </div>
        )}
        {controls && (
          <div className="cae-cut">
            <label>
              断面軸{' '}
              <select
                value={axis ?? ''}
                onChange={(e) =>
                  cut(e.target.value === '' ? undefined : (Number(e.target.value) as 0 | 1 | 2))
                }
              >
                <option value="">解除</option>
                {['X', 'Y', 'Z'].map((a, i) => (
                  <option key={a} value={i}>
                    {a}
                  </option>
                ))}
              </select>
            </label>
            {section && (
              <>
                <label>
                  位置 {section.offset.toFixed(2)} mm{' '}
                  <input
                    aria-label="断面位置"
                    type="range"
                    min="1"
                    max="99"
                    value={percent}
                    onChange={(e) => slide(+e.target.value)}
                  />
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={reverse}
                    onChange={(e) => flip(e.target.checked)}
                  />
                  反転
                </label>
                <small>外表面のみ · 切断面は未評価</small>
              </>
            )}
            <label>
              透過率 {100 - opacity}%{' '}
              <input
                aria-label="透過率"
                type="range"
                min="0"
                max="90"
                value={100 - opacity}
                onChange={(e) => fade(100 - Number(e.target.value))}
              />
            </label>
            <label>
              <input
                type="checkbox"
                checked={shape}
                onChange={(e) => showShape(e.target.checked)}
              />
              元形状（色分布なし）
            </label>
            <button
              type="button"
              onClick={() => {
                cut(undefined);
                flip(false);
                slide(50);
                fade(100);
                showShape(false);
                showControls(false);
              }}
            >
              表示を戻す
            </button>
          </div>
        )}
        {section && !controls && (
          <small className="cae-cut">
            {'XYZ'[section.axis]} {section.offset.toFixed(2)} mm · 切断面は未評価
          </small>
        )}
        {view && (
          <div ref={pin} hidden={shape || !!clipped} className="cae-peak">
            <span>
              全要素最大（投影）· {location}
              <br />
              {peak.value.toPrecision(4)} {scalar.unit}
              <em>{location === '表面' ? ' · 裏側' : ' · 遮蔽'}</em>
            </span>
          </div>
        )}
        <small className="cae-note">
          {clipped && !shape && (
            <>
              最大点は断面の外
              <br />
            </>
          )}
          {frame.sensitivity
            ? '節点移動による感度試験 · 変更CADの独立再解析は未実施'
            : '基準形状 · 独立再メッシュ'}
        </small>
      </div>
      <aside>
        <div className="cae-choice">
          {frames.map((f, i) => (
            <button type="button" key={f.mesh} aria-pressed={index === i} onClick={() => choose(i)}>
              {f.title}
            </button>
          ))}
        </div>
        <div className="cae-verdict" data-hold={failure}>
          <strong>
            {frame.heldModes.length
              ? frame.heldModes.join('・') + 'の安全率は判定保留'
              : failure
                ? '判定保留'
                : frame.title + 'の解析結果'}
          </strong>
          {frame.hold.length > 0 && <span>{frame.hold.join('・')}</span>}
          {frame.error !== undefined && frame.tolerance !== undefined && (
            <div>
              変位差 <b>{pct(frame.error)}</b> ／ 許容 {pct(frame.tolerance)}
            </div>
          )}
        </div>
        <div className="cae-maxima">
          <strong>全要素の最大値</strong>
          {frame.source.scalars.map((s) => (
            <p key={s.id}>
              {s.label}
              <b>
                {frame.peaks[s.id].value.toPrecision(4)} {s.unit}
              </b>
            </p>
          ))}
        </div>
        <details open={detail} onToggle={(e) => expand(e.currentTarget.open)}>
          <summary>最大位置・条件</summary>
          <p>XYZ ({peak.at.map((v) => v.toFixed(3)).join(', ')}) mm</p>
          <p>
            全要素での最大位置を投影。凡例は表示対象の表面で共通。変形なし。破線は手前に別の面があることを示します。同じ節点でも要素ごとに応力は異なります。
          </p>
        </details>
      </aside>
    </dialog>
  );
}
