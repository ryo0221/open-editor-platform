import {
  useSurfacePage,
  ownerIndex,
  surfaceIdentity,
  type SurfacePageReader,
} from './surface-page';
import { sampleAt, pickSample, coincident, retained, xyz } from './sample-probe';
import { useResultCamera } from './use-result-camera';
import type { WallSummary } from './wall-panel';
import { FrameDownload, ResultTimelineControls } from './result-timeline';
import { pairedDifference, signedChange, surfaceMinimum } from './result-inspection';
import { sharedScalars, sharedDeformationScale } from './design-view';
import { ResultViewControls, useResultView } from './result-view';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { SimulationViewport } from './viewport';
import { sampleLocation, sharedViews, sharedRange } from './design-view';
import { resultDisplay, resultGradient, type ResultSource } from './results';
import './result-workspace.css';

type Peak = { at: readonly number[]; value: number };
export type StudyFrame = {
  title: string;
  series?: string;
  shapeOnly?: boolean;
  details?: string;
  source: ResultSource;
  /** Where the detail of a previewed surface is read, unless the STEP host holds it. */
  detail?: SurfacePageReader;
  peaks: Record<string, Peak>;
  hold: string[];
  heldModes: string[];
  sensitivity: boolean;
  error?: number;
  tolerance?: number;
  force: number;
  /** The load in words, where the size of the force does not say it. */
  load?: string;
  mesh: string;
  safety: string[];
  syntheticStrength?: boolean;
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
  tools,
  pairOf,
}: {
  frames: StudyFrame[];
  name: string;
  wall?: WallSummary;
  close: () => void;
  /** Controls of the owner that change the frames, beside those of the view. */
  tools?: ReactNode;
  /** What A and B are, when the frames are no reference and its changes. They open side by side. */
  pairOf?: readonly [string, string];
}) {
  const [nameA, nameB] = pairOf ?? ['基準', '変更案'];
  const dialog = useRef<HTMLDialogElement>(null);
  const [chosen, choose] = useState(frames.length - 1);
  // The owner may have changed the frames since.
  const index = Math.min(chosen, frames.length - 1);
  const [field, select] = useState('displacement');
  const [controls, showControls] = useState(false);
  const mixed = frames.some((f) => f.shapeOnly);
  const [plain, showShape] = useState(false);
  const shape = mixed || plain;
  const [detail, expand] = useState(false);
  const original = frames[index] ?? frames[0];
  const pages = useSurfacePage(original.source, original.detail);
  const frame = useMemo(() => ({ ...original, source: pages.source }), [original, pages.source]);
  const preview = frame.source.sampling?.preview;
  const scalar = frame.source.scalars.find((x) => x.id === field)!;
  const [mode, modeTo] = useState(mixed ? 'split' : 'single');
  const paired = !!pairOf;
  useEffect(() => {
    if (!paired) return;
    choose(1);
    modeTo('split');
    return () => modeTo('single');
  }, [paired]);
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
  const synced = mode === 'sync';
  const [side, setSide] = useState('both');
  const animated = mode === 'deform' || synced;
  const split = mode === 'split' || (synced && side === 'both');
  const overlay = mode === 'overlay';
  const difference = mode === 'difference';
  const comparing = synced || split || overlay || difference;
  const base = frames[0];
  const other = index === 0 ? frames.at(-1)! : frame;
  const pair = useMemo(
    () => (frames.length > 1 ? pairedDifference(base.source, other.source, field) : undefined),
    [base, other, field, frames.length],
  );
  const sources = useMemo(
    () => frames.map((f) => (f === original ? pages.source : f.source)),
    [frames, original, pages.source],
  );
  const commonRange = useMemo(() => sharedRange(sources, field)!, [sources, field]);
  const range = difference && pair ? pair.range : commonRange;
  const shown = difference && pair ? pair.source : frame.source;
  const movable = useMemo(() => sharedScalars(sources).some((x) => x.canDeform), [sources]);
  const canMove = !mixed && movable;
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
    () =>
      comparing && !difference
        ? resultDisplay(base.source, field, deformation, range, section)
        : undefined,
    [comparing, difference, deformation, base.source, field, range, section],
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
  const { stage, view, move, reset } = useResultCamera(sources, split);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const location = useMemo(() => sampleLocation(frame.source, peak.at), [frame.source, peak.at]);
  const [probe, setProbe] = useState<{ identity: string; id: number; hit?: number[] }>();
  const selectProbe = (id: number, hit?: number[]) =>
    setProbe({ id, hit, identity: surfaceIdentity(frame.source, id) });
  const validProbe =
    probe &&
    probe.id < scalar.values.length &&
    probe.identity === surfaceIdentity(frame.source, probe.id);
  useEffect(() => {
    if (probe && !validProbe) setProbe(undefined);
  }, [probe, validProbe]);
  const id = validProbe && !comparing && !shape ? probe.id : undefined;
  const choices = useMemo(
    () => (id === undefined ? [] : coincident(frame.source, id)),
    [frame.source, id],
  );
  const at = id === undefined ? undefined : sampleAt(frame.source, id);
  const mark = at && retained(at, section) ? sampleAt(frame.source, id!, deformation) : undefined;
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
      data-sync={
        synced && reference && !section
          ? JSON.stringify(
              [reference, display].map(({ mesh }, i) => ({
                node: (i ? frame : base).source.triangles[0],
                xyz: Array.from(mesh.positions.slice(0, 3), (v, k) => v + (mesh.origin?.[k] ?? 0)),
              })),
            )
          : undefined
      }
      data-source-bytes={bytes}
    >
      <header>
        <div>
          <small>
            NGSolve&#x3000;/&#x3000;静解析&#x3000;·&#x3000;
            {pairOf ? nameA + ' ／ ' + nameB : (frame.load ?? frame.force.toFixed(0) + ' N')}
          </small>
          <strong title={name}>{name}</strong>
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
            pages.cancel();
            setSide('both');
            showShape(false);
            const id = e.target.value;
            setLow(false);
            pickCondition(undefined);
            expand(false);
            if (id === 'safety' || id === 'wall') {
              modeTo(id);
              showShape(true);
            } else if (id === 'deform' || id === 'sync') {
              if (id === 'sync' && !index) choose(frames.length - 1);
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
          {!mixed && (
            <>
              {frame.source.scalars.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
              <option value="safety">安全率</option>
              <option value="wall">肉厚</option>
            </>
          )}
          {canMove && <option value="deform">変形形状</option>}
          {frames.length >= 2 && (
            <>
              {canMove && <option value="sync">同期変形 A/B</option>}
              <option value="split">左右比較</option>
              <option value="overlay">重ね合わせ</option>
              <option value="difference" disabled={mixed || !pair}>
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
        {tools && <div className="cae-owner">{tools}</div>}
      </div>
      <div className="cae-stage" data-split={split} ref={stage}>
        {view &&
          (synced && side === 'A' && reference
            ? [reference]
            : [...(split && reference ? [reference] : []), display]
          ).map((pane, i) => (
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
                mark
                  ? { point: mark, ref: pin }
                  : comparing || animated
                    ? undefined
                    : { point, direction: target?.vector, ref: pin }
              }
              label={split ? (i ? 'B ' + nameB : 'A ' + nameA) : '解析表面'}
              marks={marks}
              onPoint={
                comparing || shape
                  ? undefined
                  : (hit, t) => {
                      const f = t === undefined ? undefined : pane.sourceFaces?.[t];
                      if (f === undefined) return;
                      const id = pickSample(frame.source, f, hit, deformation, section);
                      if (id !== undefined) {
                        pickCondition(undefined);
                        selectProbe(id, hit);
                      }
                    }
              }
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
                {frame.syntheticStrength && (
                  <>
                    <br />
                    合成強度 · 安全性は未評価
                  </>
                )}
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
        {id !== undefined && at && (
          <div className="cae-cut cae-probe">
            <button type="button" onClick={() => setProbe(undefined)}>
              標本を閉じる
            </button>
            {frame.conditions[0]?.body ?? frame.title} · 要素{' '}
            {frame.source.sampling?.owners?.[ownerIndex(frame.source, id)] ?? '不明'}
            <select
              aria-label="同一座標の標本"
              value={id}
              onChange={(e) => selectProbe(+e.target.value, probe?.hit)}
            >
              {choices.map((i) => (
                <option key={i} value={i}>
                  #{i + 1} · {scalar.values[i].toPrecision(6)} {scalar.unit}
                </option>
              ))}
            </select>
            {preview && (
              <>
                {pages.status === '読込中' ? (
                  <button type="button" onClick={pages.cancel}>
                    詳細読込中止
                  </button>
                ) : (
                  <button type="button" onClick={() => pages.load(id)}>
                    選択領域の詳細を取得
                  </button>
                )}
                {pages.status}
              </>
            )}
            元標本 {xyz(at)}
            <br />
            {mark ? '表示位置 ' + xyz(mark) : '断面の外'}
            <br />
            {probe?.hit && '選択時の交点 ' + xyz(probe.hit)}
          </div>
        )}
        {controls && (
          <div className="cae-cut">
            <ResultViewControls view={settings} surfaceOnly />
            {!shape && !comparing && (
              <label>
                標本番号
                <input
                  aria-label="表面標本番号"
                  type="number"
                  min={1}
                  max={scalar.values.length}
                  onChange={(e) => {
                    const id = +e.target.value - 1;
                    if (Number.isInteger(id) && id >= 0 && id < scalar.values.length)
                      selectProbe(id);
                  }}
                />
              </label>
            )}
            {probe && (
              <button type="button" onClick={() => showControls(false)}>
                標本を表示
              </button>
            )}
            <label>
              <input
                type="checkbox"
                disabled={mixed || globalOnly}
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
          <div
            ref={pin}
            hidden={id !== undefined ? !mark : shape || !!clipped || animated || comparing}
            className="cae-peak"
          >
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
              {mark ? (
                <>
                  #{id! + 1} · {scalar.values[id!].toPrecision(5)} {scalar.unit}
                </>
              ) : target ? (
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
          {preview && (
            <>
              全{preview.count}面 · {pages.status} · 詳細以外は頂点のみ（中間点未取得）
              <br />
            </>
          )}
          {split && (
            <>
              左 A {nameA} ／ 右 B {nameB}
              <br />
            </>
          )}
          {overlay && (
            <>
              橙の透過形状 A {nameA} ／ B {nameB}
              <br />
            </>
          )}
          {clipped && !shape && !comparing && !animated && (
            <>
              {target?.label ?? (low ? '最小点' : '最大点')}は断面の外
              <br />
            </>
          )}
          {mixed && '条件不一致 · 同期不可 · 形状のみ '}
          {!movable && frames.length > 1 && '変位ベクトルが不足 · 同期不可 '}
          {frame.series ??
            (frame.sensitivity
              ? '節点移動による感度試験 · 変更CADの独立再解析は未実施'
              : '基準形状 · 独立再メッシュ')}
        </small>
      </div>
      <aside>
        {animated && (
          <>
            <ResultTimelineControls
              key={synced ? 'pair' : frame.mesh}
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
              {synced && (
                <select
                  aria-label="同期表示"
                  value={side}
                  onChange={(e) => setSide(e.target.value)}
                >
                  <option value="both">左右</option>
                  <option>A</option>
                  <option>B</option>
                </select>
              )}
              <FrameDownload
                index={step}
                axis="表示補間"
                snapshot={() => ({
                  reference: synced
                    ? {
                        mesh: base.mesh,
                        original: Array.from(base.source.nodes),
                        finalDisplacement: Array.from(base.source.displacement ?? []),
                      }
                    : undefined,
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
        {mixed ? (
          <p>
            解析条件または解析器版が異なるため形状のみ。差分と同期変形は利用できません。
            {base.series} → {other.series}
          </p>
        ) : (
          <>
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
                          key={i}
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
                {other.sensitivity && (
                  <p>
                    {base.series} → 節点移動 · {other.details}
                  </p>
                )}
                {other.series && (
                  <p>
                    {base.series} → {other.series}
                  </p>
                )}
                <div>
                  A {base.title} → B {other.title}
                  <br />
                  {other.series
                    ? other.title
                    : other.title.includes('体積補償')
                      ? '厚さ変更時の体積変化を抑制'
                      : '境界変更に対する感度を確認'}
                </div>
                {base.source.scalars.map((x) => (
                  <p key={x.id}>
                    {x.label} ({x.unit})<br />
                    {base.peaks[x.id].value.toPrecision(4)} →{' '}
                    {other.peaks[x.id].value.toPrecision(4)}{' '}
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
                    key={i}
                    aria-pressed={index === i}
                    onClick={() => {
                      setProbe(undefined);
                      choose(i);
                    }}
                  >
                    {f.title}
                  </button>
                ))}
              </div>
            )}
            <div className="cae-verdict" data-hold={failure || frame.syntheticStrength}>
              <strong>
                {frame.heldModes.length
                  ? frame.heldModes.join('・') + 'の安全率は判定保留'
                  : failure
                    ? '判定保留'
                    : frame.syntheticStrength
                      ? '— 合成強度 · 安全性は未評価'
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
          </>
        )}{' '}
      </aside>
    </dialog>
  );
}
