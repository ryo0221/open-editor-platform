/**
 * What can be done with the generation being looked at (docs/autonomous-design/
 * comparison-history-design.md, 過去案の再評価 and 採用・却下): evaluate it again, adopt it into
 * the CAD after an explicit confirmation, or reject it. This view decides nothing and changes
 * nothing itself: `decisionGates` says what is open, and the Host's ports run, apply and save.
 */
import { useState } from 'react';
import type { CadDocument } from '@editor-platform/cad-core';
import {
  confirmAdoption,
  decisionGates,
  displayMeasure,
  openAdoption,
  type AdoptionReview,
  type ConvergenceJudgement,
  type DecisionContext,
  type DecisionGate,
  type OpenedAdoption,
  type DesignRecord,
  type MeasureName,
  type ResolvedDesignInputs,
} from '@editor-platform/simulation-core';
import { decisionReasonText, measureTitle, verdictMark } from './design-chart';
import { decisionWords } from './design-words';

/** The Host's side of the decisions. A port left out closes its entry. */
export interface DesignDecisionPorts {
  /** The CAD draft an adoption would change, as it is now. */
  cad?: CadDocument;
  readOnly?: boolean;
  /** The re-evaluation that is running, if any. */
  running?: { generationId: string; note?: string };
  /** A generation applied to the draft and not saved yet. */
  pending?: string;
  /** How the last re-evaluation ended, when the Host has something to say about it. */
  notice?: { ok: boolean; text: string };
  /** Re-evaluations here are answered by a stand-in, not solved: said on screen. */
  standIn?: boolean;
  reevaluate?(generationId: string): void;
  cancel?(): void;
  /**
   * Applies the confirmed adoption through the ordinary CAD review. The Host checks what was
   * opened against its own record, session and draft right before it applies, with the same
   * `confirmAdoption`: this view's check is not the one it relies on.
   */
  adopt?(opened: OpenedAdoption): Promise<DecisionGate>;
  /**
   * The adoption is handed to the CAD's own review, where 「CADに採用」 applies it: the entry
   * here says that it leads there.
   */
  adoptInCad?: boolean;
  /** Writes a rejection to the record. The CAD is not touched. */
  reject?(opened: { generationId: string; evaluationId: string }): Promise<DecisionGate>;
}

const shown: MeasureName[] = ['mass', 'max-displacement', 'yield-safety-factor'];

