import { HistoryView } from './history-view';
import type { Geometry } from './history-geometry';
import { useEffect, useRef, useState } from 'react';
import type { SimulationRunner } from './run-panel';

type ChordCheck = {
  side?: {
    scope?: string;
    anchorMm?: string[];
    status: 'material' | 'exterior' | 'unresolved';
    parameter?: string;
  };
  proven: boolean;
  reason?: string;
  attempts: {
    face: number;
    method?: string;
    parameterOpen?: string[];
    sectionInterval?: string[];
    sectionMultiplicity?: number;
    factorMultiplicity?: number;
    searchRegion?: 'endpoint-projection' | 'oblique-strip';
    contactRange?: string[];
    displayRange?: string[];
    uvCorners?: string[][];
    edgeGraph?: { dependent: 'u' | 'v'; interval: string[] };
    uvRegions?: string[][];
    roots?: { interval: string[]; multiplicity: number }[];
    reason?: string;
  }[];
};
type WallResult = {
  unsupportedFace?: { face: number; surface: string; uv: string[] };
  normalDotMax: number;
  boundaryConflict?: {
    capFace: number;
    sideFace: number;
    displayArcMm: number[][];
    offsetMm: number[];
    necessaryPerSideMm: number[];
    allowedPerSideMm: string;
    inputSupports?: {
      planesMm: number[];
      circlesMm: number[];
      offsetMm: number[];
      fileUncertaintyMm: number | null;
    };
    inputDecision: 'infeasible-at-declared-error';
    thicknessStatus: 'unresolved' | 'trim-shortfall';
  };
  trimThickness?: {
    scope: 'imported-pcurves';
    closedSolidVerified: false;
    boundsMm?: [number, number];
    proof: { complete: boolean; rootPairs: number; reason?: string };
  };
  trimWitness?: {
    scope: 'imported-pcurves';
    occt: {
      toleranceMm: number;
      samples: { parameter: string; state: 'TopAbs_ON' | 'TopAbs_IN' }[];
    };
    sideFace: number;
    faces: number[];
    lengthBoundsMm: number[];
    displayPointsMm: number[][];
  };
  rimCheck?: {
    faces: number[];
    planeSpanMm: number[];
    oppositeArcs: { sideFace: number; spanMm: number[] }[];
    verifiedStepLowerMm?: number;
    rootPairs?: number;
    recheckPairs?: number;
  };
  exactWitness?: {
    lengthBoundsMm?: number[];
    sideFace?: number;
    faces: number[];
    displayShortfallMm: number;
    displayPointsMm: number[][];
  };
  chordCheck?: ChordCheck;
  preview?: Geometry;
  status:
    | 'conditional'
    | 'trim-shortfall'
    | 'thin-sample'
    | 'geometry-conflict'
    | 'allowance-not-met'
    | 'unresolved';
  conditionalLowerMm: number | null;
  measuredUpperMm: number | null;
  requiredStepMm: number;
  samples?: { count: number; shortest?: { faces: number[]; pointsMm: number[][] } };
  proof?: {
    pairs: number;
    complete?: boolean;
    rootPairs?: number;
    affineCavities?: number;
    exteriorSections?: string[][];
    exteriorCovers?: [number, number][];
    trimWires?: {
      face: number;
      wire: number;
      method: string;
      candidates: number | null;
      cycles?: number;
      sourceOrder?: number[];
      orderEvidence?: 'inspected-step' | 'paired-steps' | 'vertex-cycle';
      boundOrder?: boolean;
      adjacency?: {
        splineCount?: number;
        edgeCount: number;
        recoveredEdges: number;
        recoveredVertices: number;
      };
      fixedSlots?: number;
      matchedCycles?: number;
      vertexOrder?: number[];
      connectionCheck?: 'cycle-parity';
      interiorUv?: string[];
      seamUses?: number;
      degenerateUses?: number;
      sourceConflict?: boolean;
      guardsUv?: string[][][];
    }[];
    familyChecks?: ChordCheck[];
    guardedTrimJoins?: number;
    trimJoinGuardUv?: number;
    patches?: number;
    stoppedAt?: { face: number; depth: number; uv?: string[]; boxMm: [number, number][] }[];
  };
  unresolved: string[];
  stepHash: string;
  conversionCheck?: {
    mode: string;
    upperMm: number | null;
    withinAllowance?: boolean;
    faces?: unknown[];
  };
};

