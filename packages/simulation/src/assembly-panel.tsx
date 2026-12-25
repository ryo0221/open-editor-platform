import { HistoryView } from './history-view';
import { stateAt, states } from './history-geometry';
import { ResultTimelineControls } from './result-timeline';
import { useState, useRef, useEffect } from 'react';
import { PressureSurface, type PressurePatch } from './pressure-surface';
type SurfaceLayer = {
  deformedPatch?: PressurePatch | null;
  finiteStrain?: boolean;
  facetSwitches?: number;
  remappedSites?: number;
  forceResidual?: number;
  releaseMotion?: {
    initialNmm: number;
    history: {
      seconds: number;
      bulkNmm: number;
      coatingNmm: number;
      bulkKineticNmm: number;
      tipKineticNmm: number;
      dissipatedNmm: number;
      residualNmm: number;
    }[];
  } | null;
  sites: { id: number; pointMm: number[]; pressureMPa: number; slip: boolean }[];
  frictionNmm: number;
  storedNmm: number;
  bulkNmm?: number;
  maxElasticMm?: number;
  residualMm?: number;
  iterations?: number;
};
function PressureMap({ layer }: { layer: SurfaceLayer }) {
  const pts = layer.sites.map(({ pointMm: [x, y, z], ...rest }) => ({
    ...rest,
    x: y - x * 0.5,
    y: x * 0.3 - z,
  }));
  const motion = layer.releaseMotion;
  const end = motion?.history.at(-1);
  if (!pts.length && motion && end)
    return (
      <span>
        {' '}
        完全離間後の連成応答（静止から瞬時に解放、再衝突なし） {end.seconds.toPrecision(4)} s。単位
        N mm。初期 {motion.initialNmm.toPrecision(6)}、母材弾性 {end.bulkNmm.toPrecision(5)}
        、被膜弾性 {end.coatingNmm.toPrecision(5)}、母材運動 {end.bulkKineticNmm.toPrecision(5)}
        、被膜運動 {end.tipKineticNmm.toPrecision(5)}、散逸 {end.dissipatedNmm.toPrecision(5)}
        、収支残差 {end.residualNmm.toExponential(2)}。安全判定保留。
      </span>
    );
  if (!pts.length) return <span> 接触点なし</span>;
  const xmin = Math.min(...pts.map((p) => p.x)),
    ymin = Math.min(...pts.map((p) => p.y));
  const scale = 160 / Math.max(1e-9, ...pts.map((p) => Math.max(p.x - xmin, p.y - ymin)));
  const peak = Math.max(...pts.map((p) => p.pressureMPa));
  return (
    <span>
      {' '}
      被膜接触 {pts.length} 点、滑り {pts.filter((p) => p.slip).length} 点。面圧 0（青）〜
      {peak.toFixed(3)} MPa（赤）、黒枠は滑り。累積摩擦仕事 {layer.frictionNmm.toPrecision(5)} N mm
      {layer.finiteStrain && (
        <span>
          {' '}
          有限ひずみ・前姿勢からの接触三角形の変更 {layer.facetSwitches} 点、反復中の再対応{' '}
          {layer.remappedSites} 点、力残差 {layer.forceResidual?.toExponential(2)}。
        </span>
      )}
      {layer.bulkNmm != null && (
        <span>
          {' '}
          両母材の弾性エネルギー {layer.bulkNmm.toPrecision(5)} N mm、最大弾性変位{' '}
          {layer.maxElasticMm?.toPrecision(5)} mm、連成反復 {layer.iterations} 回、変位残差{' '}
          {layer.residualMm?.toPrecision(3)} mm
        </span>
      )}
      {layer.deformedPatch && <PressureSurface patch={layer.deformedPatch} />}
      <svg
        viewBox="0 0 180 180"
        role="img"
        aria-label="接触面圧と滑りの斜投影"
        style={{ display: 'block', width: '100%', maxWidth: 320, background: '#eff4fa' }}
      >
        {pts.map((p) => (
          <circle
            key={p.id}
            cx={10 + scale * (p.x - xmin)}
            cy={10 + scale * (p.y - ymin)}
            r="4"
            stroke={p.slip ? 'black' : 'none'}
            fill={`hsl(${220 * (1 - p.pressureMPa / peak)} 85% 48%)`}
          >
            <title>
              {p.id} · {p.pressureMPa.toPrecision(5)} MPa
            </title>
          </circle>
        ))}
      </svg>
    </span>
  );
}
type Scan = {
  rigidScan: true;
  history: {
    pose: number[];
    pairs: {
      bodies: number[];
      distanceMm: number;
      intersectionMm3: number;
      faces: number[][];
      nearestSourcePairs?: number[][];
      changedSourcePairs?: boolean;
      surfaceLayer?: SurfaceLayer;
      pointContact?: { normalN: number; frictionNmm: number; forceN: number[] };
    }[];
  }[];
};
type Result = {
  areas: number[];
  vertices: number[][];
  triangles: number[][];
  initialDamage?: boolean[];

  rigidScan?: false;
  releaseMotion?: {
    removedInterfaceNmm: number;
    history: {
      coating?: { elasticNmm: number; kineticNmm: number; dissipatedNmm: number };
      seconds: number;
      strainNmm: number;
      kineticNmm: number;
    }[];
  } | null;
  forceControl?: { firstTurningPointN?: number } | null;
  discovered?: { distanceMm: number; initialFaces: number[] };
  points: number[][];
  history: {
    force: number[];
    directionalWork?: {
      totalNPerMm: number;
      negative: boolean;
      spectrum?: { lowerEigenNPerMm?: number; status: string };
    } | null;
    growthArea: number;
    positions?: number[][];
    master?: number[][];
    slave?: number[][];
    displacement?: number[];
    normalMPa: number[];
    opening: number[];
    slip: boolean[];
    damage: number[];
    returnedWorkNmm?: number;
    suppliedWorkNmm?: number;
    energyGapNmm?: number;
    normalTransportNmm?: number;
    balanceResidualNmm?: number;
    frictionWork: number;
    masterTriangles?: number[] | null;
    pressureHold?: string | null;
    crackFront?: number[][][];
  }[];
};
function InterfaceHistory({
  data,
  index,
  seek,
  close,
}: {
  data: Result;
  index: number;
  seek: (n: number) => void;
  close: () => void;
}) {
  const [pressure, showPressure] = useState(false);
  const [probe, inspect] = useState(0);
  const row = data.history[index]!;
  const sliding = !!row.masterTriangles;
  const points = row.positions ?? data.points;
  const codes = points.map((_, i) => stateAt(row, i, data.initialDamage));
  const count = (n: number) => codes.filter((v) => v === n).length;
  const previous = data.history[index - 1];
  const recontact = previous?.masterTriangles?.every((id) => id < 0) && count(2) + count(3) > 0;
  const phase = sliding
    ? recontact
      ? '再接触'
      : count(0) === points.length
        ? '完全離間'
        : count(3)
          ? '滑り'
          : count(2)
            ? '押付け・固着'
            : '離間'
    : row.growthArea > 0
      ? 'き裂進展'
      : count(5)
        ? '剥離開始'
        : '初期状態';
  const domain = data.history.flatMap((r) =>
    r.master && r.slave ? [...r.master, ...r.slave] : [],
  );
  const radius = Math.sqrt(data.areas.reduce((a, b) => a + b, 0) / points.length) * 0.29;
  const max = data.history.reduce(
    (p, h) =>
      h.normalMPa.reduce((x, v, i) => (h.masterTriangles?.[i] === -1 ? x : Math.max(x, -v)), p),
    0,
  );
  const value = pressure
    ? count(0) === points.length
      ? '面圧 MPa · 全点対応なし・未評価'
      : '面圧 MPa · 対応なしは除外'
    : sliding
      ? '固着 ' +
        count(2) +
        ' · 滑り ' +
        count(3) +
        ' · 対応なし ' +
        count(0) +
        ' / ' +
        points.length
      : '進展面積 ' + row.growthArea.toPrecision(5) + ' mm²';
  return (
    <HistoryView
      title={sliding ? '摩擦接触' : '界面損傷'}
      axis="履歴の増分"
      domain={domain.length ? domain : data.vertices}
      index={index}
      seek={seek}
      count={data.history.length}
      close={close}
      controls={
        sliding ? (
          <button type="button" aria-pressed={pressure} onClick={() => showPressure(!pressure)}>
            {pressure ? '状態' : '面圧'}
          </button>
        ) : undefined
      }
      frame={{
        title: phase + ' · 増分 ' + (index + 1),
        value,
        note: row.positions
          ? '実変形位置 · 青緑は相手面 · 補間なし'
          : '基準配置 · 記録された前縁と損傷のみ',
        surface: { vertices: row.slave ?? data.vertices, triangles: data.triangles },
        partner: row.master ? { vertices: row.master, triangles: data.triangles } : undefined,
        radius,
        samples: pressure
          ? {
              points,
              values: row.normalMPa.map((v, i) => (codes[i] === 0 ? NaN : Math.max(0, -v))),
              range: [0, max],
            }
          : {
              points,
              values: codes,
              classes: sliding ? states.slice(0, 4) : states,
              front: row.crackFront,
            },
      }}
    >
      <p>駆動変位 {row.displacement?.join(' / ')} mm</p>
      <label>
        標本番号{' '}
        <input
          aria-label="標本番号"
          type="number"
          min={1}
          max={points.length}
          value={probe + 1}
          onChange={(e) =>
            inspect(Math.max(0, Math.min(points.length - 1, Math.floor(+e.target.value) - 1)))
          }
        />
      </label>
      <p data-master={row.masterTriangles?.[probe]}>
        {states[codes[probe]].label} ·{' '}
        {codes[probe] === 0
          ? '圧力未評価'
          : sliding
            ? '相手三角形 ' +
              row.masterTriangles?.[probe] +
              ' · 面圧 ' +
              Math.max(0, -row.normalMPa[probe]).toPrecision(5) +
              ' MPa'
            : '損傷 ' + row.damage[probe].toPrecision(4)}
      </p>
      <p>XYZ {points[probe].map((x) => x.toFixed(3)).join(' / ')} mm</p>
      {!sliding && (
        <p>
          前縁 {row.crackFront?.length ?? 0} 区間 ·{' '}
          {row.directionalWork?.negative ? '負の方向剛性を検出' : '不安定化は未確定'} ·
          動的破断は未評価
        </p>
      )}
    </HistoryView>
  );
}
export function AssemblyPanel({
  names,
  binding,
  post,
}: {
  names: string[];
  binding: string;
  post: (data: unknown, signal: AbortSignal) => Promise<unknown>;
}) {
  const [bulk, setBulk] = useState<BulkResult>();
  const [scan, setScan] = useState<Scan>();
  const [text, change] = useState(() =>
    JSON.stringify(
      {
        ...(!names.length ? { autoGapMm: 1 } : {}),
        interfaces: (names.length ? names : ['自動探索']).map((name, i) => ({
          name,
          law: names.length ? 'cohesive' : 'friction',
          largeSliding: !names.length,
          gap: 0,
          mu: 0.2,
          kn: 10000,
          kt: 5000,
          normal: i ? 50 : 10,
          shear: i ? 40 : 8,
          GIc: 0.3,
          GIIc: 0.8,
          eta: 1.5,
          source: 'synthetic N/mm',
        })),
        maxPenetration: 0.01,
        substeps: 1,
        path: [
          [0.001, 0, 0],
          [0.003, 0, 0],
          [0.005, 0, 0],
        ],
      },
      null,
      2,
    ),
  );
  const [msg, set] = useState('');
  const [result, save] = useState<Result>();
  const [index, select] = useState(0);
  const task = useRef<AbortController | undefined>(undefined);
  useEffect(
    () => () => {
      task.current?.abort();
      task.current = undefined;
    },
    [],
  );
  const [review, open] = useState(false);
  const [rotated, rotate] = useState(false);
  const reset = () => {
    save(undefined);
    setScan(undefined);
    setBulk(undefined);
    set('');
  };
  const exportSettings = () => {
    try {
      const conditions: unknown = JSON.parse(text);
      if (!conditions || Array.isArray(conditions) || typeof conditions !== 'object') throw Error();
      const content = JSON.stringify({ format: 'cad-assembly/v1', binding, conditions }, null, 2);
      const a = document.createElement('a');
      a.download = 'assembly-conditions.json';
      a.href = URL.createObjectURL(new Blob([content], { type: 'application/json' }));
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch {
      set('組立条件のJSONを確認してください');
    }
  };
  const restore = async (file: File) => {
    if (task.current) return;
    reset();
    const job = new AbortController();
    task.current = job;
    set('条件を読込中');
    try {
      if (file.size > 12000000) throw Error();
      const input = JSON.parse(await file.text());
      if (task.current !== job) return;
      if (
        input.format !== 'cad-assembly/v1' ||
        input.binding !== binding ||
        !input.conditions ||
        typeof input.conditions !== 'object' ||
        Array.isArray(input.conditions)
      )
        throw Error();
      change(JSON.stringify(input.conditions, null, 2));
      set('組立条件を復元しました。再計算してください。');
    } catch {
      if (task.current === job)
        set('組立条件の形式、対象形状、配置、材料、荷重、拘束、メッシュの一致を確認してください');
    } finally {
      if (task.current === job) task.current = undefined;
    }
  };
  const start = async () => {
    const job = new AbortController();
    task.current = job;
    set('計算中');
    save(undefined);
    setScan(undefined);
    setBulk(undefined);
    try {
      const response = (await post(JSON.parse(text), job.signal)) as Result | Scan | BulkResult;
      if (task.current !== job || job.signal.aborted) throw Error();
      if ('bulkPhase' in response) {
        if (!response.history.length || !response.points.length) throw Error();
        setBulk(response);
        set('母材進展計算完了');
        return;
      }
      if (response.rigidScan) {
        setScan(response);
        set('姿勢検査完了');
        return;
      }
      if (!response.history?.length || !response.points?.length) throw Error();
      select(response.history.length - 1);
      save(response);
      set('組立解析完了');
    } catch {
      if (task.current === job)
        set(job.signal.aborted ? '中止' : '入力・支持・収束を確認してください。判定保留');
    } finally {
      if (task.current === job) task.current = undefined;
    }
  };
  const row = result?.history[index];
  const project = ([x, y, z]: number[]) => {
    const u = rotated ? -y : x;
    const v = rotated ? x : y;
    return [(u - v) * 0.707, (u + v - 2 * z) * 0.408];
  };
  const points = result?.points.map(project) ?? [];
  const xs = points.map((p) => p[0]),
    ys = points.map((p) => p[1]);
  const left = Math.min(...xs),
    top = Math.min(...ys);
  const scale = Math.min(290 / (Math.max(...xs) - left), 160 / (Math.max(...ys) - top));
  return (
    <details>
      <summary>組立STEPの界面解析</summary>
      <p>
        同一サイトに全STEP・配置・材料・面設定を送信します。固定面を保持し、力の作用面すべてに共通の変位履歴
        path（世界座標 mm）を与えます。元の力は適用しません。
      </p>
      <p>
        一次四面体・既定は小滑り。初期一致面の全組に friction、摩擦係数
        mu（0〜2）、largeSliding=true で法線固定の大滑り探索を選べます。大滑りの各区間を substeps
        等分し、合計100増分まで指定できます。接合順に friction または cohesive。初期き裂は crack
        に中心 center と半径 radius
        を指定します。interfaceRefinements（0〜4）で界面積分を細分化します。例は合成値です。強度・寿命判定は保留します。
      </p>
      {!names.length && (
        <p>
          未接合の2体は autoGapMm 以内の同形の対向平面を探索します。gap は0のままにし、path
          に初期隙間を含む移動を指定してください。
        </p>
      )}
      <button
        type="button"
        disabled={!!task.current}
        onClick={() => {
          change(
            JSON.stringify(
              {
                rigidScan: true,
                movingBody: 1,
                pivot: [0, 0, 0],
                axis: [0, 0, 1],
                poses: [0, 90, 180, 270, 360].map((a) => [0, 0, 0, a]),
              },
              null,
              2,
            ),
          );
          save(undefined);
          setScan(undefined);
          setBulk(undefined);
          set('');
        }}
      >
        大回転の姿勢検査の例を入力
      </button>
      <p>
        姿勢検査では movingBody（0始まり）を pivot 周りに回転し、各姿勢 [X, Y, Z,
        角度]（mm、度）で全組の距離と干渉体積を調べます。姿勢間の衝突・反力は未評価です。
      </p>
      <button type="button" onClick={exportSettings} disabled={!!task.current}>
        組立条件を保存
      </button>
      <label>
        組立条件を読込
        <input
          type="file"
          accept=".json"
          disabled={!!task.current}
          style={{ maxWidth: '100%' }}
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = '';
            if (file) void restore(file);
          }}
        />
      </label>
      <textarea
        aria-label="組立界面条件"
        disabled={!!task.current}
        style={{ width: '100%' }}
        rows={7}
        value={text}
        onChange={(e) => {
          change(e.target.value);
          setScan(undefined);
          setBulk(undefined);
          save(undefined);
          set('');
        }}
      />
      {msg === '計算中' ? (
        <button
          type="button"
          onClick={() => {
            const pending = task.current;
            task.current = undefined;
            pending?.abort();
            reset();
            set('中止');
          }}
        >
          中止
        </button>
      ) : (
        <button type="button" onClick={() => void start()}>
          組立解析を実行
        </button>
      )}
      <p>{msg}</p>
      {bulk && <BulkHistory data={bulk} />}
      {scan && (
        <section>
          {scan.history.map((s, i) => (
            <details key={i} open={i === 0}>
              <summary>{s.pose.join(' / ')}°</summary>
              {s.pairs.map((pair) => (
                <p key={pair.bodies.join('-')}>
                  ボディ {pair.bodies.join('–')} · 距離 {pair.distanceMm.toFixed(5)} mm · 干渉{' '}
                  {pair.intersectionMm3.toFixed(5)} mm³ · 最近点の面{' '}
                  {pair.faces.map((x) => x.join(',')).join(' / ')}
                  {pair.nearestSourcePairs && (
                    <span>
                      {' '}
                      · 元の最近面の組{' '}
                      {pair.nearestSourcePairs.map((x) => x.join('–')).join(', ') || '未確定'}
                      {pair.changedSourcePairs && '（切替）'}。剛体姿勢での候補。
                    </span>
                  )}
                  {pair.surfaceLayer && <PressureMap layer={pair.surfaceLayer} />}
                  {pair.pointContact && (
                    <span>
                      {' '}
                      単一点・弾性被膜の近似。法線力 {pair.pointContact.normalN.toFixed(
                        4,
                      )} N、力 {pair.pointContact.forceN.map((v) => v.toFixed(4)).join(' / ')}{' '}
                      N、累積摩擦仕事 {pair.pointContact.frictionNmm.toFixed(5)} N
                      mm。多点接触・固着は未評価。
                    </span>
                  )}
                </p>
              ))}
            </details>
          ))}
          <a
            download="poses.json"
            href={'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(scan))}
          >
            姿勢検査JSON
          </a>
        </section>
      )}
      {result?.discovered && (
        <p>
          検出した初期隙間 {result.discovered.distanceMm.toFixed(6)} mm · 面{' '}
          {result.discovered.initialFaces.join(' / ')}
        </p>
      )}
      {row && result && (
        <>
          {result.history.every((h) => h.normalMPa && h.damage && h.slip) &&
            row.damage?.length === result.points.length && (
              <button type="button" onClick={() => open(true)}>
                界面履歴を3Dで確認
              </button>
            )}
          {review ? (
            <InterfaceHistory data={result} index={index} seek={select} close={() => open(false)} />
          ) : (
            <ResultTimelineControls
              count={result.history.length}
              index={index}
              seek={select}
              axis={'増分 ' + (index + 1)}
              label="増分"
            />
          )}
          <p>
            基準配置の点 · 補間なし · {row.masterTriangles?.filter((k) => k < 0).length ?? '—'}{' '}
            点が対応なし ·{' '}
            {
              row.normalMPa?.filter((p, i) => p === 0 && (row.masterTriangles?.[i] ?? 0) >= 0)
                .length
            }{' '}
            点が法線応力ゼロ · 滑り{' '}
            {row.slip?.filter((v, i) => v && (row.masterTriangles?.[i] ?? 0) >= 0).length} 点
          </p>
          <p>
            駆動力 {row.force.map((x) => x.toFixed(3)).join(' / ')} N · 進展面積{' '}
            {row.growthArea.toFixed(4)} mm²
          </p>
          <p>
            治具仕事（N mm）供給 {row.suppliedWorkNmm?.toPrecision(5)}、回収{' '}
            {row.returnedWorkNmm?.toPrecision(5)}
          </p>
          {result.forceControl?.firstTurningPointN != null && (
            <p>
              比例載荷で最初の一般化荷重極大 {result.forceControl.firstTurningPointN.toPrecision(6)}{' '}
              N （全履歴の標本値）。不安定破壊限界・安全率は判定保留。
            </p>
          )}
          {row.directionalWork?.spectrum && (
            <p>
              自由節点と治具の増分モード解析。
              {row.directionalWork.spectrum.status === 'negative witness'
                ? '負の二次仕事を持つモードを検出'
                : row.directionalWork.spectrum.status === 'positive lower estimate'
                  ? '下限行列の最小固有値は正'
                  : '判定保留'}
              。最小固有値推定{' '}
              {row.directionalWork.spectrum.lowerEigenNPerMm?.toPrecision(5) ?? '未確定'}
              。全荷重経路の破壊限界は未確定。
            </p>
          )}
          {row.directionalWork && (
            <p>
              直前の変位増分方向の二次仕事（治具変位増分の二乗で正規化）{' '}
              {row.directionalWork.totalNPerMm.toPrecision(6)} N/mm。
              {row.directionalWork.negative
                ? '負の二次仕事を検出。'
                : 'この方向だけでは安定性を確定できません。'}
            </p>
          )}
          {result.releaseMotion && (
            <p>
              瞬時除荷の別計算（治具固定・無減衰・再接触なし）。母材の初期ひずみエネルギー{' '}
              {result.releaseMotion.history[0]?.strainNmm.toPrecision(5)} N mm、最大運動エネルギー{' '}
              {Math.max(...result.releaseMotion.history.map((r) => r.kineticNmm)).toPrecision(5)} N
              mm。除去した界面ばねのエネルギー{' '}
              {result.releaseMotion.removedInterfaceNmm.toPrecision(5)} N mm。
              {result.releaseMotion.history.at(-1)?.coating ? (
                <span>
                  独立減衰モードの仮定による最終値（弾性・運動・散逸）{' '}
                  {Object.values(result.releaseMotion.history.at(-1)!.coating!)
                    .map((x) => x.toPrecision(5))
                    .join(' / ')}{' '}
                  N mm
                </span>
              ) : (
                '分配は未確定。'
              )}
            </p>
          )}
          {row.masterTriangles && (
            <p>
              大滑り試験・単位 N mm。摩擦仕事 {row.frictionWork.toPrecision(5)}、法線投影変更の仕事{' '}
              {row.normalTransportNmm?.toPrecision(5)}、離散収支残差{' '}
              {row.balanceResidualNmm?.toPrecision(5)}。投影変更を含めない差{' '}
              {row.energyGapNmm?.toPrecision(5)} N mm。基準配置の積分点。対応面なし{' '}
              {row.masterTriangles.filter((k) => k < 0).length} / {points.length}
              {(row.pressureHold || row.masterTriangles.some((k) => k < 0)) &&
                ' · 対応面なしの点は圧力未評価・判定保留'}
            </p>
          )}
          <details>
            <summary>基準配置の投影図を照合</summary>
            <button type="button" onClick={() => rotate(!rotated)}>
              界面を90度回転
            </button>
            <svg
              role="img"
              aria-label="界面節点の等角投影"
              viewBox="0 0 300 170"
              style={{ width: '100%', background: '#f1f5f9' }}
            >
              {points.map(([x, y], i) => (
                <circle
                  key={i}
                  data-master-triangle={row.masterTriangles?.[i]}
                  cx={5 + (x - left) * scale}
                  cy={5 + (y - top) * scale}
                  r="3"
                  fill={
                    row.masterTriangles?.[i] === -1
                      ? '#161e33'
                      : row.damage[i] >= 1
                        ? '#b91c1c'
                        : row.damage[i] > 0
                          ? '#e98010'
                          : row.slip[i]
                            ? '#9333ea'
                            : row.opening[i] > 0 && row.normalMPa[i] === 0
                              ? '#64748b'
                              : '#0369a1'
                  }
                >
                  <title>
                    {result.points[i].join(', ')} mm ·{' '}
                    {row.masterTriangles?.[i] === -1
                      ? '対応面なし・圧力未評価'
                      : (row.masterTriangles
                          ? '相手三角形 ' + row.masterTriangles[i] + ' · '
                          : '') +
                        row.normalMPa[i] +
                        ' MPa'}
                  </title>
                </circle>
              ))}
              {row.crackFront?.map((segment, i) => (
                <polyline
                  key={'front' + i}
                  stroke="#111827"
                  strokeWidth={1.5}
                  fill="none"
                  points={segment
                    .map(project)
                    .map(([x, y]) => [5 + (x - left) * scale, 5 + (y - top) * scale].join(','))
                    .join(' ')}
                />
              ))}
            </svg>
            <p>
              青 接着・固着、紫 滑り、灰 開口、濃紺 対応面なし、橙 損傷、赤 破断、黒線
              完全剥離の推定前縁。界面以外は表示対象外。
            </p>
          </details>
          <a
            download="assembly.json"
            href={
              'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(result))
            }
          >
            組立履歴JSON
          </a>
        </>
      )}
    </details>
  );
}

