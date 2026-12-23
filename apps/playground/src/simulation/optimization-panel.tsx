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
function evaluate(
  spawn: () => Worker,
  request: StudyRunRequest,
  signal: AbortSignal,
  progress: (step: string) => void,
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
          { ...request, topology: { fraction, threshold, iterations } },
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
          <ShellPreview shell={topology.shell} />
          <p>
            目標体積率 {(topology.options.fraction * 100).toFixed(1)}% · 再構成後{' '}
            {(
              (100 * facetVolume(topology.shell) * topology.options.fraction) /
              topology.volume
            ).toFixed(1)}
            %（{facetVolume(topology.shell).toFixed(1)} mm³）
          </p>
        </>
      )}
      {topology?.shell && (
        <button
          type="button"
          onClick={() =>
            preview(
              insertFacetSolid(
                topology.shell!,
                'topo-' + topology.meshHash.slice(7, 19) + '-' + Math.round(threshold * 10000),
              ),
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