function RimEvidence({ report }: { report: WallResult }) {
  const check = report.rimCheck;
  if (!check) return null;
  const conflict = report.boundaryConflict;
  const trace = report.trimWitness;
  const thickness = report.trimThickness;
  const source = conflict?.inputSupports;
  return (
    <>
      {thickness &&
        (thickness.proof.complete && thickness.boundsMm ? (
          <p>
            <strong>読込トリムの最小肉厚</strong>
            <br />[{thickness.boundsMm.join(', ')}] mm
            <br />
            下限は全{thickness.proof.rootPairs}
            組を再検査。上限は材料側を通る線分の長さです。元の閉じた立体には適用できません。
          </p>
        ) : (
          <p>読込トリムの下限は未確定です（{thickness.proof.reason}）。</p>
        ))}
      {trace && (
        <p>
          元STEPの面 {trace.faces.join(' / ')} のトリム間で必要厚さ未達。 側面 {trace.sideFace}{' '}
          の材料側を通る線分は [{trace.lengthBoundsMm.join(', ')}] mm。 OCCT（許容差{' '}
          {trace.occt.toleranceMm} mm）では{' '}
          {trace.occt.samples
            .map((s) => s.parameter + ' ' + (s.state === 'TopAbs_ON' ? '境界上' : '内部'))
            .join('、')}
          。 読み込んだ面の境界曲線に限る判定です。元CADや製造品の肉厚不足は未確定です。
        </p>
      )}
      {conflict && (
        <p>
          指定誤差では境界を接続できないため、保証要求を棄却しました。 面 {conflict.capFace} と側面{' '}
          {conflict.sideFace} の円弧は {conflict.offsetMm[0]} mm 以上ずれています。 入力誤差（片側{' '}
          {conflict.allowedPerSideMm} mm）では一致しません。
          {!trace && '肉厚不足は未確定です。'}
        </p>
      )}
      <p>
        面 {check.faces.join(' / ')}{' '}
        の平面間隔と円弧の軸方向間隔がSTEP上の必要厚さを挟んでいます。この間隔だけでは肉厚を判定できません。
      </p>
      {check.verifiedStepLowerMm !== undefined && (
        <p>
          別途確認したSTEP上の下限 {check.verifiedStepLowerMm} mm（全{check.rootPairs}
          組を被覆）。要求値は未保証です。
        </p>
      )}
      <details>
        <summary>平面と3D境界の間隔</summary>
        {source && (
          <p>
            変換前のSTEPの十進座標でも、端面と円弧のずれは {source.offsetMm[0]} mm 以上です。
            平面間隔 [{source.planesMm.join(', ')}] mm、円弧間隔 [{source.circlesMm.join(', ')}]
            mm。
            {source.fileUncertaintyMm !== null && (
              <>
                STEP記載の不確かさ {source.fileUncertaintyMm} mm は入力した許容差と分けて扱います。
              </>
            )}
          </p>
        )}
        {conflict && (
          <p>
            平面と円弧を一致させるには片側最大変位が少なくとも {conflict.necessaryPerSideMm[0]} mm
            必要です。元CADで端面と共有辺の接続を確認し、整合した形状を再検査してください。
          </p>
        )}
        <p>平面 [{check.planeSpanMm.join(', ')}] mm</p>
        {check.oppositeArcs.map((arc) => (
          <p key={arc.sideFace}>
            側面 {arc.sideFace} の円弧 [{arc.spanMm.join(', ')}] mm
          </p>
        ))}
        {check.recheckPairs !== undefined && <p>再検査の比較 {check.recheckPairs} 組</p>}
      </details>
    </>
  );
}

