/**
 * Replay of one branch of a design record, from its root (docs/autonomous-design/
 * comparison-history-design.md, 再生): which generation is looked at, what it changed and why.
 * Replay is view state only. It sends no command to a CAD session and writes nothing to the
 * record; the 3D beside it is made from the base version, never from the draft being edited.
 */
import { ResultTimelineControls } from './result-timeline';
import {
  evaluationHistory,
  generationState,
  type DesignGeneration,
  type DesignRecord,
  type PlaybackEvent,
  type PlaybackState,
  type ResolvedDesignInputs,
} from '@editor-platform/simulation-core';
import { stateLabel, verdictMark } from './design-chart';
import { changeFaceWords, generationSourceLabel, resultReasonText } from './design-words';

/** The default pause between generations while playing. */
export const replayIntervalMs = 2000;

export function DesignReplay({
  record,
  resolved,
  path,
  state,
  dispatch,
  intervalMs = replayIntervalMs,
  changeFaces,
}: {
  record: DesignRecord;
  resolved: ResolvedDesignInputs;
  /** The shown branch, root first. */
  path: readonly DesignGeneration[];
  state: PlaybackState;
  dispatch(event: PlaybackEvent): void;
  intervalMs?: number;
  /**
   * #374: with it, a changed dimension can be chosen to see the faces it moves in the 3D beside
   * the replay. `focus` is the chosen one, `affecting` those that changed a face picked there.
   */
  changeFaces?: {
    focus: string | undefined;
    affecting: readonly string[];
    choose(parameterId: string | undefined): void;
  };
}) {
  const { playing, index } = state;
  const g = path[Math.min(index, path.length - 1)];
  if (!g) return null;
  const last = path.length - 1;
  // The shared controls name a frame by its index: here a frame is a generation of the branch.
  const seek = (i: number) => dispatch({ type: 'go', generationId: path[i].id });
  const send = (event: PlaybackEvent) =>
    event.type === 'go' ? seek(Number(event.generationId)) : dispatch(event);
  const names = new Map(record.variables.map((v) => [v.parameterId, v.name]));
  const view = generationState(evaluationHistory(record, resolved, g.id));
  const mark = verdictMark(view.current?.verdict ?? null);
  return (
    <section
      className="design-replay"
      aria-label="履歴の再生"
      data-index={index}
      data-playing={playing}
    >
      {/* The transport, the clock and the speed are the shared result timeline's. */}
      <ResultTimelineControls
        count={path.length}
        index={Math.min(index, last)}
        seek={seek}
        axis="世代"
        label="世代の位置"
        interval={intervalMs}
        transport={{ playing, send }}
      />
      <label className="design-replay-controls">
        世代
        <select
          aria-label="再生する世代"
          value={g.id}
          onChange={(e) => dispatch({ type: 'go', generationId: e.currentTarget.value })}
        >
          {path.map((x, i) => (
            <option key={x.id} value={x.id}>
              {i + 1}/{path.length} {x.id}
            </option>
          ))}
        </select>
      </label>
      <div className="design-replay-step" aria-live="polite" data-generation={g.id}>
        <p className="design-replay-title">
          <strong>{g.id}</strong>
          <span>{generationSourceLabel(g)}</span>
          <span data-verdict={view.current?.verdict ?? 'none'}>
            {mark.mark} {mark.label}
          </span>
          <span>{stateLabel(view)}</span>
        </p>
        {g.changes.length ? (
          <table className="design-compare-levels design-replay-changes" aria-label="変更した寸法">
            <thead>
              <tr>
                <th scope="col">寸法</th>
                <th scope="col">前</th>
                <th scope="col">後</th>
                <th scope="col">単位</th>
                <th scope="col">理由</th>
              </tr>
            </thead>
            <tbody>
              {g.changes.map((c) => (
                <tr
                  key={c.parameterId}
                  data-parameter={c.parameterId}
                  data-focus={changeFaces?.focus === c.parameterId || undefined}
                  data-affecting={changeFaces?.affecting.includes(c.parameterId) || undefined}
                >
                  <th scope="row">
                    {changeFaces ? (
                      <button
                        type="button"
                        className="design-replay-change"
                        aria-pressed={changeFaces.focus === c.parameterId}
                        aria-label={changeFaceWords.show(names.get(c.parameterId) ?? c.parameterId)}
                        onClick={() =>
                          changeFaces.choose(
                            changeFaces.focus === c.parameterId ? undefined : c.parameterId,
                          )
                        }
                      >
                        {names.get(c.parameterId) ?? c.parameterId}
                      </button>
                    ) : (
                      (names.get(c.parameterId) ?? c.parameterId)
                    )}
                  </th>
                  <td data-value={c.from}>{c.from}</td>
                  <td data-value={c.to}>{c.to}</td>
                  <td>{c.unit}</td>
                  {/* The record's own words, as text. */}
                  <td className="design-replay-reason">{c.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="simulation-note">
            {g.parent === null
              ? '最初の世代です。寸法の変更はありません。'
              : '寸法の変更はありません。'}
          </p>
        )}
        {g.proposal && (
          <dl className="design-replay-proposal">
            <dt>提案の理由</dt>
            <dd data-field="rationale">{g.proposal.rationale}</dd>
            {g.proposal.unmet.length > 0 && (
              <>
                <dt>未達だった要求</dt>
                <dd data-field="unmet">{g.proposal.unmet.join('、')}</dd>
              </>
            )}
            <dt>提案者</dt>
            <dd data-field="proposer">{g.proposal.proposer}</dd>
          </dl>
        )}
        {(view.current?.reasons.length || g.geometry.reasons.length) > 0 && (
          <p className="simulation-note" data-field="reasons">
            結果の理由:{' '}
            {[...new Set([...(view.current?.reasons ?? []), ...g.geometry.reasons])]
              .map(resultReasonText)
              .join('、')}
          </p>
        )}
      </div>
    </section>
  );
}
