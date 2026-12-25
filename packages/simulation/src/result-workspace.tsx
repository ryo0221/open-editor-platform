import { useEffect, useMemo, useRef, useState } from 'react';
import { SimulationViewport } from './viewport';
import { fitSharedView, meshBounds, sharedRange, type SharedView } from './design-view';
import { resultDisplay, resultGradient, type ResultSource } from './results';
import './result-workspace.css';

type V = [number, number, number];
type Peak = { at: readonly number[]; value: number };
export type StudyFrame = {
  title: string;
  source: ResultSource;
  peaks: Record<string, Peak>;
  hold: string[];
  error?: number;
  tolerance?: number;
  force: number;
  mesh: string;
};
const marks: never[] = [];
const cross = (a: V, b: V): V => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (v: V) => v.map((x) => x / Math.hypot(...v)) as V;
function projector(view: SharedView) {
  const z = unit(view.position.map((v, i) => v - view.target[i]) as V);
  const x = unit(cross(view.up, z)),
    y = cross(z, x);
  return (p: readonly number[]) =>
    [x, y].map(
      (axis) => axis.reduce((s, a, i) => s + a * (p[i] - view.target[i]), 0) * view.pxPerMm,
    );
}
const views: Record<string, V> = {
  等角: [0.6, -1, 0.64],
  正面: [0, -1, 0],
  上面: [0, 0, 1],
  側面: [1, 0, 0],
};
function fit(sources: ResultSource[], width: number, height: number, key: string) {
  const v = fitSharedView(
    sources.map((s) => meshBounds({ positions: Float32Array.from(s.nodes), origin: [0, 0, 0] })),
    [{ widthPx: width, heightPx: height }],
  );
  if (!v) return;
  const dir = unit(views[key]);
  const distance = Math.hypot(...v.position.map((p, i) => p - v.target[i]));
  v.position = v.target.map((p, i) => p + dir[i] * distance) as V;
  v.up = key === '上面' ? [0, 1, 0] : [0, 0, 1];
  v.pxPerMm = 1;
  const project = projector(v);
  let x = 0,
    y = 0;
  for (const s of sources)
    for (let i = 0; i < s.nodes.length; i += 3) {
      const [a, b] = project([s.nodes[i], s.nodes[i + 1], s.nodes[i + 2]]);
      x = Math.max(x, Math.abs(a));
      y = Math.max(y, Math.abs(b));
    }
  if (x + y > 0) v.pxPerMm = 0.42 * Math.min(width / x, height / y);
  return v;
}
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
  const [detail, expand] = useState(false);
  const [view, move] = useState<SharedView>();
  const frame = frames[index] ?? frames[0];
  const scalar = frame.source.scalars.find((x) => x.id === field)!;
  const peak = frame.peaks[field];
  const sources = useMemo(() => frames.map((f) => f.source), [frames]);
  const range = useMemo(() => sharedRange(sources, field)!, [sources, field]);
  const display = useMemo(
    () => resultDisplay(frame.source, field, 0, range),
    [frame.source, field, range],
  );
  const reset = (key = '等角') => {
    const el = stage.current;
    if (el) move(fit(sources, el.clientWidth, el.clientHeight, key));
  };
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    const observer = new ResizeObserver(() => reset());
    observer.observe(stage.current!);
    return () => {
      observer.disconnect();
      el.close();
    };
  }, []);
  const [x, y] = view ? projector(view)(peak.at) : [0, 0];
  const failure = frame.hold.length > 0;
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
        <select aria-label="表示する物理量" value={field} onChange={(e) => select(e.target.value)}>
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
          {Object.keys(views).map((k) => (
            <option key={k}>{k}</option>
          ))}
        </select>
        <button type="button" onClick={() => reset()}>
          全体表示
        </button>
      </div>
      <div className="cae-stage" ref={stage}>
        {view && (
          <SimulationViewport
            mesh={display.mesh}
            colors={display.colors}
            outline={false}
            shared={view}
            onShared={move}
            label="解析表面"
            marks={marks}
            picking={false}
            onPickFace={() => {}}
          />
        )}
        <div className="cae-legend">
          <b>
            {scalar.label} · {scalar.unit}
          </b>
          <div style={{ background: resultGradient }} />
          <span>
            {range[0].toPrecision(3)}&#x3000;—&#x3000;{range[1].toPrecision(4)}
          </span>
        </div>
        {view && (
          <div
            className="cae-peak"
            style={{ left: 'calc(50% + ' + x + 'px)', top: 'calc(50% - ' + y + 'px)' }}
          >
            <span style={{ [x > 0 ? 'right' : 'left']: 12, [y > 0 ? 'top' : 'bottom']: 12 }}>
              最大 {peak.value.toPrecision(4)} {scalar.unit}
            </span>
          </div>
        )}
        <small className="cae-note">表面の要素別標本&#x3000;·&#x3000;変形なし</small>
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
          <strong>{failure ? '△ 判定保留' : '解析結果'}</strong>{' '}
          {failure ? frame.hold.join('・') : frame.title}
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
            全要素での最大位置を投影。凡例は表示対象の表面で共通。節点移動による感度試験で、変更CADの独立再解析は別途必要です。
          </p>
        </details>
      </aside>
    </dialog>
  );
}
