import { RoundPanel } from './round-panel';
import { ShellPreview } from './shell-preview';
import { useEffect, useRef, useState } from 'react';
import {
  createArtifact,
  commitVersion,
  deserializeArtifact,
  contentHash,
} from '@editor-platform/artifact-core';
import {
  applyCadOperation,
  cadContentHash,
  insertFacetSolid,
  facetVolume,
  type CadOperation,
} from '@editor-platform/cad-core';
import {
  simulationContentHash,
  optimizeCad,
  optimizationProposal,
  bestOptimizationPoint,
  createOptimizationArtifact,
  type EvaluationReply,
  type OptimizationBase,
  type OptimizationPlan,
  type SimulationStaticStudy,
  type OptimizationStudy,
} from '@editor-platform/simulation-core';
import {
  ResultTimelineControls,
  recordRunOp,
  type StudyRunMessage,
  type StudyRunRequest,
} from '@editor-platform/simulation';
import { proposals } from '../cad/study-proposal';
import { downloadBlob } from '../model';

const metricLabels = {
  'max-displacement': '最大変位 (mm)',
  'max-von-mises': '最大ミーゼス応力 (MPa)',
  'reaction-force': '反力 (N)',
};
const outcomes = {
  unavailable: '評価不能',
  infeasible: '設計不成立',
  retryable: '再試行可能',
  cancelled: '取消',
};
type Done = Extract<StudyRunMessage, { type: 'done' }>;
export function evaluate(
  spawn: () => Worker,
  request: StudyRunRequest,
  signal: AbortSignal,
  progress: (step: string) => void,
  /** #306: the whole progress (its level too), for a caller that shows more than the step. */
  detail?: (progress: Extract<StudyRunMessage, { type: 'progress' }>['progress']) => void,
) {
  return new Promise<Done>((resolve, reject) => {
    signal.throwIfAborted();
    const worker = spawn();
    function stop() {
      worker.terminate();
      signal.removeEventListener('abort', cancel);
    }
    function cancel() {
      stop();
      reject(Error('取消'));
    }
    signal.addEventListener('abort', cancel);
    worker.onmessage = ({ data }: MessageEvent<StudyRunMessage>) => {
      if (data.type === 'progress') {
        progress(data.progress.step);
        detail?.(data.progress);
        return;
      }
      stop();
      if (data.type === 'done') resolve(data);
      else reject(Error(data.message));
    };
    worker.onerror = (e) => {
      stop();
      reject(Error(e.message || 'worker-error'));
    };
    try {
      worker.postMessage(request);
    } catch (e) {
      stop();
      reject(e);
    }
  });
}

function MaterialHistory({ field }: { field: NonNullable<Done['topology']> }) {
  const [at, seek] = useState<number>();
  const frames = field.snapshots ?? [];
  const sample = at === undefined ? undefined : frames[at];
  if (!field.shell) return null;
  return (
    <>
      {sample ? (
        <>
          <ResultTimelineControls
            count={frames.length}
            index={at!}
            seek={seek}
            axis={'SIMP 反復 ' + sample.step}
            label="材料配置の反復"
          />
          <p>
            反復0～{field.history.length - 1} · {field.stride}反復ごとと最終 · 密度しきい値{' '}
            {field.options.threshold} · コンプライアンス {field.history[sample.step].toPrecision(5)}{' '}
            N·mm
          </p>
          {sample.shell ? (
            <ShellPreview
              shell={sample.shell}
              label="反復密度の等値面"
              domain={frames.flatMap((f) => (f.shell ? [f.shell] : []))}
            />
          ) : (
            <p>等値面未取得（抽出不可または保存上限）</p>
          )}
          <button type="button" onClick={() => seek(undefined)}>
            再構成候補に戻る
          </button>
          <p>反復の参考表示。採用対象は最終再構成候補のみです。</p>
        </>
      ) : (
        <>
          <ShellPreview shell={field.shell} thickness={field.thickness} />
          {frames.length > 0 && (
            <button type="button" onClick={() => seek(0)}>
              材料配置の履歴
            </button>
          )}
        </>
      )}
    </>
  );
}