export function DesignDecisions({
  record,
  resolved,
  generationId,
  ports,
  judgement,
  onConfirming,
}: {
  record: DesignRecord;
  resolved: ResolvedDesignInputs;
  generationId: string;
  ports: DesignDecisionPorts;
  /** The version of the convergence judgement the record's analysis is judged by, when known. */
  judgement?: ConvergenceJudgement;
  /** A confirmation was opened: whatever moves the generation by itself (replay) stops. */
  onConfirming?(): void;
}) {
  const [opened, setOpened] = useState<{ opened: OpenedAdoption; review: AdoptionReview }>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ for: string; ok: boolean; text: string }>();
  const context: DecisionContext = {
    cad: ports.cad,
    readOnly: ports.readOnly,
    running: ports.running?.generationId,
    pending: ports.pending,
  };
  const gates = decisionGates(record, resolved, generationId, context);
  // A confirmation belongs to the generation it was opened on; the caller keys this view by
  // generation, so another generation starts without one.
  const open = opened?.opened.generationId === generationId ? opened : undefined;
  // The one check of an open confirmation, on every render and again at the press: the record,
  // the session and the draft may all change while it is open.
  const still = open ? confirmAdoption(record, resolved, open.opened, context) : undefined;
  const say = (ok: boolean, text: string) => setMessage({ for: generationId, ok, text });
  const run = async (work: () => Promise<DecisionGate>, done: string) => {
    setBusy(true);
    try {
      const result = await work();
      say(result.ok, result.ok ? done : decisionReasonText(result.reason));
    } catch {
      say(false, '操作を完了できませんでした。');
    } finally {
      setBusy(false);
      setOpened(undefined);
    }
  };
  const begin = () => {
    const made = openAdoption(record, resolved, generationId, context);
    if (!made.ok) return say(false, decisionReasonText(made.reason));
    onConfirming?.();
    setMessage(undefined);
    setOpened({ opened: made.opened, review: made.review });
  };
  const adopt = () => {
    if (!open || !ports.adopt) return;
    const gate = confirmAdoption(record, resolved, open.opened, context);
    if (!gate.ok) {
      say(false, decisionReasonText(gate.reason));
      return setOpened(undefined);
    }
    void run(
      () => ports.adopt!(open.opened),
      ports.adoptInCad
        ? 'CADを開きます。CADの「CADに採用」で適用し、保存すると採用として記録されます。'
        : 'CADに採用しました。保存すると、採用として記録されます。',
    );
  };
  const running = ports.running;
  const closed: [string, string][] = [];
  if (!gates.adopt.ok) closed.push(['adopt', gates.adopt.reason]);
  if (!gates.reevaluate.ok) closed.push(['reevaluate', gates.reevaluate.reason]);
  if (!gates.reject.ok) closed.push(['reject', gates.reject.reason]);
  const reasons = [...new Map(closed.map(([entry, reason]) => [reason, entry])).entries()];
  const entryNames: Record<string, string> = {
    adopt: '採用',
    reevaluate: '再評価',
    reject: '却下',
  };
  const decided = record.decisions.filter((d) => d.generationId === generationId);

  return (
    <section
      className="design-decisions"
      aria-label="この世代の操作"
      data-generation={generationId}
      data-applied={gates.applied}
    >
      <p className="design-decisions-title">
        <strong>{generationId}</strong>
        {gates.applied && <span data-state="applied">いまのCADに適用中</span>}
        {ports.pending === generationId && (
          <span data-state="pending">採用済み・未保存（保存するか、Undoで戻してください）</span>
        )}
      </p>
      <div className="design-decisions-entries" role="group" aria-label="操作">
        {running ? (
          <button type="button" onClick={() => ports.cancel?.()} disabled={!ports.cancel}>
            再評価を取消
          </button>
        ) : (
          <button
            type="button"
            data-entry="reevaluate"
            onClick={() => ports.reevaluate?.(generationId)}
            disabled={!gates.reevaluate.ok || !ports.reevaluate || busy}
          >
            再評価
          </button>
        )}
        <button
          type="button"
          data-entry="adopt"
          onClick={begin}
          disabled={!gates.adopt.ok || !ports.adopt || busy || !!open}
        >
          採用…
        </button>
        <button
          type="button"
          data-entry="reject"
          onClick={() => {
            const gate = gates.reject;
            if (gate.ok && ports.reject)
              void run(
                () => ports.reject!({ generationId, evaluationId: gate.evaluationId }),
                '却下として記録しました。CADは変えていません。',
              );
          }}
          disabled={!gates.reject.ok || !ports.reject || busy}
        >
          却下
        </button>
      </div>
      {judgement === 1 && gates.adopt.ok && (
        // Said where it would be adopted: the pass is the old judgement's, and adopting it is
        // still the record's to allow. Nothing here changes what can be adopted.
        <p className="design-decisions-judgement" role="note" data-judgement={judgement}>
          {decisionWords.oldJudgement}
        </p>
      )}
      {running && (
        <p className="simulation-note" role="status" data-running={running.generationId}>
          {running.generationId} を再評価しています{running.note ? `（${running.note}）` : ''}。
        </p>
      )}
      {!running && ports.notice && (
        <p
          className="simulation-note"
          role={ports.notice.ok ? 'status' : 'alert'}
          data-notice={ports.notice.ok}
        >
          {ports.notice.text}
        </p>
      )}
      {ports.standIn && (
        <p className="simulation-note" role="note" data-stand-in>
          この画面の再評価は合成の代用です。解析は実行せず、結果は「合成」として記録します。
        </p>
      )}
      {reasons.length > 0 && (
        <ul className="design-decisions-reasons">
          {reasons.map(([reason]) => (
            <li key={reason} data-reason={reason}>
              {closed
                .filter(([, r]) => r === reason)
                .map(([entry]) => entryNames[entry])
                .join('・')}
              : {decisionReasonText(reason)}
            </li>
          ))}
        </ul>
      )}
      {open && (
        <div className="design-decisions-review" role="group" aria-label="採用の確認">
          <p>
            <strong>{generationId} をCADに採用します。</strong>{' '}
            {open.review.provenance === 'solved' ? '実際に解いた評価' : '合成の評価'}
            <span data-field="evaluation">（評価 {open.review.evaluationId}）</span>、判定:{' '}
            {verdictMark(open.review.verdict).mark} {verdictMark(open.review.verdict).label}
          </p>
          <table className="design-compare-levels" aria-label="変わる寸法">
            <thead>
              <tr>
                <th scope="col">寸法</th>
                <th scope="col">いま</th>
                <th scope="col">採用後</th>
                <th scope="col">単位</th>
              </tr>
            </thead>
            <tbody>
              {open.review.dimensions.map((d) => (
                <tr key={d.parameterId} data-parameter={d.parameterId}>
                  <th scope="row">{d.name}</th>
                  <td data-value={d.from}>{d.from}</td>
                  <td data-value={d.to}>{d.to}</td>
                  <td>{d.unit}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <dl className="design-replay-proposal">
            {shown.map((metric) => (
              <div key={metric} style={{ display: 'contents' }}>
                <dt>{measureTitle(metric)}</dt>
                <dd data-metric={metric}>
                  {displayMeasure(metric, open.review.measures[metric].value).text}
                </dd>
              </div>
            ))}
          </dl>
          {still && !still.ok && (
            <p role="alert" data-reason={still.reason}>
              {decisionReasonText(still.reason)}
            </p>
          )}
          <div className="design-decisions-entries">
            <button type="button" onClick={adopt} disabled={busy || !still?.ok || !ports.adopt}>
              {ports.adoptInCad ? 'CADで確認して採用' : 'CADに採用'}
            </button>
            <button type="button" onClick={() => setOpened(undefined)} disabled={busy}>
              やめる
            </button>
          </div>
        </div>
      )}
      {message?.for === generationId && (
        <p
          className="simulation-note"
          role={message.ok ? 'status' : 'alert'}
          data-result={message.ok}
        >
          {message.text}
        </p>
      )}
      {decided.length > 0 && (
        <ol className="design-decisions-history" aria-label="この世代の判断の履歴">
          {decided.map((d, i) => (
            <li key={i} data-action={d.action} data-evaluation={d.evaluationId}>
              {d.action === 'adopted' ? '採用' : '却下'}（評価 {d.evaluationId}、{d.at}
              {d.actor ? `、${d.actor}` : ''}
              {d.action === 'adopted' ? `、CADの版 ${d.cadAfter.versionId}` : ''}）
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
