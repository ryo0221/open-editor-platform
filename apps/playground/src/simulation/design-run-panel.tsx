import { useEffect, useRef, useState } from 'react';
import type { CadDocument, CadTopologyTable } from '@editor-platform/cad-core';
import {
  WorkerKernelPort,
  type CadCatalogBuild,
  type CadMesh,
} from '@editor-platform/cad-kernel-occt';
import KernelWorker from '@editor-platform/cad-kernel-occt/worker?worker';
import {
  convergenceJudgement,
  designConditionsIssue,
  evaluationHistory,
  evaluationsUsed,
  isDesignGenerationOutOfRange,
  isDesignRequirementConfirmed,
  ruleDesignProposer,
  type DesignProposer,
  type DesignRecord,
  type DesignRunRequest,
  type MeasureName,
  type OptimizationBase,
  displayMeasure,
} from '@editor-platform/simulation-core';
import type { StudyRunRequest } from '@editor-platform/simulation';
import {
  evaluationStatusLabels,
  measureLabels,
  generationSourceLabel,
  judgementWords,
  resultReasonText,
  stopLabels,
  verdictMarks,
} from '@editor-platform/simulation/design-words';
import {
  addInspectedGeneration,
  nextGenerationId,
  reinspectDesignVolumes,
  resolvedDesignInputs,
  sameDesignRecord,
  type DesignVolumes,
  runDesignGenerations,
  runDesignLoop,
  type DesignRunEnd,
  type DesignRunPorts,
  type DesignRunProgress,
  type DesignShapePort,
} from './design-runner';
import { importedAnalysisFaces } from './import-faces';
import { evaluate } from './optimization-panel';

/** The Host's kernel for a candidate's shape: a fresh Worker each time, so nothing is reused. */
export function designShapePort(
  build: CadCatalogBuild,
  assets: Map<string, Uint8Array>,
  bodyId: string,
): DesignShapePort {
  let serial = 0;
  return {
    kernelBuild: build.buildHash,
    async shape(cad: CadDocument, hash: string) {
      let meshes: CadMesh[] = [];
      const port = new WorkerKernelPort({
        spawn: () => new KernelWorker() as never,
        build,
        assets: (h) => assets.get(h),
        onMeshes: (h, m) => {
          if (h === hash) meshes = m;
        },
      });
      try {
        const evaluation = await port.evaluate({
          requestId: `design-shape-${hash}-${++serial}`,
          generation: 1,
          baseHash: '',
          candidateHash: hash,
          document: cad,
        });
        const mesh = meshes.find((m) => m.bodyId === bodyId && !m.beforeFailure && !m.lod);
        const topology: CadTopologyTable | undefined = mesh
          ? importedAnalysisFaces(cad, bodyId, mesh.topology)
          : undefined;
        return { evaluation, topology };
      } finally {
        port.dispose();
      }
    },
  };
}

/**
 * Solves one candidate through the analysis' own Worker and request, as it is when the candidate
 * starts. The run and a re-evaluation from the history use the same one.
 */
export const designSolvePort =
  (spawn: () => Worker, request: () => StudyRunRequest | undefined): DesignRunPorts['solve'] =>
  async (candidate, stop, say) => {
    const study = request();
    if (!study) throw Error('unavailable');
    const { run } = await evaluate(
      spawn,
      {
        ...study,
        doc: candidate.analysis,
        cad: candidate.cad,
        cadContentHash: candidate.contentHash,
        // The record's study, whichever study the panel shows.
        studyId: candidate.studyId,
        candidate: true,
      },
      stop,
      () => {},
      say,
    );
    return run;
  };

