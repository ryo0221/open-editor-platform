import { useEffect, useRef, useState } from 'react';
import { canonicalJson } from '@editor-platform/artifact-core';
import {
  applyWorkflowDefinitionIntents,
  workflowDefinitionDiff,
  workflowDefinitionGateChanges,
  type GateChange,
  type GateLoosening,
  type GatePhases,
  type OwdDefinition,
  type WorkflowDefinitionIntent,
} from '../model';
import { kindLabels, useWorkflow } from './context';

/** An edit proposed from outside (for example an AI draft), as definition intents. */
export interface WorkflowDefinitionProposal {
  label: string;
  intents: WorkflowDefinitionIntent[];
  /**
   * The definition the proposal was made from. Without it, the definition when the panel first
   * shows the proposal. A proposal applies only while the definition is still this one, so an
   * edit made in between is never overwritten.
   */
  base?: OwdDefinition;
  /**
   * The checked result, when the proposal was prepared from declared operations
   * (`definition.intents`, docs/agent-operations-design.md §2.5). The panel shows the change to
   * this result without running the intents again, and applying must give exactly it.
   */
  result?: OwdDefinition;
  /**
   * The Host's check right before adoption (for a prepared proposal, `recheckPrepared`): given the
   * definition as it is now, it gives the result adoption must produce, or throws why the proposal
   * no longer holds. The panel applies only when that result is `result`.
   */
  recheck?: (current: OwdDefinition) => Promise<OwdDefinition>;
}
const words = { added: '追加', removed: '削除', changed: '変更', moved: '移動' };
const looseWords: Record<GateLoosening, string> = {
  removed: 'ゲートが無くなる',
  'phases-narrowed': '流す工程が減る',
  'timing-narrowed': '流す時が減る',
  'command-changed': 'コマンドが変わる',
  'fields-removed': '欄が無くなる',
  'limit-raised': '時間の上限が上がる',
};
const phasesText = (p?: GatePhases) =>
  p === undefined ? '—' : p === 'all' ? 'すべての工程' : p.join('、');
/**
 * A gate runs a command, so its change is shown in full before it can be applied (Codex on #176):
 * the command before and after, the phases, and every way the change checks less.
 */
function GateChanges({ changes }: { changes: GateChange[] }) {
  if (!changes.length) return null;
  const loose = changes.some((c) => c.loosened.length);
  return (
    <section aria-label="Gate changes">
      <h4>ゲートの変更</h4>
      {loose && (
        <p role="alert" className="ep-wd-error">
          確かめが弱くなります
        </p>
      )}
      <ul>
        {changes.map((c, i) => (
          <li key={i} aria-label={`ゲート ${c.name}`}>
            {words[c.change]} ゲート {c.name}
            {c.placement ? `（${c.placement}）` : ''}
            {c.inheritedBefore ? '（定義のゲート）' : ''}
            <dl>
              {c.runBefore !== undefined && (
                <>
                  <dt>前のコマンド</dt>
                  <dd>
                    <code>{c.runBefore}</code>
                  </dd>
                </>
              )}
              {c.runAfter !== undefined && (
                <>
                  <dt>後のコマンド</dt>
                  <dd>
                    <code>{c.runAfter}</code>
                  </dd>
                </>
              )}
              <dt>工程</dt>
              <dd>
                {phasesText(c.phasesBefore)} → {phasesText(c.phasesAfter)}
              </dd>
              {/* The whole record on each side, for additions and removals too (when, limitSeconds and any other field). */}
              {c.before !== undefined && (
                <>
                  <dt>前の記録</dt>
                  <dd>
                    <code>{JSON.stringify(c.before)}</code>
                  </dd>
                </>
              )}
              {c.after !== undefined && (
                <>
                  <dt>後の記録</dt>
                  <dd>
                    <code>{JSON.stringify(c.after)}</code>
                  </dd>
                </>
              )}
              {c.loosened.length > 0 && (
                <>
                  <dt>弱くなる</dt>
                  <dd>{c.loosened.map((l) => looseWords[l]).join('、')}</dd>
                </>
              )}
            </dl>
          </li>
        ))}
      </ul>
    </section>
  );
}
/**
 * Preview, apply or reject (design §7): nothing enters the definition until the person applies
 * it, and then as one command through the same intents as the views.
 */
