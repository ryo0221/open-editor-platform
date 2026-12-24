/**
 * Replay of one branch of a design record, from its root (docs/autonomous-design/
 * comparison-history-design.md, 再生): which generation is looked at, what it changed and why.
 * Replay is view state only. It sends no command to a CAD session and writes nothing to the
 * record; the 3D beside it is made from the base version, never from the draft being edited.
 */
import { useEffect, useState } from 'react';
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

const origins: Record<DesignGeneration['origin'], string> = {
  initial: '初期形状',
  'ai-proposal': 'AIの提案',
  'rule-proposal': '規則による提案',
  manual: '手動',
};
/** The default pause between generations while playing. */
export const replayIntervalMs = 2000;

function useReducedMotion() {
  const query = '(prefers-reduced-motion: reduce)';
  const [reduced, setReduced] = useState(
    () => typeof matchMedia === 'function' && matchMedia(query).matches,
  );
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const media = matchMedia(query);
    const changed = () => setReduced(media.matches);
    media.addEventListener('change', changed);
    return () => media.removeEventListener('change', changed);
  }, []);
  return reduced;
}

export function DesignReplay({
  record,
  resolved,
  path,
  state,
  dispatch,
  intervalMs = replayIntervalMs,
}: {
  record: DesignRecord;
  resolved: ResolvedDesignInputs;
  /** The shown branch, root first. */
  path: readonly DesignGeneration[];
  state: PlaybackState;
  dispatch(event: PlaybackEvent): void;
  intervalMs?: number;
}) {
  const reduced = useReducedMotion();
  const { playing, index } = state;
  // Reduced motion: nothing moves on its own; the generations are stepped by hand.
  useEffect(() => {
    if (reduced && playing) dispatch({ type: 'stop' });
  }, [reduced, playing, dispatch]);
  useEffect(() => {
    if (!playing || reduced) return;
    const timer = setInterval(() => dispatch({ type: 'tick' }), intervalMs);
    return () => clearInterval(timer);
  }, [playing, reduced, intervalMs, dispatch]);
  const g = path[Math.min(index, path.length - 1)];
  if (!g) return null;
  const last = path.length - 1;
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
      <div className="design-replay-controls" role="group" aria-label="再生の操作">
        <button type="button" onClick={() => dispatch({ type: 'previous' })} disabled={index <= 0}>
          前の世代
        </button>
        {playing ? (
          <button type="button" onClick={() => dispatch({ type: 'stop' })}>
            停止
          </button>
        ) : (
          <button
            type="button"
            onClick={() => dispatch({ type: 'play' })}
            disabled={reduced || last <= 0}
          >
            再生
          </button>
        )}
        <button type="button" onClick={() => dispatch({ type: 'next' })} disabled={index >= last}>
          次の世代
        </button>
        <label>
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
      </div>
      {reduced && (
        <p className="simulation-note" role="note">
          動きを減らす設定のため、自動再生は止めています。前後のボタンで世代を進めてください。
        </p>
      )}
      <div className="design-replay-step" aria-live="polite" data-generation={g.id}>
        <p className="design-replay-title">
          <strong>{g.id}</strong>
          <span>{origins[g.origin]}</span>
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
                <tr key={c.parameterId} data-parameter={c.parameterId}>
                  <th scope="row">{names.get(c.parameterId) ?? c.parameterId}</th>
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
            {[...new Set([...(view.current?.reasons ?? []), ...g.geometry.reasons])].join('、')}
          </p>
        )}
      </div>
    </section>
  );
}