export const designStageLabels: Record<DesignRunProgress['stage'], string> = {
  geometry: '形状',
  mesh: 'メッシュ',
  solve: '求解',
  checks: '検査',
  judge: '判定',
};
const endLabels: Record<DesignRunEnd['status'], string> = {
  finished: '実行が終わりました。',
  cancelled: '中止しました。続きは「実行・再開」でやり直せます。',
  'evaluation-limit': '評価回数の上限に達しました。設計要求で上限を変えると再開できます。',
  refused: '実行できません',
  'not-saved': '記録を保存できなかったので止めました。',
};
const refusals: Record<string, string> = {
  unconfirmed: '設計要求が確認されていません。',
  conditions: '解析の条件が設計要求と合っていません。',
  base: '解析が、設計記録の基準にした版と違います。基準の版に戻すか、設計要求を確認し直してください。',
  unavailable: '記録を書き込めません。',
  'design-run-unconfirmed': '実行中に設計要求が変わりました。確認し直してください。',
};
/** A measure as every design panel shows it, with its unit. */
const shown = (metric: MeasureName, value: number | null | undefined) => {
  const { text, unit } = displayMeasure(metric, value);
  return unit && text !== '—' ? `${text} ${unit}` : text;
};
export interface DesignProposerOption {
  id: string;
  label: string;
  origin: 'ai-proposal' | 'rule-proposal';
  /** The name the record keeps for it. */
  name: string;
  propose?: DesignProposer;
  /** Why it cannot be used here. It is shown; no other proposer takes its place. */
  unavailable?: string;
}
/**
 * The Playground's proposers. The AI one needs a Host service that keeps the model's key on a
 * server (execution-design.md §6.2, U1); this Host has none, so it is offered as unavailable.
 */
export const defaultProposers: DesignProposerOption[] = [
  {
    id: 'rule',
    label: '規則（AIを使わない）',
    origin: 'rule-proposal',
    name: 'rule',
    propose: ruleDesignProposer(),
  },
  {
    id: 'ai',
    label: 'AI',
    origin: 'ai-proposal',
    name: 'ai',
    unavailable: 'AI の提案は、この Host に AI を呼ぶサービスが設定されていないので使えません。',
  },
];
/** How a run ended, in words. */
export const designRunEndText = (end: DesignRunEnd) =>
  end.status === 'refused'
    ? `${endLabels.refused}: ${refusals[end.reason ?? ''] ?? end.reason}`
    : endLabels[end.status];
const number = (v: number | null | undefined, digits = 3) =>
  v === null || v === undefined ? '—' : String(Number(v.toPrecision(digits)));

/**
 * #306: the run of the design record in the Playground. It adds the first generation (and one
 * with dimensions typed by hand), evaluates what has no current evaluation, can be stopped, and
 * lists every generation with its last attempt. What it shows is read from the saved record.
 */