export type WallSummary = ReturnType<typeof wallSummary>;
function wallSummary(report: WallResult, minimum: number) {
  const certified =
    report.status === 'conditional' &&
    !report.unresolved.length &&
    report.conditionalLowerMm === minimum;
  const thin = report.status === 'thin-sample';

  const label = certified
    ? '○ 条件付き保証域'
    : thin
      ? report.exactWitness
        ? '× 読込後の形状で肉厚不足'
        : '× 肉厚不足の標本'
      : report.status === 'trim-shortfall'
        ? '× 読込トリムで必要厚さ未達'
        : report.status === 'geometry-conflict'
          ? '× STEP境界の不整合'
          : '△ 未保証';
  const color = certified ? '#009781' : '#8a99ae';

  return {
    certified,
    thin,
    label,
    color,
    stepHash: report.stepHash,
    lower: certified ? minimum : undefined,
    sample: report.measuredUpperMm,
    faces: report.exactWitness?.faces ?? report.samples?.shortest?.faces,
    reason: report.unresolved.join(' / '),
  };
}
function Witness({ report }: { report: WallResult }) {
  const witness = report.exactWitness;
  if (!witness) return null;
  return (
    <p>
      {witness.lengthBoundsMm && (
        <>
          入り隅の側面 {witness.sideFace} で確認した材料内の線分 [
          {witness.lengthBoundsMm.join(', ')}] mm。{' '}
        </>
      )}
      読込後の二進座標での不足量 約 {witness.displayShortfallMm.toExponential(3)} mm（面{' '}
      {witness.faces.join(' / ')}
      ）。元の十進設計値や製造品の不足は判定していません。厳密な分数はJSONに記録しています。
    </p>
  );
}
function WallView({ report, minimum }: { report: WallResult; minimum: number }) {
  const [visible, show] = useState(false);
  const solid = report.preview;
  if (!solid) return <p>形状表示用の外皮が未取得です</p>;
  const { certified, thin, label, color } = wallSummary(report, minimum);
  const conflict = report.boundaryConflict;
  const trace = report.trimWitness;
  const points =
    (conflict && trace
      ? [...conflict.displayArcMm, ...trace.displayPointsMm]
      : conflict?.displayArcMm) ??
    report.exactWitness?.displayPointsMm ??
    report.samples?.shortest?.pointsMm;
  // Show a connected row of markers along an arc, but keep the two
  // endpoints of a material chord distinct. Only the glyph size changes.
  const radius =
    trace && conflict
      ? Math.hypot(...trace.displayPointsMm[1].map((x, i) => x - trace.displayPointsMm[0][i])) *
        0.38
      : (conflict || report.exactWitness) && points && points.length > 1
        ? Math.hypot(...points[1].map((x, i) => x - points[0][i])) * (conflict ? 1.8 : 0.36)
        : Math.max(0.02, report.requiredStepMm * 0.12);
  return (
    <>
      <button type="button" onClick={() => show(true)}>
        肉厚保証域を3Dで確認
      </button>
      {visible && (
        <HistoryView
          title="肉厚検査"
          domain={solid.vertices}
          axis="標本"
          index={0}
          count={1}
          seek={() => {}}
          close={() => show(false)}
          frame={{
            title: label,
            value: certified
              ? '保証下限 ' + minimum + ' mm'
              : report.boundaryConflict
                ? '入力誤差内で境界が一致しません'
                : report.rimCheck
                  ? '要求値での全域保証は保留'
                  : '保証下限なし',
            note: trace
              ? '赤はトリム間の短い線分の両端 · 橙は不整合のある円弧'
              : conflict
                ? '橙は不整合のある円弧の位置 · ずれ量は拡大表示していません'
                : '色は証明の適用範囲 · 最短標本は局所下限ではありません',
            surface: solid,
            color,
            samples:
              points && (conflict ? points.length > 0 : points.length === 2)
                ? {
                    points,
                    values: points.map((_, i) =>
                      trace && conflict && i >= conflict.displayArcMm.length ? 1 : 0,
                    ),
                    classes:
                      trace && conflict
                        ? [
                            { label: '不整合のある円弧', color: [0.96, 0.43, 0.04] },
                            { label: 'トリム間の線分の両端', color: [0.95, 0.02, 0.03] },
                          ]
                        : [
                            {
                              label: conflict
                                ? '不整合のある円弧'
                                : report.exactWitness
                                  ? '不足を証明した線分の両端'
                                  : '最短標本の両端',
                              color: thin ? [0.95, 0.02, 0.03] : [0.96, 0.43, 0.04],
                            },
                          ],
                  }
                : undefined,
            radius,
          }}
        >
          <p>{certified ? '緑 · 入力公差と対向条件を満たす全域' : '灰 · 要求値での全域保証なし'}</p>
          <p>
            必要厚さ {Number(report.requiredStepMm.toPrecision(10))} mm
            {report.normalDotMax === -0.25 && ' · 斜交も含む（法線の内積 ≤ −0.25）'}
            {!report.exactWitness && !conflict && (
              <> · 実測標本 {report.measuredUpperMm?.toPrecision(5) ?? '未取得'} mm</>
            )}
          </p>
          <Witness report={report} />
          <RimEvidence report={report} />
          {conflict ? (
            <p>
              円弧を共有する面 {conflict.capFace} / {conflict.sideFace}
            </p>
          ) : (
            <p>
              対象面{' '}
              {(report.exactWitness?.faces ?? report.samples?.shortest?.faces)?.join(' / ') ??
                '不明'}
            </p>
          )}
          <p>{report.unresolved.join(' / ')}</p>
        </HistoryView>
      )}
    </>
  );
}
export function WallPanel({
  run,
  bodies,
  onSummary,
}: {
  onSummary?: (result?: WallSummary) => void;
  run: NonNullable<SimulationRunner['wallCheck']>;
  bodies: string[];
}) {
  const [selected, select] = useState(0);
  const [oblique, include] = useState(false);
  const [fields, edit] = useState({
    minimumMm: '0.24',
    conversionMm: '0',
    numericalMm: '0.0000001',
    manufacturingMm: '0',
  });
  const [maxPairs, setMaxPairs] = useState('50000');
  const [ends, setEnds] = useState(['', '']);
  const chordBoxes = ends.some((x) => x.trim())
    ? ends.map((x) =>
        x
          .trim()
          .split(/[,、\s]+/)
          .map(Number),
      )
    : undefined;
  const [reference, setReference] = useState<File>();
  const [message, show] = useState('');
  const [result, set] = useState<WallResult>();
  const job = useRef<AbortController | undefined>(undefined);
  useEffect(
    () => () => {
      job.current?.abort();
      job.current = undefined;
    },
    [],
  );
  const clear = () => {
    job.current?.abort();
    job.current = undefined;
    show('');
    set(undefined);
    onSummary?.();
  };
  const valid =
    Number.isInteger(Number(maxPairs)) &&
    Number(maxPairs) >= 1 &&
    Number(maxPairs) <= 50000 &&
    (!chordBoxes ||
      chordBoxes.every(
        (row) =>
          row.length === 6 &&
          row.every(
            (x, i) => Number.isFinite(x) && Math.abs(x) <= 1e9 && (i >= 3 || x <= row[i + 3]!),
          ),
      )) &&
    Object.values(fields).every(
      (x) => x.trim() !== '' && Number.isFinite(Number(x)) && Number(x) >= 0,
    ) &&
    Number(fields.minimumMm) > 0;
  const start = async () => {
    if (!valid || job.current) return;
    const controller = new AbortController();
    set(undefined);
    onSummary?.();
    job.current = controller;
    show('肉厚を検査中');
    try {
      let sourceStep: string | undefined;
      if (reference) {
        if (!reference.size || reference.size > 4500000) throw Error();
        const bytes = new Uint8Array(await reference.arrayBuffer());
        if (controller.signal.aborted) return;
        const chunks = [];
        for (let i = 0; i < bytes.length; i += 8192)
          chunks.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
        sourceStep = btoa(chunks.join(''));
      }
      const response = (await run(
        selected,
        {
          ...Object.fromEntries(Object.entries(fields).map(([key, v]) => [key, Number(v)])),
          oblique,
          sourceStep,
          chordBoxes,
          maxPairs: Number(maxPairs),
        },
        controller.signal,
      )) as WallResult;
      if (job.current !== controller) return;
      if (
        !response.stepHash ||
        (reference &&
          response.status === 'conditional' &&
          response.conversionCheck?.withinAllowance !== true) ||
        !Array.isArray(response.unresolved) ||
        !Number.isFinite(response.requiredStepMm)
      )
        throw Error();
      set(response);
      onSummary?.(selected === 0 ? wallSummary(response, Number(fields.minimumMm)) : undefined);
      show('肉厚検査完了');
    } catch {
      if (job.current === controller) show('検査を完了できません。全域の判定を保留します。');
    } finally {
      if (job.current === controller) job.current = undefined;
    }
  };
  return (
    <details>
      <summary>STEPの最小肉厚</summary>
      <p>
        選択した立体の材料内部を通り、両端の面法線が対向する線分を調べます。空隙やボディ間の距離は対象外です。
      </p>
      <label className="simulation-field">
        対象ボディ
        <select
          value={selected}
          onChange={(e) => {
            clear();
            select(Number(e.target.value));
          }}
        >
          {bodies.map((name, i) => (
            <option key={i} value={i}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <label className="simulation-field">
        変換前の参照STEP（任意、4.5 MB以下）
        <input
          type="file"
          accept=".step,.stp"
          onChange={(event) => {
            clear();
            setReference(event.currentTarget.files?.[0]);
          }}
        />
      </label>
      <p>
        参照ファイルも検査時に送信します。凸多角形、または有向辺が一致する平行移動の多角形（穴ありを含む）で変換差の上限を検査します。曲面は読込後のトリム付き面と接続関係が完全一致する場合だけ照合し、対応不明の面は保留します。
      </p>
      <details>
        <summary>検査の分割上限</summary>
        <label className="simulation-field">
          比較するパッチ対の上限
          <input
            type="number"
            min={1}
            max={50000}
            step={1}
            value={maxPairs}
            onChange={(e) => {
              clear();
              setMaxPairs(e.target.value);
            }}
          />
        </label>
        <p>最大50,000組。上限で停止した場合は未評価領域が残り、全域の下限を保証できません。</p>
      </details>
      <details>
        <summary>線分群と曲面の接触を調べる（任意）</summary>
        <p>
          STEP座標で各端点の範囲を最小X Y Z、最大X Y
          Zの順に空白区切りで指定します。端点を除く全線分の接触を検査します。単独では肉厚を保証しません。
        </p>
        {ends.map((value, i) => (
          <label className="simulation-field" key={i}>
            端点{i ? 'B' : 'A'}の範囲 (mm)
            <input
              value={value}
              placeholder="0 0 0 1 1 1"
              onChange={(e) => {
                clear();
                setEnds(ends.map((x, j) => (j === i ? e.target.value : x)));
              }}
            />
          </label>
        ))}
      </details>
      {(
        [
          ['minimumMm', '必要肉厚'],
          ['conversionMm', 'CAD変換誤差'],
          ['numericalMm', '数値誤差'],
          ['manufacturingMm', '製造公差'],
        ] as const
      ).map(([k, label]) => (
        <label className="simulation-field" key={k}>
          {label} (mm)
          <input
            step="any"
            type="number"
            min="0"
            value={fields[k]}
            onChange={(e) => {
              clear();
              edit({ ...fields, [k]: e.target.value });
            }}
          />
        </label>
      ))}
      <label>
        <input
          type="checkbox"
          checked={oblique}
          onChange={(e) => {
            clear();
            include(e.target.checked);
          }}
        />
        斜交も含む（法線の内積 ≤ {oblique ? '−0.25' : '−0.5'}）
      </label>
      <p>
        誤差・公差は片面ごとの上限を入力してください。下限は対向関係と形状の位相が変わらない場合の条件付きです。
      </p>
      {job.current ? (
        <button
          type="button"
          onClick={() => {
            clear();
            show('中止');
          }}
        >
          肉厚検査を中止
        </button>
      ) : (
        <button type="button" disabled={!valid} onClick={start}>
          STEPを送信して肉厚を検査
        </button>
      )}
      <p role="status">{message}</p>
      {result && (
        <div>
          <WallView report={result} minimum={Number(fields.minimumMm)} />
          <p>
            {!reference
              ? 'CAD変換誤差は入力値を仮定（参照なし）'
              : result.conversionCheck?.upperMm == null
                ? '変換前の面対応を確認できません'
                : `変換差の上限 ${result.conversionCheck.upperMm.toPrecision(7)} mm（${result.conversionCheck.faces?.length} 面）・${result.conversionCheck.withinAllowance ? '入力公差内' : '入力公差を確認できないため保留'}`}
          </p>
          {result.conversionCheck?.mode === 'exact-trimmed-brep' && (
            <p>参照STEPとトリム付き面・有向辺・頂点の対応が一致</p>
          )}
          <Witness report={result} />
          <RimEvidence report={result} />
          <p>STEP上の必要厚さ {result.requiredStepMm} mm</p>
          <p>
            {result.status === 'conditional' &&
            !result.unresolved.length &&
            result.conditionalLowerMm === Number(fields.minimumMm)
              ? '条件付き保証下限 ' + result.conditionalLowerMm + ' mm'
              : result.status === 'thin-sample'
                ? '必要肉厚を下回る線分を検出'
                : result.status === 'allowance-not-met'
                  ? '公差を含む必要厚さに不足'
                  : result.boundaryConflict
                    ? '入力誤差内で境界が一致しません'
                    : result.rimCheck
                      ? '要求値での全域保証は保留'
                      : '全域の保証下限は未確定'}
          </p>
          <p>
            実測上限{' '}
            {result.measuredUpperMm == null
              ? '未取得'
              : result.measuredUpperMm.toPrecision(7) + ' mm'}
            {result.samples?.shortest && <>（面 {result.samples.shortest.faces.join(' / ')}）</>}
          </p>
          <p>
            {result.unresolved.includes('pair budget') && <>パッチ対の比較上限で停止 · </>}
            未評価領域 {result.unresolved.length ? result.unresolved.join('、') : 'なし'}
            {result.proof && <> · 比較 {result.proof.pairs} 組</>}
          </p>
          {result.proof && (
            <p>
              全パッチ対の被覆 {result.proof.complete ? '完了' : '未完了'}（{result.proof.rootPairs}{' '}
              組） · 斜交空洞 {result.proof.affineCavities} 件 · 空隙通過を確認{' '}
              {result.proof.exteriorCovers?.length ?? 0} 組 · うち端点範囲を分割{' '}
              {result.proof.exteriorSections?.filter((parts) => parts.length > 1).length ?? 0} 組
              {result.proof.exteriorSections?.map(
                (parts, i) =>
                  parts.length > 1 && (
                    <small key={i}>
                      {' '}
                      面対 {result.proof?.exteriorCovers?.[i].join(' / ')} · 部分ごとの根拠{' '}
                      {parts.map((v) => (v === 'distance' ? '距離下限' : 't=' + v)).join('、')}
                    </small>
                  ),
              )}
            </p>
          )}
          {!!result.proof?.trimWires?.length && (
            <details>
              <summary>トリムの接続根拠（{result.proof.trimWires.length} 周）</summary>
              {result.proof.trimWires.map((w, i) => (
                <p key={i}>
                  面 {w.face} · 周 {w.wire} · UV端点補正候補 {w.candidates ?? '不明'} ·{' '}
                  {{
                    'closed-uv': 'UV閉路',
                    'common-guard': '候補共通の範囲のみ',
                    'unique-matching': '一意の接続',
                    'spatial-interior': '3Dの四辺と曲面を照合し、内側だけを確認',
                    'partial-loop': 'STEPで確認できた辺の順序で候補を限定',
                    'input-loop': '検査STEPの有向閉路を確認',
                    'source-loop': '参照STEPと検査STEPの有向閉路が一致',
                    'oriented-walk': '有向順序で照合',
                    'cycle-consensus': '全閉路で共通の範囲のみ',
                    'unique-cycle': '単一の閉路を確認',
                  }[w.method] ?? '未確定'}
                  {w.interiorUv && <> · 内側のUV範囲（境界を除く） {w.interiorUv.join(' / ')}</>}
                  {w.sourceOrder && <> · 辺の順序 {w.sourceOrder.join(' → ')}</>}
                  {w.orderEvidence === 'inspected-step' && <> · 検査STEP内の接続情報のみ</>}
                  {w.boundOrder && <> · STEP面の境界と照合</>}
                  {w.adjacency && (
                    <>
                      {' '}
                      · 隣接面の共有辺 {w.adjacency.edgeCount} 本を照合
                      {w.adjacency.splineCount && (
                        <> · Bスプライン {w.adjacency.splineCount} 本の制御点と節点が一致</>
                      )}
                      {!!(w.adjacency.recoveredEdges || w.adjacency.recoveredVertices) && (
                        <>
                          {' '}
                          · 辺 {w.adjacency.recoveredEdges} 本と頂点 {w.adjacency.recoveredVertices}{' '}
                          点の対応を復元
                        </>
                      )}
                    </>
                  )}
                  {w.fixedSlots !== undefined && <> · 順序位置を特定した辺 {w.fixedSlots} 本</>}
                  {w.matchedCycles !== undefined && <> · 照合後の閉路 {w.matchedCycles} 通り</>}
                  {w.vertexOrder && <> · 3D頂点から確定した順序 {w.vertexOrder.join(' → ')}</>}
                  {w.connectionCheck === 'cycle-parity' && (
                    <> · 接続候補の全閉路で交差の偶奇を照合</>
                  )}
                  {w.sourceConflict && <> · 有向順序をUV端点で確認できず</>}
                  {!!w.seamUses && <> · 継ぎ目 {w.seamUses} 辺</>}
                  {!!w.degenerateUses && <> · 縮退辺 {w.degenerateUses} 本</>}
                  {w.cycles !== undefined && <> · 有向閉路 {w.cycles} 通り</>}
                  {w.guardsUv?.map((g, k) => (
                    <small key={k}>
                      {' '}
                      保護UV {g.map(([a, b]) => '[' + a + ', ' + b + ']').join(' ')}
                    </small>
                  ))}
                </p>
              ))}
            </details>
          )}
          {[result.chordCheck, ...(result.proof?.familyChecks ?? [])].map(
            (check, i) =>
              check && (
                <div key={i}>
                  <strong>
                    {i === 0 ? '指定線分群' : '検査中の線分群'} ·{' '}
                    {check.proven ? '全線分で内部接触を確認' : '接触未確定'}（
                    {check.attempts.length} 件）
                  </strong>
                  {check.side && (
                    <p>
                      {check.side.status === 'material'
                        ? check.side.scope === 'open-segments'
                          ? '指定線分群は端点を除く全区間が材料内'
                          : '指定線分群の全区間が材料内'
                        : check.side.status === 'exterior'
                          ? '指定線分群は全て材料外を通過 · t = ' + check.side.parameter
                          : '指定線分群の材料内外は判定保留'}
                      {check.side.anchorMm && (
                        <> · 境界を横切らない経路の基準点 (mm) {check.side.anchorMm.join(' / ')}</>
                      )}
                    </p>
                  )}
                  {check.attempts.map((a, j) => (
                    <p key={j}>
                      面 {a.face} ·{' '}
                      {a.method === 'shared-open-chord'
                        ? '全線分に共通する開区間で接触を確認'
                        : a.method === 'graph-crossing'
                          ? '投影線分上の2断面で接触を確認'
                          : a.method === 'quantified-rational'
                            ? '全称判定'
                            : a.method === 'spatial-chords'
                              ? '非共面の線分群で接触'
                              : a.method === 'bivariate-factor'
                                ? 'トリム内の二変数因子で接触'
                                : a.method === 'retained-isocurve'
                                  ? 'トリム内の等パラメータ曲線で交差'
                                  : a.method === 'swept-graph'
                                    ? '曲面上の共通断面で接触'
                                    : a.method === 'common-polynomial'
                                      ? '共通根'
                                      : a.method === 'continuous-graph'
                                        ? '連続交差'
                                        : '判定保留'}{' '}
                      ·{' '}
                      {a.parameterOpen
                        ? '交点パラメータ t ∈ (' + a.parameterOpen.join(', ') + ')'
                        : a.method === 'plane-separation'
                          ? '端点を除いて平面と交わらない線分あり'
                          : a.method === 'graph-separation'
                            ? '端点を除いて曲面と交わらない線分あり'
                            : a.reason}
                      {a.method === 'graph-crossing' && a.contactRange && (
                        <small> · 交点の包含区間 [{a.contactRange.join(', ')}]</small>
                      )}
                      {a.searchRegion === 'oblique-strip' && a.displayRange && (
                        <>
                          <br />
                          交点の包含区間 [{a.displayRange.join(', ')}]
                          <br />
                          <small>
                            斜めのUV領域で両側の符号を確認。区間は外向きに丸めて表示。厳密値と四隅はJSONに記録。
                          </small>
                        </>
                      )}
                      {a.uvCorners && a.contactRange && !a.displayRange && (
                        <small>
                          {' '}
                          {a.searchRegion === 'endpoint-projection' && <>端点の投影から探索 · </>}
                          交点の包含区間 [{a.contactRange.join(', ')}] · UV領域の四隅{' '}
                          {a.uvCorners.map((pt) => pt.join(' / ')).join('、')}
                          {a.edgeGraph && (
                            <>
                              {' '}
                              · 曲線境界（正規化した{a.edgeGraph.dependent === 'u' ? 'v' : 'u'} ∈ [
                              {a.edgeGraph.interval.join(', ')}]）
                            </>
                          )}
                        </small>
                      )}
                      {a.factorMultiplicity && (
                        <small>
                          {' '}
                          曲面と平面の共通因子の重複度 {a.factorMultiplicity} · UV{' '}
                          {a.uvRegions?.map((r) => r.join(' / ')).join('、')}
                        </small>
                      )}
                      {a.sectionInterval && (
                        <small>
                          {' '}
                          曲面断面の共通因子 {a.sectionMultiplicity}重根 [
                          {a.sectionInterval.join(', ')}]
                        </small>
                      )}
                      {a.roots?.map((r, k) => (
                        <small key={k}>
                          {' '}
                          {r.multiplicity}重根 [{r.interval.join(', ')}]
                        </small>
                      ))}
                    </p>
                  ))}
                  {check.reason && <small>{check.reason}</small>}
                </div>
              ),
          )}
          {!!result.proof?.guardedTrimJoins && (
            <p>
              トリム端点の接続 {result.proof.guardedTrimJoins} 件。接続が各端点の周囲
              {result.proof.trimJoinGuardUv}（曲面のUV座標）内に収まることが保証の前提です。
            </p>
          )}
          {result.unsupportedFace && (
            <p>
              面対の作成前に停止 · 未対応面 {result.unsupportedFace.face} ·{' '}
              {result.unsupportedFace.surface} · UV {result.unsupportedFace.uv.join(' / ')}
            </p>
          )}
          {result.proof?.stoppedAt?.map((region, i) => (
            <p key={i}>
              検査停止位置 面 {region.face}、分割深さ {region.depth}、
              {region.uv && <>UV {region.uv.join(' / ')} · </>}
              XYZ (mm) {region.boxMm.map(([a, b]) => `[${a}, ${b}]`).join(' ')}
            </p>
          ))}
          <a
            download="wall.json"
            href={
              'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(result))
            }
          >
            肉厚検査JSON
          </a>
        </div>
      )}
    </details>
  );
}
