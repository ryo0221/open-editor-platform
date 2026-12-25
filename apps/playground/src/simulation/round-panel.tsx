import { HistoryView } from '@editor-platform/simulation';
import { useEffect, useRef, useState } from 'react';
import type { FacetShell } from '@editor-platform/cad-core';
import { ShellPreview } from './shell-preview';
import { downloadBlob } from '../download-blob';

type Position = [number, number, number];
type Location = {
  pointMm: Position;
  faceCenterMm: Position;
  bodyIndex?: number;
  trimPointMm?: Position;
  edgeIndex?: number;
  otherEdgeIndex?: number;
  side?: number;
  faceIndex?: number;
  trimIndex?: number;
  shortageMm: number;
  availableMm: number;
  kind?: string;
  uncertaintyMm?: number | null;
};
type Candidate = {
  cornerAudit?: {
    unclassifiedEdges?: unknown[];
    corners: {
      vertexMm: Position;
      localSplineRoot?: boolean;
      sourceFaces?: number[];
      surfaceUpperMm?: number | null;
      radialUpperMm?: number | null;
      trimArcUpperMm?: number | null;
    }[];
  };
  method: string;
  radius: number;
  volume: number;
  original: number;
  sha256: string;
  step: string;
  preview: FacetShell;
  sampleRadius?: number;
  edges?: number;
  cavities: number;
  passes?: number;
  compensationEdges?: number;
  compensationRadius?: number;
  shellClearance?: { mm: number; shells: number[]; points: [number, number, number][] };
  originalShellClearance?: { mm: number; shells: number[] };
};
export function RoundPanel({
  onPreview,
  shell,
  protectedFaces,
  designVolume,
}: {
  onPreview: (step: Uint8Array, radius: number) => void;
  shell: FacetShell;
  protectedFaces: number[];
  designVolume: number;
}) {
  const [inspect, show] = useState(false);
  const [boundary, showBoundary] = useState(false);
  const [radius, setRadius] = useState(1),
    [refit, setRefit] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [diagnostic, setDiagnostic] = useState<
      Location & {
        facePatches?: (FacetShell & { bodyIndex: number; faceIndex: number })[];
        junctions?: {
          bodyIndex: number;
          vertexMm: Position;
          status: string;
          contacts: {
            faceIndex: number;
            pointMm: Position;
            trimPointMm: Position;
            shortageMm: number;
            uncertaintyMm: number;
            outside: boolean;
          }[];
        }[];
        candidates?: Location[];
        omitted?: number;
        unsupported?: number;
      }
    >(),
    [location, choose] = useState(0),
    [output, setResult] = useState<{ parts: Candidate[]; volume: number; original: number }>(),
    [index, setIndex] = useState(0);
  const result = output?.parts[index];
  const options: Location[] = [
    ...(diagnostic?.candidates ?? []),
    ...(diagnostic?.junctions ?? []).flatMap((j) =>
      j.contacts
        .filter((c) => c.outside)
        .map((c) => ({
          ...c,
          faceCenterMm: j.vertexMm,
          bodyIndex: j.bodyIndex,
          kind: 'junction',
          availableMm: 0,
        })),
    ),
  ];
  const selected = options[location] ?? diagnostic;
  const highlight = diagnostic?.facePatches?.find(
    (p) => p.bodyIndex === selected?.bodyIndex && p.faceIndex === selected?.faceIndex,
  );
  const corners = result?.cornerAudit?.corners;
  const active = useRef<AbortController | null>(null);
  useEffect(() => {
    setResult(undefined);
    setError('');
    setDiagnostic(undefined);
    setBusy(false);
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [shell]);
  async function apply() {
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    choose(0);
    setError('');
    setDiagnostic(undefined);
    setResult(undefined);
    try {
      const res = await fetch('/__simp-round', {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ shell, protected: protectedFaces, radius, refit }),
      });
      if (!res.headers.get('content-type')?.includes('application/json'))
        throw Error('隅R計算サービスが利用できません。');
      const value = await res.json();
      if (
        active.current === controller &&
        !controller.signal.aborted &&
        value.error &&
        value.setback &&
        [value.setback.pointMm, value.setback.faceCenterMm].every(
          (p) => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite),
        )
      )
        setDiagnostic(value.setback);
      if (!res.ok || value.error) throw Error(value.error || '計算失敗');
      if (!controller.signal.aborted) {
        setIndex(0);
        setResult(
          value.parts ? value : { parts: [value], volume: value.volume, original: value.original },
        );
      }
    } catch (e) {
      if (!controller.signal.aborted) setError((e as Error).message);
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  }
  return (
    <details>
      <summary>最小隅R · 等体積のSTEP候補</summary>
      <p>
        再構成の三角形外皮を使用します。入り隅を丸め、自由な凸稜線で体積を補正します。保護面{' '}
        {protectedFaces.length} 件。
      </p>
      <fieldset disabled={busy}>
        <label>
          最小隅R (mm)
          <input
            type="number"
            min={0.001}
            max={10000}
            step="any"
            value={radius}
            onChange={(e) => {
              setRadius(Number(e.target.value));
              setResult(undefined);
              setError('');
              setDiagnostic(undefined);
            }}
          />
        </label>
        <label>
          <input
            type="checkbox"
            checked={refit}
            onChange={(e) => {
              setRefit(e.target.checked);
              setResult(undefined);
              setError('');
              setDiagnostic(undefined);
            }}
          />
          矩形両端の棒は自由曲面で再設計する
        </label>
        {refit && (
          <p>最初の交点を使い、張り出しや細部も変化します。採用前に形状を確認してください。</p>
        )}
        <button
          type="button"
          disabled={!(radius >= 0.001 && radius <= 10000)}
          onClick={() => void apply()}
        >
          隅Rを自動適用
        </button>
      </fieldset>
      {busy && (
        <button type="button" onClick={() => active.current?.abort()}>
          計算を取消
        </button>
      )}
      <p role="status">
        {busy
          ? 'OCCT で体積補正中…'
          : diagnostic
            ? (diagnostic.kind === 'junction'
                ? '交差部　'
                : diagnostic.kind === 'paired'
                  ? '対向稜線の不足例　'
                  : '単独稜線の不足例　') + error
            : error}
      </p>
      {error && diagnostic && selected && (
        <>
          {!!options.length && (
            <label>
              干渉候補
              <select
                value={location}
                onChange={(e) => choose(Number(e.target.value))}
                style={{ maxWidth: '100%' }}
              >
                {options.map((c, i) => (
                  <option key={i} value={i}>
                    ボディ {(c.bodyIndex ?? 0) + 1} · 面 {(c.faceIndex ?? 0) + 1} ·{' '}
                    {c.kind === 'junction'
                      ? '三方向交差部'
                      : c.kind === 'paired'
                        ? `対向稜線 ${(c.edgeIndex ?? 0) + 1}・${(c.otherEdgeIndex ?? 0) + 1}`
                        : `稜線 ${(c.edgeIndex ?? 0) + 1} · 境界 ${(c.trimIndex ?? 0) + 1}`}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button
            type="button"
            onClick={() => {
              showBoundary(false);
              show(true);
            }}
          >
            隅Rの不足位置を3Dで確認
          </button>
          {inspect && (
            <HistoryView
              title="隅R検査"
              domain={shell.vertices}
              index={0}
              count={1}
              axis="候補"
              seek={() => {}}
              close={() => show(false)}
              controls={
                <>
                  <button
                    type="button"
                    aria-pressed={boundary}
                    onClick={() => showBoundary(!boundary)}
                  >
                    {boundary ? '不足点へ' : '参照点へ'}
                  </button>
                  {options.length > 1 && (
                    <select
                      aria-label="不足候補"
                      value={location}
                      onChange={(e) => choose(+e.target.value)}
                    >
                      {options.map((_, i) => (
                        <option key={i} value={i}>
                          候補 {i + 1}
                        </option>
                      ))}
                    </select>
                  )}
                </>
              }
              frame={{
                title: '× 隅Rの干渉候補',
                surface: shell,
                partner: highlight,
                note: '元形状 · 位置は検査標本。全域の保証なし',
                radius:
                  Math.max(
                    ...[0, 1, 2].map((k) => {
                      const coordinates = shell.vertices.map((p) => p[k]);
                      return Math.max(...coordinates) - Math.min(...coordinates);
                    }),
                  ) / 45,
                value: '不足 ' + selected.shortageMm.toPrecision(5) + ' mm',
                samples: {
                  points: [
                    boundary ? (selected.trimPointMm ?? selected.faceCenterMm) : selected.pointMm,
                  ],
                  values: [0],
                  classes: [
                    boundary
                      ? { label: selected.trimPointMm ? '境界' : '面中心', color: [0, 0.3, 1] }
                      : { label: '不足位置', color: [1, 0, 0] },
                  ],
                },
              }}
            >
              <p>
                ボディ {selected.bodyIndex == null ? '—' : selected.bodyIndex + 1} · 面{' '}
                {selected.faceIndex == null ? '—' : selected.faceIndex + 1}
              </p>
              <p>
                位置{' '}
                {(boundary ? (selected.trimPointMm ?? selected.faceCenterMm) : selected.pointMm)
                  .map((v) => v.toPrecision(6))
                  .join(' / ')}{' '}
                mm
              </p>
              <p>
                不確かさ{' '}
                {selected.uncertaintyMm == null ? '未評価' : selected.uncertaintyMm + ' mm'}
              </p>
            </HistoryView>
          )}
          <ShellPreview
            shell={shell}
            clearance={[selected.pointMm, selected.trimPointMm ?? selected.faceCenterMm]}
            highlight={highlight}
            diagnostic
          />
          <p>
            {highlight ? '橙色は選択した面。' : '面の強調表示なし。'}赤線は
            {selected.kind === 'junction' ? '指定Rの接点' : '不足位置'}から
            {selected.trimPointMm ? '投影先の境界' : '面中心'}まで。位置 (
            {selected.pointMm.map((v) => v.toPrecision(5)).join(', ')}) mm。
            {selected.kind === 'junction'
              ? '交差部の接点から面までの不足'
              : selected.kind === 'paired'
                ? `共通幅 ${selected.availableMm.toPrecision(6)} mm、両側の接線に必要な幅の不足`
                : `断面幅 ${selected.availableMm.toPrecision(6)} mm、指定Rに対する不足`}{' '}
            {selected.shortageMm.toPrecision(6)} mm。
          </p>
          <p>
            {selected.uncertaintyMm == null
              ? '誤差上限は未確定。'
              : (selected.kind === 'line' || selected.kind === 'paired'
                  ? '入力座標に対する不足量の計算誤差上限 '
                  : selected.kind === 'junction'
                    ? '接点と面の距離の推定誤差 '
                    : '曲線投影の推定誤差 ') +
                selected.uncertaintyMm.toExponential(3) +
                ' mm。'}
            未対応 {diagnostic.unsupported ?? 0}、表示省略 {diagnostic.omitted ?? 0}
            。交差部の未評価{' '}
            {diagnostic.junctions?.filter((j) => j.status === 'unresolved').length ?? 0}{' '}
            件。局所的な評価です。交差部を含めた不成立は未確定です。
          </p>
          <a
            download="setback.json"
            href={
              'data:application/json;charset=utf-8,' +
              encodeURIComponent(JSON.stringify(diagnostic))
            }
          >
            不足位置を保存
          </a>
        </>
      )}
      {result && (
        <>
          {output && output.parts.length > 1 && (
            <>
              <p>
                全 {output.parts.length} ボディ · 合計体積率{' '}
                {((100 * output.volume) / designVolume).toFixed(4)}% · 立体ごとに確認・保存します。
              </p>
              <label>
                確認するボディ
                <select value={index} onChange={(e) => setIndex(Number(e.target.value))}>
                  {output.parts.map((p, i) => (
                    <option key={p.sha256} value={i}>
                      {i + 1} · 内殻 {p.cavities} · {p.volume.toFixed(3)} mm³
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          <WallReport key={result.sha256} hash={result.sha256} />
          <ShellPreview shell={result.preview} clearance={result.shellClearance?.points} />
          <button
            type="button"
            onClick={() => onPreview(new TextEncoder().encode(result.step), result.radius)}
          >
            隅R付き立体をCADで確認
          </button>
          <p>
            {result.method} · R {result.radius} mm ·{' '}
            {result.edges === 0
              ? '変更なし'
              : result.edges
                ? '入り隅 ' + result.edges + ' 本 / 補正R ' + result.compensationRadius?.toFixed(3)
                : '標本最小R ' + result.sampleRadius?.toFixed(3)}{' '}
            {result.edges === 0 ? '' : 'mm'}
          </p>
          {result.shellClearance && result.originalShellClearance && (
            <p>
              殻間最小距離（赤線） {result.originalShellClearance.mm.toFixed(5)} →{' '}
              {result.shellClearance.mm.toFixed(5)} mm（再読込後の殻{' '}
              {result.shellClearance.shells.join(' / ')}）。同一殻の肉厚は別途確認してください。
            </p>
          )}
          {!!result.cornerAudit?.unclassifiedEdges?.length && (
            <p>
              交差部の分類を保留した稜線が {result.cornerAudit.unclassifiedEdges.length}{' '}
              本あります。位置と面番号はJSONに記録しました。
            </p>
          )}
          {!!corners?.length && (
            <details>
              <summary>STEP再読込後の交差部 {corners.length} 箇所</summary>
              <p>
                3本のトリム辺が閉じた面と一致する場合の、理想球面との双方向距離の上限です。加工公差は含みません。
              </p>
              {corners.map((row, i) => (
                <p key={i}>
                  ({row.vertexMm.map((v) => v.toPrecision(5)).join(', ')}) mm ·{' '}
                  {row.sourceFaces && '元の面番号 ' + row.sourceFaces.join(' / ') + ' · '}
                  {row.localSplineRoot && 'スプラインの局所解のみ · '}
                  {row.surfaceUpperMm == null
                    ? '面全域は未確定'
                    : row.surfaceUpperMm.toExponential(3) + ' mm以下'}
                </p>
              ))}
            </details>
          )}
          {result.passes && (
            <p>
              内殻 {result.cavities} · フィレット {result.passes} 工程 · 体積補正{' '}
              {result.compensationEdges} 本
            </p>
          )}
          <p>
            外皮 → STEP {result.original.toFixed(4)} → {result.volume.toFixed(4)} mm³ · 体積率{' '}
            {((100 * result.volume) / designVolume).toFixed(4)}%
          </p>
          <p>
            CADのSTEP読込で別立体として開き、荷重・拘束・肉厚を再確認してください。元形状の安全率は引き継ぎません。
          </p>
          <button
            type="button"
            onClick={() =>
              downloadBlob(
                output && output.parts.length > 1
                  ? 'rounded-' + (index + 1) + '.step'
                  : 'rounded.step',
                new Blob([result.step], { type: 'model/step' }),
              )
            }
          >
            隅R付きSTEPを保存
          </button>
          <button
            type="button"
            onClick={() =>
              downloadBlob(
                'rounded.json',
                new Blob(
                  [
                    JSON.stringify({
                      ...result,
                      part: index + 1,
                      totalVolume: output?.volume,
                      step: undefined,
                      preview: undefined,
                      designVolume,
                      protectedFaces,
                      refit,
                    }),
                  ],
                  { type: 'application/json' },
                ),
              )
            }
          >
            隅Rの検証記録を保存
          </button>
        </>
      )}
    </details>
  );
}
function WallReport({ hash }: { hash: string }) {
  const [text, set] = useState('');
  const pending = useRef(0);
  return (
    <details>
      <summary>肉厚検査JSONを照合</summary>
      <p>同じSTEPに対する inspect-wall.py の出力を選択します。外部報告の表示専用です。</p>
      <input
        type="file"
        accept=".json"
        aria-label="肉厚検査JSON"
        onChange={async (e) => {
          const file = e.target.files?.[0],
            ticket = ++pending.current;
          set('');
          if (!file) return;
          try {
            if (file.size > 5_000_000) throw Error();
            const data = JSON.parse(await file.text());
            if (ticket !== pending.current) return;
            const { perFaceMm: b, conditionalLowerMm: lower, wall, certificate: c } = data;
            if (
              data.stepHash !== hash ||
              ![b.conversion, b.numerical, b.manufacturing].every(
                (v) => Number.isFinite(v) && v >= 0,
              )
            )
              throw Error();
            const measured = Number.isFinite(wall?.sampleMm) ? wall.sampleMm : '未評価';
            const bound =
              data.status === 'certified' &&
              c?.status === 'certified' &&
              Number.isFinite(lower) &&
              lower > 0 &&
              c.lowerMm === data.requiredStepMm &&
              c.lowerMm >= lower + 2 * (b.conversion + b.numerical + b.manufacturing);
            set(
              '変換 ' +
                b.conversion +
                '、数値 ' +
                b.numerical +
                '、製造 ' +
                b.manufacturing +
                ' mm / 面。標本値 ' +
                measured +
                ' mm。' +
                (bound
                  ? '報告上の条件付き下限 ' +
                    lower +
                    ' mm（法線内積 ≤ ' +
                    c.maximumNormalCosine +
                    '）。'
                  : '保証保留。' + String(c?.reason ?? data.reason ?? data.status)) +
                ' 対応点が変わる加工は未評価。',
            );
          } catch {
            if (ticket === pending.current) set('STEP不一致または検査JSON不正。保証保留。');
          }
        }}
      />
      <p>{text}</p>
    </details>
  );
}