export function DesignRunPanel({
  base,
  stored,
  load,
  save,
  kernel,
  assets,
  request,
  spawn,
  unavailable,
  volumes,
  onVolumes,
  proposers = defaultProposers,
  lock,
  solved,
}: {
  base: OptimizationBase;
  stored: DesignRecord | undefined;
  /** The saved record as it is now (not the one of this render). */
  load(): DesignRecord | undefined;
  save(record: DesignRecord, from: DesignRecord | undefined): Promise<boolean>;
  kernel?: CadCatalogBuild;
  assets: Map<string, Uint8Array>;
  /** The analysis' own run request; a candidate is solved through the same Worker. */
  request?: StudyRunRequest;
  spawn(): Worker;
  unavailable?: string;
  /** The volumes the Host's kernel measured: kept by the Host, outside the record. */
  volumes: DesignVolumes;
  /** Told when a volume was measured, so what is judged with it is drawn again. */
  onVolumes?(): void;
  /** The proposers the user may choose from (#307). One that cannot be used says why. */
  proposers?: DesignProposerOption[];
  /** Held while a run or a re-evaluation writes the record: one at a time on the page. */
  lock?: { current: boolean };
  /** #308: receives each solved run, for the Host to keep its fields. */
  solved?: DesignRunPorts['solved'];
}) {
  const [proposerId, setProposerId] = useState(proposers[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<DesignRunProgress>();
  const [message, setMessage] = useState('');
  const [values, setValues] = useState<string[]>([]);
  const abort = useRef<AbortController | undefined>(undefined);
  const now = useRef({ base, request });
  now.current = { base, request };
  // Leaving the analysis stops the run; its attempt ends as cancelled if that can be saved.
  useEffect(() => () => abort.current?.abort(), []);

  const confirmed = !!stored && isDesignRequirementConfirmed(stored);
  const issue = stored ? designConditionsIssue(stored, base) : undefined;
  const why = !stored
    ? '設計要求がまだ保存されていません。「設計要求」で確認して保存してください。'
    : !confirmed
      ? '設計要求が確認されていません。「設計要求」で確認して保存してください。'
      : issue
        ? `解析の条件が設計要求と合っていません（${issue}）。`
        : !request || !kernel
          ? (unavailable ?? '解析する形状の準備ができていません。')
          : '';
  // After a reload the Host holds no volume: the saved generations are measured again by its
  // kernel, in the background, before any of them can be recommended or adopted.
  const shapes = stored?.generations
    .filter((g) => g.geometry.status === 'ok')
    .map((g) => g.cadContentHash)
    .join('\n');
  const told = useRef(onVolumes);
  told.current = onVolumes;
  useEffect(() => {
    const record = load();
    if (!record || !kernel || !shapes) return;
    const stop = new AbortController();
    void reinspectDesignVolumes(
      record,
      now.current.base,
      designShapePort(kernel, assets, now.current.base.analysis.source.bodyId),
      volumes,
      stop.signal,
    ).then((measured) => {
      if (measured && !stop.signal.aborted) told.current?.();
    });
    return () => stop.abort();
    // `load` and `assets` are the Host's own and read when the work starts.
  }, [shapes, kernel, volumes]);
  const read = () => {
    const record = load();
    return record
      ? { record, resolved: resolvedDesignInputs(record, now.current.base, volumes) }
      : undefined;
  };
  const working = async (work: (signal: AbortSignal) => Promise<string>) => {
    if (busy || lock?.current) return;
    if (lock) lock.current = true;
    const controller = new AbortController();
    abort.current = controller;
    setBusy(true);
    setMessage('');
    try {
      setMessage(await work(controller.signal));
    } catch (e) {
      setMessage(`失敗しました: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      abort.current = undefined;
      if (lock) lock.current = false;
      setProgress(undefined);
      setBusy(false);
    }
  };
  const addGeneration = async (
    origin: 'initial' | 'manual',
    generationValues: number[],
  ): Promise<string | undefined> => {
    const at = read();
    if (!at || !kernel) return '記録を書き込めません。';
    const id = nextGenerationId(at.record);
    setProgress({ generationId: id, stage: 'geometry' });
    const next = await addInspectedGeneration(
      at.record,
      at.resolved,
      designShapePort(kernel, assets, now.current.base.analysis.source.bodyId),
      {
        id,
        parent: origin === 'initial' ? null : (at.record.generations.at(-1)?.id ?? null),
        origin,
        values: generationValues,
      },
      volumes,
    );
    onVolumes?.();
    // The inspection took time: the save refuses a record that moved meanwhile (a requirement
    // edited or confirmed), and the comparison only words why.
    if (await save(next, at.record)) return undefined;
    return sameDesignRecord(load(), at.record)
      ? '記録を保存できませんでした。'
      : '形状を調べている間に記録が変わりました。もう一度やり直してください。';
  };
  const ports = (): DesignRunPorts => ({
    read,
    save,
    solve: designSolvePort(spawn, () => now.current.request),
    id: () => `E-${crypto.randomUUID()}`,
    now: () => new Date().toISOString(),
    progress: setProgress,
    solved,
  });
  const first = async () => {
    const at = read();
    return at && !at.record.generations.length
      ? addGeneration(
          'initial',
          at.record.variables.map((v) => v.initial),
        )
      : undefined;
  };
  // #307: evaluate, ask the chosen proposer, check, add, evaluate, until a reason to stop.
  const loop = () =>
    working(async (signal) => {
      const chosen = proposers.find((p) => p.id === proposerId);
      if (!chosen?.propose || !kernel) return chosen?.unavailable ?? '提案器を使えません。';
      const failed = await first();
      if (failed) return failed;
      const end = await runDesignLoop(
        {
          ...ports(),
          shapes: designShapePort(kernel, assets, now.current.base.analysis.source.bodyId),
          volumes,
        },
        { origin: chosen.origin, name: chosen.name, propose: chosen.propose },
        `L-${crypto.randomUUID()}`,
        signal,
      );
      onVolumes?.();
      return end.stop ? `停止しました: ${stopLabels[end.stop]}` : designRunEndText(end);
    });
  const run = (design: DesignRunRequest) =>
    working(async (signal) => {
      const failed = await first();
      if (failed) return failed;
      const end = await runDesignGenerations(ports(), design, signal);
      return designRunEndText(end);
    });

  const resolved = stored ? resolvedDesignInputs(stored, base, volumes) : undefined;
  // #395: the version of the judgement these results were made by.
  const judged = base.analysis.studies.find((s) => s.id === stored?.base.studyId);
  const judgement = judged ? convergenceJudgement(judged) : 1;
  const proposer = proposers.find((p) => p.id === proposerId);
  const typed = stored?.variables.map((v, i) => values[i] ?? '') ?? [];
  const manual = typed.map(Number);
  const manualIssue = !stored
    ? ''
    : typed.some((t) => t.trim() === '')
      ? '寸法をすべて入れてください。'
      : manual.some((n, i) => !(n >= stored.variables[i]!.min && n <= stored.variables[i]!.max))
        ? '寸法が設計変数の範囲の外です。'
        : stored.generations.length >= stored.requirement.limits.generations
          ? '世代数の上限に達しています。'
          : '';
  return (
    <div className="design-run">
      <p className="simulation-note" role="status" aria-label="設計実行の状態">
        {why ||
          `評価 ${evaluationsUsed(stored!)} / ${stored!.requirement.limits.evaluations} 回、世代 ${
            stored!.generations.length
          } / ${stored!.requirement.limits.generations}`}
      </p>
      <div className="simulation-actions">
        <button
          type="button"
          disabled={busy || !!why}
          onClick={() => void run({ requestId: `R-${crypto.randomUUID()}`, mode: 'resume' })}
        >
          {stored?.generations.length ? '実行・再開' : '初期案を作って評価'}
        </button>
        <button type="button" disabled={!busy} onClick={() => abort.current?.abort()}>
          中止
        </button>
      </div>
      <fieldset className="simulation-group" disabled={busy || !!why}>
        <legend>提案して続ける</legend>
        <label className="simulation-field">
          <span>提案器</span>
          <select
            aria-label="提案器"
            value={proposerId}
            onChange={(e) => setProposerId(e.target.value)}
          >
            {proposers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        {proposer?.unavailable && <p className="simulation-note">{proposer.unavailable}</p>}
        <button type="button" disabled={!proposer?.propose} onClick={() => void loop()}>
          評価して提案を続ける
        </button>
      </fieldset>
      {stored?.stop && !busy && (
        <p className="simulation-note" role="status" aria-label="停止の理由">
          停止の理由: {stopLabels[stored.stop.reason]}
        </p>
      )}
      {!!stored?.rejectedProposals.length && (
        <p className="simulation-note" role="status" aria-label="受け付けなかった提案">
          受け付けなかった提案 {stored.rejectedProposals.length} 件（
          {stored.rejectedProposals.map((p) => `${p.proposer}: ${p.reasons.join('・')}`).join('、')}
          ）
        </p>
      )}
      {busy && (
        <p className="simulation-note" role="status" aria-label="設計実行の進捗">
          {progress
            ? `${progress.generationId}: ${designStageLabels[progress.stage]}${
                progress.level ? `（段 ${progress.level}）` : ''
              }`
            : '準備中'}
        </p>
      )}
      {message && (
        <p className="simulation-note" role="status" aria-label="設計実行の結果">
          {message}
        </p>
      )}
      {!!stored?.generations.length && (
        <p className="simulation-note" role="note" aria-label="判定の適用範囲">
          {judgementWords[judgement]}
        </p>
      )}
      {!!stored?.generations.length && resolved && (
        <div className="design-run-scroll">
          <table className="design-run-table" aria-label="世代と評価">
            <thead>
              <tr>
                <th>世代</th>
                <th>寸法 (mm)</th>
                <th>状態</th>
                <th>判定</th>
                <th>{measureLabels.mass} (g)</th>
                <th>{measureLabels['max-displacement']} (mm)</th>
                <th>{measureLabels['yield-safety-factor']}</th>
                <th>出所</th>
              </tr>
            </thead>
            <tbody>
              {stored.generations.map((g) => {
                const history = evaluationHistory(stored, resolved, g.id);
                const row = history.lastAttempt ?? history.current;
                const stale = !row && g.evaluations.length > 0;
                return (
                  <tr key={g.id}>
                    <th scope="row">{g.id}</th>
                    <td>{g.values.map((v) => number(v, 4)).join(' / ')}</td>
                    <td>
                      {isDesignGenerationOutOfRange(stored, g)
                        ? '範囲外'
                        : row
                          ? evaluationStatusLabels[row.status]
                          : stale
                            ? '失効（再評価が必要）'
                            : g.geometry.status === 'ok'
                              ? '未評価'
                              : '形状不成立'}
                      {/* An evaluated result's notes are its limit, listed under the table (#395). */}
                      {row?.status !== 'evaluated' &&
                        (row?.reasons.length ? row.reasons : g.geometry.reasons).length > 0 && (
                          <small>
                            {' '}
                            {(row?.reasons.length ? row.reasons : g.geometry.reasons)
                              .map(resultReasonText)
                              .join('、')}
                          </small>
                        )}
                    </td>
                    <td>{row?.verdict ? verdictMarks[row.verdict].label : '—'}</td>
                    <td>{displayMeasure('mass', row?.measures.mass.value).text}</td>
                    <td>
                      {
                        displayMeasure('max-displacement', row?.measures['max-displacement'].value)
                          .text
                      }
                    </td>
                    <td>
                      {
                        displayMeasure(
                          'yield-safety-factor',
                          row?.measures['yield-safety-factor'].value,
                        ).text
                      }
                    </td>
                    <td>{generationSourceLabel(g)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {(() => {
            const limits = stored.generations.flatMap((g) => {
              const history = evaluationHistory(stored, resolved, g.id);
              const row = history.lastAttempt ?? history.current;
              return row?.status === 'evaluated' && row.reasons.length
                ? [{ id: g.id, reasons: row.reasons }]
                : [];
            });
            return limits.length ? (
              <ul className="simulation-reasons" aria-label="評価済みの結果の適用限界">
                {limits.map((l) => (
                  <li key={l.id}>
                    {l.id}: {l.reasons.map(resultReasonText).join('、')}
                  </li>
                ))}
              </ul>
            ) : null;
          })()}
        </div>
      )}
      {resolved &&
        stored?.generations
          .filter((g) => g.proposal)
          .map((g) => {
            const measured = evaluationHistory(stored, resolved, g.id).current?.measures;
            const predicted = Object.entries(g.proposal!.predicted) as [MeasureName, number][];
            return (
              <section key={g.id} className="design-run-proposal" aria-label={`${g.id} の提案`}>
                <strong>
                  {g.id}（{generationSourceLabel(g)}・{g.proposal!.proposer}、親 {g.parent}）
                </strong>
                <p>{g.proposal!.rationale || '理由の記載なし'}</p>
                <ul>
                  {g.changes.map((c) => (
                    <li key={c.parameterId}>
                      {stored.variables.find((v) => v.parameterId === c.parameterId)?.name ??
                        c.parameterId}
                      : {number(c.from, 4)} → {number(c.to, 4)} mm
                      {c.reason ? `（${c.reason}）` : ''}
                    </li>
                  ))}
                </ul>
                {predicted.map(([metric, value]) => (
                  <p key={metric}>
                    {measureLabels[metric]}: 予測 {shown(metric, value)}、実測{' '}
                    {shown(metric, measured?.[metric].value)}
                  </p>
                ))}
              </section>
            );
          })}
      {confirmed && !!stored?.generations.length && (
        <fieldset className="simulation-group" disabled={busy || !!why}>
          <legend>寸法を指定して世代を足す</legend>
          {stored.variables.map((v, i) => (
            <label className="simulation-field" key={v.parameterId}>
              <span>
                {v.name}（{number(v.min, 4)}〜{number(v.max, 4)}）
              </span>
              <input
                inputMode="decimal"
                aria-label={`${v.name} の寸法`}
                value={typed[i]}
                onChange={(e) => {
                  const next = typed.slice();
                  next[i] = e.target.value;
                  setValues(next);
                }}
              />
            </label>
          ))}
          <button
            type="button"
            disabled={!!manualIssue}
            onClick={() =>
              void working(
                async () => (await addGeneration('manual', manual)) ?? '世代を足しました。',
              )
            }
          >
            世代を足す
          </button>
          {manualIssue && typed.some((t) => t.trim() !== '') && (
            <p className="simulation-note">{manualIssue}</p>
          )}
        </fieldset>
      )}
    </div>
  );
}