export function OptimizationPanel({
  base,
  study,
  request,
  unavailable,
  spawn,
  openCad,
}: {
  base: OptimizationBase;
  study: SimulationStaticStudy;
  request?: StudyRunRequest;
  unavailable?: string;
  spawn(): Worker;
  openCad(id: string): void;
}) {
  const { cad, analysis } = base;
  const parameters = cad.parameters.filter(
    (p) => p.type === 'length' && p.value !== undefined && p.value > 0,
  );
  const [ranges, setRanges] = useState(() =>
    parameters.map((p, i) => ({
      parameterId: p.id,
      unit: 'mm' as const,
      min: p.value! * 0.9,
      max: p.value! * 1.1,
      enabled: i === 0,
    })),
  );
  const [mode, setMode] = useState('pattern');
  const [samples, setSamples] = useState(3),
    [rounds, setRounds] = useState(1),
    [seed, setSeed] = useState(42);
  const [limit, setLimit] = useState('');
  const metrics = study.convergence.metrics.filter(
    (m): m is OptimizationPlan['minimize'] =>
      m === 'max-displacement' || m === 'max-von-mises' || m === 'reaction-force',
  );
  const [objective, setObjective] = useState(metrics[0]);
  const [fraction, setFraction] = useState(0.65),
    [automatic, setAutomatic] = useState(true),
    [tolerance, setTolerance] = useState(0.01),
    [filterRadius, setFilterRadius] = useState(0),
    [minimumWall, setMinimumWall] = useState(0),
    [fit, setFit] = useState(false),
    [deviation, setDeviation] = useState(0.1),
    [volumeTolerance, setVolumeTolerance] = useState(1),
    [simplify, setSimplify] = useState(false),
    [threshold, setThreshold] = useState(0.5),
    [iterations, setIterations] = useState(50);
  const [busy, setBusy] = useState(false),
    [progress, setProgress] = useState(''),
    [error, setError] = useState('');
  const [archive, setArchive] = useState<Blob>();
  const [result, setResult] = useState<OptimizationStudy>();
  const [selected, setSelected] = useState(-1);
  const [topology, setTopology] = useState<Done['topology']>();
  const active = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => active.current?.abort(), []);
  const source = analysis.source;
  const pin = {
    artifactId: base.analysisId,
    versionId: base.analysisVersion,
    contentHash: simulationContentHash(analysis),
  };
  const variables = ranges
    .filter((v) => v.enabled)
    .map(({ parameterId, min, max, unit }) => ({ parameterId, min, max, unit }));
  const reason = !base.analysisVersion
    ? '解析をバージョン保存してください。'
    : unavailable ||
      (!request
        ? '解析を準備中です。'
        : analysis.bodies?.length
          ? '単一部品を選択してください。'
          : study.convergence.levels < 2
            ? '収束確認には2段階以上のメッシュが必要です。'
            : mode === 'pattern' && (!variables.length || !objective)
              ? '寸法と収束指標を選択してください。'
              : '');
  function clear() {
    setResult(undefined);
    setArchive(undefined);
    setTopology(undefined);
    setSelected(-1);
    setProgress('');
    setError('');
  }
  // Import only settings. Never accept scores, geometry or executable edits from a file.
  async function loadSettings(file: File) {
    clear();
    setBusy(true);
    try {
      if (file.size > 16 * 1024 * 1024) throw Error('Study が大きすぎます。');
      const artifact = deserializeArtifact(await file.text());
      const version = artifact.versions.at(-1);
      if (
        artifact.kind !== 'cad-study' ||
        !version ||
        (await contentHash(version.content)) !== version.contentHash
      )
        throw Error('Study の内容を確認できません。');
      const data = version.content as OptimizationStudy & {
        method?: string;
        run?: { studyId: string };
        options?: StudyRunRequest['topology'];
      };
      if (
        data.schemaVersion !== 1 ||
        data.analysis.artifactId !== pin.artifactId ||
        data.analysis.versionId !== pin.versionId ||
        data.analysis.contentHash !== pin.contentHash ||
        data.cad.contentHash !== source.contentHash ||
        data.cad.artifactId !== source.artifactId ||
        data.cad.versionId !== source.versionId
      )
        throw Error('保存版が一致しません。');
      if (data.method === 'SIMP' && data.run?.studyId === study.id && data.options) {
        const { fraction, threshold, iterations } = data.options;
        if (
          !(
            fraction > 0 &&
            fraction < 1 &&
            threshold > 0 &&
            threshold < 1 &&
            Number.isSafeInteger(iterations) &&
            iterations > 0 &&
            iterations <= 500
          )
        )
          throw Error('材料配置の条件を確認してください。');
        setMode('topology');
        setFraction(Number(fraction));
        setThreshold(Number(threshold));
        setIterations(iterations);
        const o = data.options;
        if (
          ![
            o.tolerance ?? 0.01,
            o.filterRadius ?? 0,
            o.minimumWall ?? 0,
            o.deviation ?? 0.1,
            o.volumeTolerance ?? 1,
          ].every((v) => Number.isFinite(v) && v >= 0) ||
          (o.tolerance ?? 0.01) > 1
        )
          throw Error('許容差・半径・肉厚を確認してください。');
        setFit(o.fit === true);
        setDeviation(o.deviation ?? 0.1);
        setVolumeTolerance(o.volumeTolerance ?? 1);
        setAutomatic(o.automatic === true);
        setSimplify(o.simplify === true);
        setTolerance(o.tolerance ?? 0.01);
        setFilterRadius(o.filterRadius ?? 0);
        setMinimumWall(o.minimumWall ?? 0);
      } else if (data.studyId === study.id && data.search?.kind === 'pattern') {
        const search = data.search;
        if (
          data.limits.length > 1 ||
          data.limits.some((l) => l.metric !== 'max-von-mises') ||
          !metrics.includes(data.minimize) ||
          !Array.isArray(data.points) ||
          data.points.length > 64
        )
          throw Error('対象外の探索条件です。');
        await createOptimizationArtifact('Study', null, data, base);
        setRanges(
          ranges.map((r) => {
            const variable = search.variables.find((v) => v.parameterId === r.parameterId);
            return variable
              ? { ...r, min: variable.min, max: variable.max, enabled: true }
              : { ...r, enabled: false };
          }),
        );
        setLimit(data.limits[0]?.max.toString() ?? '');
        setObjective(data.minimize);
        setMode('pattern');
        setSamples(search.samples);
        setRounds(search.rounds);
        setSeed(search.seed);
      } else throw Error('解析ケースが一致しません。');
      setProgress('探索条件を復元しました。採用するには再評価してください。');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function start() {
    if (!request || reason || busy) return;
    clear();
    setBusy(true);
    const control = new AbortController();
    active.current = control;
    const { signal } = control;
    try {
      let file;
      if (mode === 'pattern') {
        const search = { kind: 'pattern' as const, variables, samples, rounds, seed };
        if (samples + 2 * rounds * variables.length > 64) throw Error('候補数の上限は64件です。');
        const plan: OptimizationPlan = {
          schemaVersion: 1,
          cad: {
            artifactId: source.artifactId,
            versionId: source.versionId,
            contentHash: source.contentHash,
          },
          analysis: pin,
          studyId: study.id,
          minimize: objective,
          limits: limit === '' ? [] : [{ metric: 'max-von-mises', max: Number(limit) }],
          search,
        };
        let completed = 0;
        const output = await optimizeCad(plan, base, async (batch) => {
          const replies: EvaluationReply[] = [];
          let next = 0;
          async function consume() {
            while (next < batch.length) {
              const i = next++,
                candidate = batch[i];
              if (signal.aborted) {
                replies[i] = { status: 'cancelled' };
                continue;
              }
              try {
                const { run } = await evaluate(
                  spawn,
                  {
                    ...request!,
                    doc: candidate.analysis,
                    cad: candidate.cad,
                    cadContentHash: candidate.contentHash,
                    candidate: true,
                  },
                  signal,
                  (step) => setProgress(completed + ' 件完了 · ' + step),
                );
                const record = recordRunOp(candidate.analysis, run);
                replies[i] =
                  'op' in record &&
                  record.op.type === 'recordRun' &&
                  run.status.status === 'verified'
                    ? { status: 'success', run: record.op.run }
                    : { status: 'unavailable' };
                if (run.status.status !== 'verified')
                  setError(run.status.reasons.join(' / ') || run.failure?.detail || '参考表示');
              } catch (e) {
                replies[i] = {
                  status: signal.aborted
                    ? 'cancelled'
                    : (e as Error).message === 'candidate-geometry'
                      ? 'infeasible'
                      : 'retryable',
                };
                if (!signal.aborted) setError((e as Error).message);
              }
              completed++;
            }
          }
          await Promise.all([consume(), consume()]);
          return replies;
        });
        file = await createOptimizationArtifact('CAD 寸法最適化', null, output, base);
        setResult(output);
        const best = bestOptimizationPoint(output);
        setSelected(best ? output.points.indexOf(best) : -1);
        setProgress(signal.aborted ? '取消' : best ? '評価完了' : '採用可能な候補がありません。');
      } else {
        const done = await evaluate(
          spawn,
          {
            ...request,
            topology: {
              fraction,
              threshold,
              iterations,
              automatic,
              tolerance,
              filterRadius,
              minimumWall,
              simplify,
              fit,
              deviation,
              volumeTolerance,
            },
          },
          signal,
          setProgress,
        );
        const record = recordRunOp(analysis, done.run);
        if (
          !done.topology ||
          !('op' in record) ||
          record.op.type !== 'recordRun' ||
          record.op.run.status !== 'verified'
        )
          throw Error(done.run.status.reasons.join(' / ') || '解析結果が未検証です。');
        const field = done.topology;
        file = await commitVersion(
          createArtifact('cad-study', 'CAD 材料配置', {
            schemaVersion: 1,
            analysis: pin,
            cad: source,
            run: record.op.run,
            method: 'SIMP',
            ...JSON.parse(JSON.stringify(field)),
          }),
          null,
          null,
        );
        setTopology(field);
        setProgress(
          field.shell
            ? field.shell.triangles.length +
                ' 面を再構成しました。採用後に新しい立体を再解析してください。'
            : '参考表示 · ' + field.diagnostic,
        );
      }
      setArchive(new Blob([JSON.stringify(file)], { type: 'application/json' }));
    } catch (e) {
      setError((e as Error).message);
      setProgress('');
    } finally {
      setBusy(false);
    }
  }
  function preview(operation: CadOperation, label: string) {
    try {
      const resultHash = cadContentHash(applyCadOperation(cad, operation));
      proposals.set(source.artifactId, {
        cadId: source.artifactId,
        versionId: source.versionId,
        baseHash: source.contentHash,
        resultHash,
        analysisId: pin.artifactId,
        analysisVersion: pin.versionId,
        analysisHash: pin.contentHash,
        label,
        recheck: topology?.recheck,
        operation,
      });
      openCad(source.artifactId);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const number = (
    label: string,
    value: number,
    change: (n: number) => void,
    min: number,
    max: number,
    step: number | string = 1,
  ) => (
    <label className="simulation-field">
      <span>{label}</span>
      <input
        type="number"
        min={min}
        max={max}
        step={step}
        value={Number.isFinite(value) ? value : ''}
        onChange={(e) => change(e.target.valueAsNumber)}
      />
    </label>
  );
  return (
    <details className="simulation-optimization">
      <summary>CAD 最適化</summary>
      <label className="simulation-field simulation-field-wide">
        Study の条件を読み込む
        <input
          type="file"
          accept=".json"
          disabled={busy || !base.analysisVersion}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void loadSettings(file);
          }}
        />
      </label>
      <fieldset disabled={busy} className="simulation-group" onChange={clear}>
        <legend>探索条件</legend>
        <label className="simulation-field">
          方式
          <select value={mode} onChange={(e) => setMode(e.target.value)}>
            <option value="pattern">寸法探索</option>
            <option value="topology">材料配置（SIMP）</option>
          </select>
        </label>
        {mode === 'pattern' ? (
          <>
            {ranges.map((v, i) => {
              const patch = (values: Partial<typeof v>) =>
                setRanges(ranges.map((r, j) => (i === j ? { ...r, ...values } : r)));
              return (
                <div key={v.parameterId}>
                  <label>
                    <input
                      type="checkbox"
                      checked={v.enabled}
                      onChange={(e) => patch({ enabled: e.target.checked })}
                    />
                    {parameters[i].name} · {parameters[i].value} mm
                  </label>
                  {v.enabled && (
                    <>
                      {number(
                        v.parameterId + ' 下限 (mm)',
                        v.min,
                        (min) => patch({ min }),
                        0,
                        v.max,
                        'any',
                      )}
                      {number(
                        v.parameterId + ' 上限 (mm)',
                        v.max,
                        (max) => patch({ max }),
                        v.min,
                        1e7,
                        'any',
                      )}
                    </>
                  )}
                </div>
              );
            })}
            <label className="simulation-field">
              最小化
              <select
                value={objective}
                onChange={(e) => setObjective(e.target.value as typeof objective)}
              >
                {metrics.map((m) => (
                  <option key={m} value={m}>
                    {metricLabels[m]}
                  </option>
                ))}
              </select>
            </label>
            {metrics.includes('max-von-mises') && (
              <label className="simulation-field">
                応力上限 (MPa)
                <input
                  type="number"
                  min={0}
                  value={limit}
                  placeholder="任意"
                  onChange={(e) => setLimit(e.target.value)}
                />
              </label>
            )}
            {number('初期点数', samples, setSamples, 1, 64)}
            {number('探索回数', rounds, setRounds, 0, 32)}
            {number('乱数シード', seed, setSeed, 0, 4294967295)}
          </>
        ) : (
          <>
            {number('体積率', fraction, setFraction, 0.01, 0.99, 0.01)}
            <label>
              <input
                type="checkbox"
                checked={automatic}
                onChange={(e) => setAutomatic(e.target.checked)}
              />
              体積率から自動調整
            </label>
            {number('体積率の許容差', tolerance, setTolerance, 0, 1, 0.001)}
            {number('フィルター半径 (mm)', filterRadius, setFilterRadius, 0, 10000, 0.1)}
            {number('検査肉厚 (mm)', minimumWall, setMinimumWall, 0, 10000, 0.1)}
            <label>
              <input
                type="checkbox"
                checked={simplify}
                onChange={(e) => setSimplify(e.target.checked)}
              />
              上限超過時に平面を簡略化
            </label>
            <label>
              <input type="checkbox" checked={fit} onChange={(e) => setFit(e.target.checked)} />
              平面・円筒・スプライン復元を試す
            </label>
            {(fit || simplify) &&
              number('形状許容差 (mm)', deviation, setDeviation, 0, 10000, 0.01)}
            {(fit || simplify) &&
              number('体積許容差 (mm³)', volumeTolerance, setVolumeTolerance, 0, 1e9, 0.01)}
            {number('密度しきい値', threshold, setThreshold, 0.01, 0.99, 0.01)}
            {number('反復上限', iterations, setIterations, 1, 500)}
            <small>荷重・拘束の要素を残し、閉じた外皮を別の立体として追加します。</small>
          </>
        )}
        <button type="button" disabled={!!reason} onClick={() => void start()}>
          最適化を実行
        </button>
        {reason && <p>{reason}</p>}
      </fieldset>
      {busy && (
        <button type="button" onClick={() => active.current?.abort()}>
          取消
        </button>
      )}
      <p aria-live="polite">{progress}</p>
      {error && <p className="simulation-error">{error}</p>}
      {result && <strong>{metricLabels[result.minimize]}</strong>}
      {result &&
        result.points.map((p, i) => {
          let op: CadOperation | undefined;
          if (p.status === 'success')
            try {
              op = optimizationProposal(result, i, base).op;
            } catch {
              /* constraint exceeded */
            }
          const label = p.values
            .map((x, j) => variables[j].parameterId + ' = ' + Number(x.toPrecision(6)) + ' mm')
            .join(', ');
          return (
            <div className="simulation-item" key={i}>
              {label} ·{' '}
              {p.status === 'success'
                ? p.run.levels.at(-1)!.metrics[result.minimize]?.toPrecision(5)
                : outcomes[p.status]}
              {op ? (
                <button type="button" onClick={() => preview(op!, label)}>
                  {i === selected ? '最良候補をCADで確認' : 'CADで確認'}
                </button>
              ) : p.status === 'success' ? (
                ' 制約外'
              ) : null}
            </div>
          );
        })}
      {topology && (
        <p>
          コンプライアンス (N·mm) {topology.history[0].toPrecision(4)} →{' '}
          {topology.history.at(-1)?.toPrecision(4)}
        </p>
      )}
      {topology?.shell && (
        <>
          <MaterialHistory field={topology} />
          <RoundPanel
            onPreview={(step, radius) => {
              proposals.set(source.artifactId, {
                step,
                cadId: source.artifactId,
                versionId: source.versionId,
                baseHash: source.contentHash,
                analysisId: pin.artifactId,
                analysisVersion: pin.versionId,
                analysisHash: pin.contentHash,
                label: '材料配置 · 最小隅R ' + radius + ' mm',
              });
              openCad(source.artifactId);
            }}
            shell={topology.shell}
            protectedFaces={topology.protectedFaces}
            designVolume={topology.designVolume}
          />
          <p>
            立体 {topology.bodies} · 内殻 {topology.cavities} · しきい値{' '}
            {topology.threshold.toPrecision(6)}
          </p>
          <p>
            目標体積率 {(topology.options.fraction * 100).toFixed(1)}% · 連続密度{' '}
            {(topology.continuousFraction * 100).toFixed(2)}% · 外皮{' '}
            {(100 * topology.fraction).toFixed(2)}%（{facetVolume(topology.shell).toFixed(1)} mm³）
          </p>
          <p>
            再構成後 OCCT {((topology.cadFraction ?? 0) * 100).toFixed(2)}%（
            {topology.cadVolume?.toFixed(2)} mm³）· 差 {((topology.cadDelta ?? 0) * 100).toFixed(2)}{' '}
            ポイント
          </p>
          {topology.diagnostic && (
            <p role="alert">
              {topology.diagnostic} · 探索した最小差 {(topology.error * 100).toFixed(3)} ポイント
            </p>
          )}
          {topology.fit && (
            <p>
              {topology.fit.kind} · 偏差上限 {topology.fit.deviation} mm · 体積差{' '}
              {topology.fit.delta} mm³
              {topology.fit.seams && (
                <>
                  {' '}
                  · 継ぎ目の法線角上限 {topology.fit.seams.angleBoundDeg.toFixed(3)}° · 稜線{' '}
                  {topology.fit.seams.ridge} 本 · 接線一致 {topology.fit.seams.tangent} /{' '}
                  {topology.fit.seams.smooth} · 許容 {topology.fit.seams.toleranceDeg.toFixed(3)}° ·
                  最大角の辺 {topology.fit.seams.worstEdge.join('–')} (t=
                  {topology.fit.seams.worstT.toFixed(3)}) · 再フィット {topology.fit.seams.refit}
                </>
              )}
            </p>
          )}
          {topology.fitError && <p>曲面復元を見送り、三角形を保持しました。{topology.fitError}</p>}
          {topology.reduction && (
            <p>
              {topology.reduction.before} → {topology.reduction.after} 面 · 殻{' '}
              {topology.reduction.topology.shells} · 貫通穴 {topology.reduction.topology.handles} ·
              保護面 {topology.reduction.protectedFaces} 面 · 双方向偏差上限{' '}
              {topology.reduction.maxDeviation} mm · 体積差 {topology.reduction.delta} mm³（
              {(100 * topology.reduction.relativeVolumeError).toPrecision(4)}%）
            </p>
          )}
          {topology.thickness && (
            <p>
              簡略化前 {topology.wallBefore?.minimumHit?.distance ?? '—'} mm · 曲面化前{' '}
              {topology.thickness.minimumHit?.distance ?? '—'} mm · 赤（薄肉）
              {topology.thickness.thin.length} 面 · 黄（不明）
              {topology.thickness.unknown.length} 面。最小肉厚の保証はありません。
            </p>
          )}
          {topology.cadWall?.map((w, i) => (
            <details key={i}>
              <summary>OCCT立体 {i + 1} の肉厚検査</summary>
              <ShellPreview
                shell={w.tessellation}
                thickness={{
                  thin: w.thin,
                  unknown: w.unverified,
                }}
              />
              <p>
                赤は薄肉、黄は下限未確定。下限は表示三角形の法線方向のみ。面ごとの結果はJSONに記録します。
              </p>
              <button
                type="button"
                onClick={() =>
                  downloadBlob(
                    'wall-' + i + '.json',
                    new Blob([JSON.stringify({ minimumMm: topology.options.minimumWall, ...w })], {
                      type: 'application/json',
                    }),
                  )
                }
              >
                肉厚検査JSON
              </button>
              <p>
                OCCT立体 {i + 1} · 最小実測 {w.minimumHit?.distance ?? '不明'} mm · 位置{' '}
                {w.minimumHit?.point.join(', ')} · 方向 {w.minimumHit?.direction.join(', ')} ·
                測定幅 {w.spread} mm · 薄肉 {w.thin.length} 面 · 下限未確定{' '}
                {w.unverifiedAreaMm2.toPrecision(5)} mm² · 測定不能 {w.unknown.length}{' '}
                面（測定幅は誤差上限ではありません）
              </p>
            </details>
          ))}
          {topology.recheck && (
            <details>
              <summary>再解析の面対応</summary>
              {[...topology.recheck.constraints, ...topology.recheck.loads].map(
                (item) =>
                  'targets' in item && (
                    <p key={item.id}>
                      {item.name} → {item.targets.length} 件（
                      {item.targets
                        .map((t) => [t.body ?? topology.bodyId, t.kind, ...t.ref.name].join('/'))
                        .join('、')}
                      ）
                    </p>
                  ),
              )}
            </details>
          )}
          {topology.recheck ? (
            <p>
              採用・保存後、解析の作成元「再解析 {topology.bodyId}
              」を選択してください。荷重と拘束の対応を確認してください。形状準備・局所細分化・接続条件は再指定、付加質量と材料上書きは自動転送対象外です。
            </p>
          ) : (
            <p>荷重・拘束を再指定してください（{topology.transferError}）。</p>
          )}
        </>
      )}
      {topology?.shell && (
        <button
          type="button"
          onClick={() =>
            preview(
              insertFacetSolid(topology.shell!, topology.bodyId),
              '材料配置 · ' + topology.shell!.triangles.length + ' 面の立体を追加',
            )
          }
        >
          再構成をCADで確認
        </button>
      )}
      {archive && (
        <button type="button" onClick={() => downloadBlob('cad-study.json', archive)}>
          Study を保存
        </button>
      )}
    </details>
  );
}