type BulkResult = {
  bulkPhase: true;
  series?: {
    accepted: boolean;
    method: 'grip' | 'reaction';
    reason?: string;
    numericalLimitN?: number | null;
    travelMm?: number[] | null;
    sampledLoadsN?: number[] | null;
    comparisons?: {
      relativePeakChange: number;
      postPeak: { maxPointwiseRelative: number | null };
    }[];
  };
  sweep?: { kind: 'sector' | 'prism'; stationsMm: number[] };
  settings: { path: number[][] };
  stabilityWindow?: { travelMm: number[]; reactionsN: number[] } | null;
  peakN: number;
  points: number[][];
  history: {
    trialWork?: {
      negativeTrial: boolean;
      curvatureNPerMm?: number;
      spectrum?: {
        minEigenNmm?: number;
        lowerNPerMm?: number | null;
        trialNPerMm?: number | null;
        positiveCurvature: boolean;
        positiveCone?: boolean;
        negativeAdmissible: boolean;
      };
    } | null;
    damage: number[];
    reactionN: number;
    fractureNmm: number;
    damageVolumeMm3: number;
  }[];
};

function BulkHistory({ data }: { data: BulkResult }) {
  const [step, setStep] = useState(data.history.length - 1);
  const [angle, rotate] = useState(25);
  const [expanded, show] = useState(false);
  const row = data.history[step]!;
  const a = (angle * Math.PI) / 180;
  const xy = data.points
    .map(([x = 0, y = 0, z = 0], i) => ({
      x: x * Math.cos(a) - y * Math.sin(a),
      y: -z + 0.35 * (x * Math.sin(a) + y * Math.cos(a)),
      d: row.damage[i]!,
    }))
    .sort((p, q) => p.d - q.d);
  const xs = xy.map((p) => p.x),
    ys = xy.map((p) => p.y);
  const x = Math.min(...xs),
    y = Math.min(...ys);
  const w = Math.max(...xs) - x,
    h = Math.max(...ys) - y;
  const r = Math.max(w, h) / 120;
  const spectrum = row.trialWork?.spectrum;
  const { series } = data;
  const checked = series?.accepted && series.method === 'grip';
  const travel = data.settings.path.map((v) => Math.hypot(...v));
  const last = travel.at(-1)!;
  const curve = data.history.map((point, i) => [
    6 + (288 * travel[i]!) / last,
    74 - (68 * point.reactionN) / Math.max(data.peakN, Number.EPSILON),
  ]);
  return (
    <section>
      <p>
        完全接着・等方性AT2・微小ひずみ。圧縮でも損傷するため引張の比較用。実材の破壊強度と安全率は保留。
      </p>
      {data.sweep && (
        <p>
          {data.sweep.kind === 'sector'
            ? '正方形断面の対称1/8領域（反力は全断面）'
            : '押出形状の全断面'}{' '}
          · 軸方向 {data.sweep.stationsMm.length - 1} 分割 · {data.points.length} 節点
        </p>
      )}
      <svg
        role="img"
        aria-label="母材の節点損傷分布"
        viewBox={[x - 3 * r, y - 3 * r, w + 6 * r, h + 6 * r].join(' ')}
        style={{ width: '100%', height: 220, background: '#102235' }}
      >
        {xy.map((p, i) => (
          <circle
            key={i}
            cx={p.x}
            cy={p.y}
            r={r * (1 + p.d)}
            fill={'hsl(' + 200 * (1 - p.d) + ',90%,65%)'}
            opacity={0.35 + 0.65 * p.d}
          />
        ))}
      </svg>
      <p>青 0（健全）～赤 1（完全損傷）</p>
      <label>
        回転角
        <input
          type="range"
          min={0}
          max={360}
          value={angle}
          onChange={(e) => rotate(+e.target.value)}
        />
      </label>
      <button type="button" onClick={() => show(true)}>
        母材損傷を3Dで確認
      </button>
      {expanded ? (
        <HistoryView
          title="母材き裂"
          domain={data.points}
          index={step}
          count={data.history.length}
          seek={setStep}
          close={() => show(false)}
          axis="母材荷重段階"
          frame={{
            title: '荷重段階 ' + step + ' · ' + travel[step].toPrecision(4) + ' mm',
            radius:
              Math.max(
                ...[0, 1, 2].map((k) => {
                  const c = data.points.map((p) => p[k]);
                  return Math.max(...c) - Math.min(...c);
                }),
              ) / 72,
            value: '損傷 0–1',
            note: '基準節点 · 損傷場から破断面を推定しません',
            samples: { points: data.points, values: row.damage, range: [0, 1] },
          }}
        >
          <p>
            反力 {row.reactionN.toPrecision(6)} N · 損傷体積 {row.damageVolumeMm3.toPrecision(6)}{' '}
            mm³
          </p>
          <p>{row.trialWork?.negativeTrial ? '負の試行仕事を検出' : '不安定化は未確定'}</p>
        </HistoryView>
      ) : (
        <ResultTimelineControls
          count={data.history.length}
          index={step}
          seek={setStep}
          axis={'荷重段階 ' + step}
          label="荷重段階"
        />
      )}
      <svg
        role="img"
        aria-label="変位に対する母材反力"
        viewBox="0 0 300 80"
        style={{ width: '100%', height: 92, background: '#102235' }}
      >
        <path d="M6 5V74H294" stroke="#94a9bd" fill="none" />
        <polyline
          points={curve.map((pair) => pair.join(',')).join(' ')}
          fill="none"
          stroke="#62dbe8"
          strokeWidth="1.6"
        />
        <circle cx={curve[step]![0]} cy={curve[step]![1]} r={3.4} fill="#fdc75b" />
      </svg>
      <p>
        変位 {travel[step]!.toPrecision(5)} mm · 反力 {row.reactionN.toPrecision(5)} N · 標本最大{' '}
        {data.peakN.toPrecision(5)} N
      </p>
      <p>
        破壊エネルギー {row.fractureNmm.toPrecision(5)} N mm · 損傷変数の体積積分{' '}
        {row.damageVolumeMm3.toPrecision(5)} mm³
      </p>
      {row.trialWork?.curvatureNPerMm !== undefined && (
        <p>
          増分方向の二次仕事 {row.trialWork.curvatureNPerMm.toPrecision(5)} N/mm ·{' '}
          {row.trialWork.negativeTrial ? '負の方向を検出' : '安定性未確定'}
        </p>
      )}
      {spectrum && (
        <p>
          {spectrum.minEigenNmm !== undefined ? (
            <>荷重制御の最小固有値 {spectrum.minEigenNmm.toPrecision(5)} N mm</>
          ) : (
            <>
              荷重制御の二次変分 · 接線下界 {spectrum.lowerNPerMm?.toPrecision(5) ?? '未確定'} N/mm
              {spectrum.trialNPerMm != null && (
                <> · 試行値 {spectrum.trialNPerMm.toPrecision(5)} N/mm</>
              )}
            </>
          )}{' '}
          ·{' '}
          {spectrum.negativeAdmissible
            ? '損傷が進む負の方向を検出'
            : spectrum.positiveCone
              ? '不可逆条件下の二次変分は正'
              : spectrum.positiveCurvature
                ? 'この段階の二次変分は正'
                : '符号未確定'}
          {checked ? '。' : '。不安定破壊限界は未確定'}
        </p>
      )}
      {data.stabilityWindow && (
        <p>
          二次変分の符号変化を検出した変位区間 {data.stabilityWindow.travelMm.join(' 〜 ')} mm
          （両端の反力 {data.stabilityWindow.reactionsN.map((f) => f.toPrecision(5)).join(' / ')}{' '}
          N）。{!checked && 'メッシュ依存性の確認が必要です。'}
        </p>
      )}
      {series && (
        <div role="status">
          {!series.accepted ? (
            <p>
              収束確認を保留しました。{series.reason ?? '連続2段の判定条件を満たしていません。'}
            </p>
          ) : series.method === 'grip' ? (
            <p>
              荷重制御での数値上の不安定化限界 {series.numericalLimitN?.toPrecision(6)} N
              （3メッシュ、荷重刻み半減）。共通区間 {series.travelMm?.join(' 〜 ')} mm。
              区間端の反力範囲 {series.sampledLoadsN?.map((v) => v.toPrecision(6)).join(' 〜 ')} N。
              離散計算で最初に検出した区間です。
            </p>
          ) : (
            <p>
              連続2段でピークとピーク後の各反力差が2%以内。
              {series.comparisons?.map(({ relativePeakChange, postPeak }, i) => (
                <span key={i}>
                  第{i + 1}段のピーク差 {(relativePeakChange * 100).toFixed(3)}%、 各点の最大差{' '}
                  {postPeak.maxPointwiseRelative == null
                    ? '未評価'
                    : (postPeak.maxPointwiseRelative * 100).toFixed(3) + '%'}
                  。
                </span>
              ))}
            </p>
          )}
        </div>
      )}
      <a
        download="bulk-phase.json"
        href={'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(data))}
      >
        母材進展JSON
      </a>
    </section>
  );
}