export function ProposalPanel({
  proposal,
  resolve,
}: {
  proposal: WorkflowDefinitionProposal;
  resolve(decision: 'applied' | 'rejected'): void;
}) {
  const { definition, readOnly, edit } = useWorkflow();
  const [failed, setFailed] = useState<string>();
  // A pending check belongs to one proposal: rejecting, replacing or closing it voids the check.
  const live = useRef<WorkflowDefinitionProposal | undefined>(proposal);
  live.current = proposal;
  useEffect(() => () => void (live.current = undefined), []);
  const [checking, setChecking] = useState<WorkflowDefinitionProposal>();
  // The base is pinned per proposal: a new proposal object takes the definition it arrives on.
  const [pinned, setPinned] = useState(() => ({ proposal, base: proposal.base ?? definition }));
  if (pinned.proposal !== proposal) setPinned({ proposal, base: proposal.base ?? definition });
  const base = pinned.proposal === proposal ? pinned.base : (proposal.base ?? definition);
  const stale = canonicalJson(base) !== canonicalJson(definition);
  let preview: ReturnType<typeof workflowDefinitionDiff> | undefined, refused: string | undefined;
  let gates: GateChange[] = [];
  if (stale) refused = '提案のあとに定義が変わりました。新しい定義で提案を作り直してください';
  else
    try {
      const next = proposal.result ?? applyWorkflowDefinitionIntents(definition, proposal.intents);
      preview = workflowDefinitionDiff(definition, next);
      gates = workflowDefinitionGateChanges(definition, next);
    } catch (e) {
      refused = e instanceof Error ? e.message : String(e);
    }
  return (
    <section aria-label="Proposal" className="ep-wd-proposal">
      <h3>提案：{proposal.label}</h3>
      {refused ? (
        <p role="alert" className="ep-wd-error">
          この提案は今の定義に適用できません：{refused}
        </p>
      ) : (
        <ul>
          {preview!.map((c, i) => (
            <li key={i}>
              {words[c.change]}{' '}
              {c.target ? `${kindLabels[c.target.kind]} ${c.target.id}` : `定義の ${c.field}`}
            </li>
          ))}
        </ul>
      )}
      {!refused && <GateChanges changes={gates} />}
      <button
        type="button"
        disabled={readOnly || !!refused || checking === proposal}
        onClick={() => {
          if (stale || checking === proposal) return;
          // The command runs only on the pinned base, so an edit made meanwhile is never taken as
          // the proposal's source (workflowDefinitionCommand checks it when it applies).
          const adopt = () => {
            const reason = edit(proposal.intents, proposal.result, base);
            setFailed(reason);
            if (!reason) resolve('applied');
          };
          if (!proposal.recheck) return adopt();
          setFailed(undefined);
          setChecking(proposal);
          proposal
            .recheck(base)
            .then((again) => {
              if (live.current !== proposal) return;
              if (proposal.result && canonicalJson(again) !== canonicalJson(proposal.result))
                throw new Error('再検証の結果が、見せた結果と違います');
              adopt();
            })
            .catch((e: unknown) => {
              if (live.current === proposal) setFailed(e instanceof Error ? e.message : String(e));
            })
            .finally(() => setChecking((c) => (c === proposal ? undefined : c)));
        }}
      >
        提案を適用
      </button>
      <button
        type="button"
        onClick={() => {
          live.current = undefined;
          resolve('rejected');
        }}
      >
        提案を断る
      </button>
      {failed && (
        <p role="alert" className="ep-wd-error">
          {failed}
        </p>
      )}
    </section>
  );
}
