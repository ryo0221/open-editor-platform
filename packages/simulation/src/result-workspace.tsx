import type { WallSummary } from './wall-panel';
import { FrameDownload, ResultTimelineControls } from './result-timeline';
import { pairedDifference, signedChange, surfaceMinimum } from './result-inspection';
import { sharedScalars, sharedDeformationScale } from './design-view';
import { ResultViewControls, useResultView } from './result-view';
import { useEffect, useMemo, useRef, useState } from 'react';
import { SimulationViewport } from './viewport';
import {
  sampleLocation,
  fitSharedSources,
  sharedViews,
  sharedRange,
  type SharedView,
} from './design-view';
import { resultDisplay, resultGradient, type ResultSource } from './results';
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
  safety: string[];
  factors?: (number | undefined)[];
  mass?: number;
  conditions: {
    label: string;
    at: readonly number[];
    body: string;
    face: string;
    vector?: readonly number[];
  }[];
};
const marks: never[] = [];
const pct = (x: number) => (x * 100).toFixed(3) + '%';
export function ResultWorkspace({
  frames,
  wall,
  name,
  close,
}: {
  frames: StudyFrame[];
  name: string;
  wall?: WallSummary;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [index, choose] = useState(frames.length - 1);
  const [field, select] = useState('displacement');
  const lastSize = useRef<[number, number]>([0, 0]);
  const [controls, showControls] = useState(false);
  const [shape, showShape] = useState(false);
  const [detail, expand] = useState(false);
  const [view, move] = useState<SharedView>();
  const frame = frames[index] ?? frames[0];
  const scalar = frame.source.scalars.find((x) => x.id === field)!;
  const [mode, modeTo] = useState('single');
  const [step, seek] = useState(20);
  const [gain, setGain] = useState<number>();
  const [low, setLow] = useState(false);
  const [condition, pickCondition] = useState<number>();
  const target = condition === undefined ? undefined : frame.conditions[condition];
  const min = useMemo(() => surfaceMinimum(frame.source, field), [frame.source, field]);
  const peak = low && min ? min : frame.peaks[field];
  const point = target?.at ?? peak.at;
  const proof = mode === 'wall' && !frame.sensitivity ? wall : undefined;
  const globalOnly = mode === 'safety' || mode === 'wall';
  const animated = mode === 'deform';
  const split = mode === 'split';
  const overlay = mode === 'overlay';
  const difference = mode === 'difference';
  const comparing = split || overlay || difference;
  const base = frames[0];
  const other = index === 0 ? frames.at(-1)! : frame;
  const pair = useMemo(
    () => (frames.length > 1 ? pairedDifference(base.source, other.source, field) : undefined),
    [base, other, field, frames.length],
  );
  const sources = useMemo(() => frames.map((f) => f.source), [frames]);
  const commonRange = useMemo(() => sharedRange(sources, field)!, [sources, field]);
  const range = difference && pair ? pair.range : commonRange;
  const shown = difference && pair ? pair.source : frame.source;
  const canMove = useMemo(() => sharedScalars(sources).some((x) => x.canDeform), [sources]);
  const auto = useMemo(
    () => Math.max(1, Math.floor(0.7 * sharedDeformationScale(sources))),
    [sources],
  );
  const scale = gain ?? auto;
  const deformation = animated ? (scale * step) / 20 : 0;
  const settings = useResultView(sources);
  const { axis, opacity, section, reverse } = settings;
  const clipped = section && (point[section.axis] - section.offset) * (reverse ? -1 : 1) > 0;
  const display = useMemo(
    () => resultDisplay(shown, field, deformation, range, section),
    [shown, field, range, section, deformation],
  );
  const reference = useMemo(
    () => (split || overlay ? resultDisplay(base.source, field, 0, range, section) : undefined),
    [split, overlay, base.source, field, range, section],
  );
  const ghost = useMemo(
    () =>
      overlay && reference
        ? [
            {
              mesh: { ...reference.mesh, bodyId: 'comparison-reference' },
              marks,
              faded: true,
              color: '#e65214',
            },
          ]
        : undefined,
    [overlay, reference],
  );
  const reset = (key = '等角') => {
    const el = stage.current;
    if (el) move(fitSharedSources(sources, el.clientWidth / (split ? 2 : 1), el.clientHeight, key));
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
  const wasSplit = useRef(split);
  useEffect(() => {
    if (wasSplit.current !== split) {
      wasSplit.current = split;
      move((v) => v && { ...v, pxPerMm: v.pxPerMm * (split ? 0.5 : 2) });
    }
  }, [split]);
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
      onClose={(event) => {
        if (!event.currentTarget.open) close();
      }}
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
        <button onClick={() => dialog.current?.close()} type="button">
          閉じる ×
        </button>
      </header>
      <div className="cae-tools">
        <select
          aria-label="表示する物理量"
          value={mode === 'single' ? field : mode}
          onChange={(e) => {
            showShape(false);
            const id = e.target.value;
            setLow(false);
            pickCondition(undefined);
            expand(false);
            if (id === 'safety' || id === 'wall') {
              modeTo(id);
              showShape(true);
            } else if (id === 'deform') {
              select('displacement');
              seek(20);
              modeTo(id);
            } else if (id === 'split' || id === 'overlay' || id === 'difference') {
              if (!index) choose(frames.length - 1);
              modeTo(id);
            } else {
              modeTo('single');
              select(id);
            }
          }}
        >
          {frame.source.scalars.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
          <option value="safety">安全率</option>
          <option value="wall">肉厚</option>
          {canMove && <option value="deform">変形形状</option>}
          {frames.length >= 2 && (
            <>
              <option value="split">左右比較</option>
              <option value="overlay">重ね合わせ</option>
              <option value="difference" disabled={!pair}>
                局所差 B−A
              </option>
            </>
          )}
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
      <div className="cae-stage" data-split={split} ref={stage}>
        {view &&
          [...(split && reference ? [reference] : []), display].map((pane, i) => (
            <SimulationViewport
              key={i}
              mesh={pane.mesh}
              others={ghost}
              opacity={opacity / 100}
              color={proof?.color}
              colors={shape ? undefined : pane.colors}
              outline={false}
              shared={view}
              onShared={move}
              annotation={
                comparing || animated ? undefined : { point, direction: target?.vector, ref: pin }
              }
              label={split ? (i ? 'B 変更案' : 'A 基準') : '解析表面'}
              marks={marks}
              picking={false}
              onPickFace={() => {}}
            />
          ))}
        {globalOnly && (
          <div className="cae-legend">
            {proof ? (
              <>
                {proof.label} · STEP基準形状
                <br />
                保証下限 {proof.lower ?? 'なし'} mm · 標本{' '}
                {proof.sample?.toPrecision(5) ?? '未取得'} mm
                <br />
                標本面 {proof.faces?.join(' / ') ?? '—'} · 局所厚さ場なし
              </>
            ) : mode === 'wall' ? (
              <>
                — 肉厚 · mm
                <br />
                {frame.sensitivity
                  ? '節点移動案は肉厚場なし。基準の保証は適用外'
                  : '肉厚場なし。STEP肉厚検査で保証域を確認'}
              </>
            ) : (
              <>
                全体安全率 · 局所分布なし
                <br />
                母材降伏 {frame.safety[0]}
                <br />
                脆性引張 {frame.safety[1]}
                <br />
                界面剥離 — 未評価
              </>
            )}
          </div>
        )}
        {!shape && (
          <div className="cae-legend">
            <b>
              {difference ? 'B−A · ' : ''}
              {scalar.label} · {scalar.unit}
              {animated ? '（最終値）' : '（変形なし）'}
            </b>
            <div style={{ background: resultGradient }} />
            <span>
              {range[0].toPrecision(3)}&#x3000;—&#x3000;{range[1].toPrecision(4)}
            </span>
          </div>
        )}
        {animated && (
          <small className="cae-motion">
            表示用補間 {step * 5}% · 倍率 ×{scale} · 実時間応答ではありません
          </small>
        )}
        {controls && (
          <div className="cae-cut">
            <ResultViewControls view={settings} surfaceOnly />
            <label>
              <input
                type="checkbox"
                disabled={globalOnly}
                checked={shape}
                onChange={(e) => showShape(e.target.checked)}
              />
              元形状（色分布なし）
            </label>
            <button
              type="button"
              onClick={() => {
                settings.reset();
                showShape(globalOnly);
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
          <div ref={pin} hidden={shape || !!clipped || animated || comparing} className="cae-peak">
            <span
              role="button"
              tabIndex={0}
              onClick={() => expand(true)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  expand(true);
                }
              }}
            >
              {target ? (
                <>
                  {target.label} · 元の面中心（参考）
                  <br />
                  {target.vector?.join(', ')}
                  {target.vector ? ' N' : ''}
                </>
              ) : (
                <>
                  {low ? '表面最小（投影）' : '全要素最大（投影）'}· {location}
                  <br />
                  {min && (low ? min.ties > 1 : min.value === peak.value) && '同値あり · 代表点 '}
                  {peak.value.toPrecision(4)} {scalar.unit}
                </>
              )}
              <em>{!target && location === '表面' ? ' · 裏側' : ' · 遮蔽'}</em>
            </span>
            {target?.vector && (
              <i className="cae-arrow" aria-hidden="true">
                ➜
              </i>
            )}
          </div>
        )}
        <small className="cae-note">
          {split && (
            <>
              左 A 基準 ／ 右 B 変更案
              <br />
            </>
          )}
          {overlay && (
            <>
              橙の透過形状 A 基準 ／ 分布 B 変更案
              <br />
            </>
          )}
          {clipped && !shape && !comparing && !animated && (
            <>
              {target?.label ?? (low ? '最小点' : '最大点')}は断面の外
              <br />
            </>
          )}
          {frame.sensitivity
            ? '節点移動による感度試験 · 変更CADの独立再解析は未実施'
            : '基準形状 · 独立再メッシュ'}
        </small>
      </div>
      <aside>
        {animated && (
          <>
            <ResultTimelineControls
              key={frame.mesh}
              axis="表示補間"
              count={21}
              index={step}
              seek={seek}
              label="変形補間率"
              interval={140}
            />
            <div className="cae-choice">
              <button type="button" onClick={() => setGain(1)}>
                実寸
              </button>
              <button type="button" onClick={() => setGain(undefined)}>
                自動 ×{auto}
              </button>
              <FrameDownload
                index={step}
                axis="表示補間"
                snapshot={() => ({
                  mesh: frame.mesh,
                  unit: 'mm',
                  fraction: step / 20,
                  displayScale: scale,
                  original: Array.from(frame.source.nodes),
                  finalDisplacement: Array.from(frame.source.displacement ?? []),
                  finalMagnitude: Array.from(scalar.values),
                  source: frame.source.sampling,
                })}
              />
            </div>
          </>
        )}
        {comparing ? (
          <div className="cae-deltas">
            {frames.length > 2 && (
              <label>
                比較先 B{' '}
                <select
                  aria-label="比較先 B"
                  value={index}
                  onChange={(e) => choose(+e.target.value)}
                >
                  {frames.slice(1).map((f, i) => (
                    <option
                      key={f.mesh}
                      value={i + 1}
                      disabled={difference && !pairedDifference(base.source, f.source, field)}
                    >
                      {f.title}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <strong>B − A · 全要素最大値</strong>
            <div>
              A {base.title} → B {other.title}
              <br />
              {other.title.includes('体積補償')
                ? '厚さ変更時の体積変化を抑制'
                : '境界変更に対する感度を確認'}
            </div>
            {base.source.scalars.map((x) => (
              <p key={x.id}>
                {x.label} ({x.unit})<br />
                {base.peaks[x.id].value.toPrecision(4)} → {other.peaks[x.id].value.toPrecision(4)}{' '}
                <b>{signedChange(base.peaks[x.id].value, other.peaks[x.id].value)}</b>
              </p>
            ))}
            {base.mass !== undefined && other.mass !== undefined ? (
              <p>
                メッシュ質量 (g)
                <br />
                {base.mass.toFixed(3)} → {other.mass.toFixed(3)}{' '}
                <b>{signedChange(base.mass, other.mass)}</b>
              </p>
            ) : (
              <p>質量は未取得</p>
            )}
            {pair ? (
              <p data-delta={pair.delta}>
                要素側の対応標本 · 最大絶対差の位置 #{pair.at}
                <br />A {pair.baseline.toPrecision(5)} → B {pair.trial.toPrecision(5)}
                <br />
                B−A {signedChange(pair.baseline, pair.trial)} {scalar.unit}
              </p>
            ) : (
              <small>標本対応が未確認のため局所差は未評価。</small>
            )}
            {['降伏', '脆性引張'].map((s, i) => (
              <p key={s}>
                {s} {base.safety[i]} → {other.safety[i]} · 差{' '}
                {signedChange(base.factors?.[i], other.factors?.[i])}
              </p>
            ))}
            <button type="button" onClick={() => modeTo('single')}>
              単独表示
            </button>
          </div>
        ) : (
          <div className="cae-choice">
            {frames.map((f, i) => (
              <button
                type="button"
                key={f.mesh}
                aria-pressed={index === i}
                onClick={() => choose(i)}
              >
                {f.title}
              </button>
            ))}
          </div>
        )}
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
          {!animated && !comparing && min && (
            <div className="cae-choice">
              <button
                type="button"
                aria-pressed={!target && !low}
                onClick={() => {
                  setLow(false);
                  pickCondition(undefined);
                }}
              >
                最大
              </button>
              <button
                type="button"
                aria-pressed={!target && low}
                onClick={() => {
                  setLow(true);
                  pickCondition(undefined);
                }}
              >
                表面最小 {min.value.toPrecision(4)} {scalar.unit}（{min.ties}標本）
              </button>
            </div>
          )}
          <p>
            降伏 {frame.safety[0]} ／ 脆性引張 {frame.safety[1]}
          </p>
          <p>— 界面剥離・肉厚は未評価（この静解析に分布なし）</p>
          {!animated &&
            !comparing &&
            frame.conditions.map((t, i) => (
              <button
                type="button"
                key={i}
                aria-pressed={condition === i}
                onClick={() => pickCondition(i)}
              >
                {t.label}面 {i + 1}
              </button>
            ))}
          {target && (
            <p style={{ overflowWrap: 'anywhere' }}>
              基準CADの参照位置（移動後の位置は未評価） · {target.body} · {target.face}
            </p>
          )}
          <p>XYZ ({point.map((v) => v.toFixed(3)).join(', ')}) mm</p>
          <p>
            座標は変形前。同値点は代表位置。凡例は表示対象の表面で共通。破線は手前に別の面があることを示します。同じ節点でも要素ごとに応力は異なります。
          </p>
        </details>
      </aside>
    </dialog>
  );
}
