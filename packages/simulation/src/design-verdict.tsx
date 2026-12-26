/**
 * #432: the judgement of the generation looked at, beside its 3D view: a line per requirement
 * with the analysed value, the system's verdict, the difference to the compared generation and,
 * apart from those, what the proposer predicted. Read-only, from the record (`verdictSummary`).
 */
import {
  type DesignRecord,
  type MeasureName,
  type ResolvedDesignInputs,
} from '@editor-platform/simulation-core';
import { measureLabels, stateLabel, verdictMark } from './design-chart';
import { deltaText, measureText, verdictSummary, type SummaryTone } from './design-summary';
import { resultReasonText, summaryWords as words } from './design-words';
import {
  generationState,
  evaluationHistory,
  displayMeasure,
} from '@editor-platform/simulation-core';

const rowMark: Record<SummaryTone, { mark: string; label: string }> = {
  pass: { mark: '●', label: words.met },
  fail: { mark: '▲', label: words.unmet },
  hold: { mark: '◇', label: words.held },
  none: { mark: '–', label: words.notJudged },
};
/** A limit in words: which side passes is said, with the unit kept on the number. */
const requirement = (metric: MeasureName, bound: 'max' | 'min', limit: number) => {
  const { unit } = displayMeasure(metric, null);
  return [
    measureLabels[metric],
    `${limit}${unit ? `\u00a0${unit}` : ''}\u00a0${bound === 'max' ? '以下' : '以上'}`,
  ];
};

/** A verdict as a badge: a mark, a word and a tone; an old judgement's is drawn dashed. */
export function VerdictBadge({
  tone,
  mark,
  label,
  old,
}: {
  tone: SummaryTone;
  mark: string;
  label: string;
  old?: boolean;
}) {
  return (
    <span className="design-verdict" data-tone={tone} data-old={old || undefined}>
      <span aria-hidden="true">{mark}</span> {label}
    </span>
  );
}

export function DesignVerdictSummary({
  record,
  resolved,
  a,
  b,
  judgement,
}: {
  record: DesignRecord;
  resolved: ResolvedDesignInputs;
  a: string;
  b: string;
  /** The version of the convergence judgement the record's analysis is judged by, when known. */
  judgement?: 1 | 2;
}) {
  const s = verdictSummary(record, resolved, a, b);
  const state = generationState(evaluationHistory(record, resolved, b));
  const mark = verdictMark(s.verdict);
  // What the generation is now: a verdict, or why there is none.
  const label =
    s.state === 'evaluated'
      ? s.verdict === 'hold'
        ? '判定保留'
        : s.verdict === 'error'
          ? '評価不能'
          : mark.label
      : s.state === 'not-evaluated'
        ? '未評価'
        : stateLabel(state);
  // An old judgement's result, and one of other conditions, is never drawn as a verified pass.
  const old = s.earlier || (judgement === 1 && s.state === 'evaluated');
  const reasons = s.reasons.map(resultReasonText).join('、');
  const anyPredicted = s.rows.some((r) => r.predicted !== undefined);
  const anyDelta = !!s.baseId && s.rows.some((r) => r.delta !== undefined);
  return (
    <section
      className="design-summary"
      aria-label={words.region(b)}
      data-generation={b}
      data-tone={s.tone}
      data-state={s.state}
      data-judgement={judgement}
      data-old={old || undefined}
    >
      <p className="design-summary-head">
        <strong>{b}</strong>
        <VerdictBadge
          tone={s.tone}
          mark={s.state === 'evaluated' ? mark.mark : '–'}
          label={label}
          old={old}
        />
        <span className="design-source" data-source="judgement" data-old={old || undefined}>
          {words.judged}
          {judgement ? ` · ${words.judgement[judgement]}` : ''}
        </span>
        {s.evaluation && (
          <span
            className="design-source"
            data-source="analysis"
            data-provenance={s.evaluation.provenance}
          >
            {s.evaluation.provenance === 'solved' ? words.solved : words.synthetic}
          </span>
        )}
      </p>
      {s.earlier ? (
        <p className="design-summary-note" role="note" data-note="earlier">
          {words.earlier}
        </p>
      ) : s.state === 'not-evaluated' ? (
        <p className="design-summary-note" role="note" data-note="not-evaluated">
          {words.notEvaluated}
        </p>
      ) : s.state === 'no-verdict' ? (
        <p className="design-summary-note" role="note" data-note="no-verdict">
          {words.noVerdict}
        </p>
      ) : s.verdict === 'hold' ? (
        <p className="design-summary-note" role="note" data-note="hold">
          {words.held1(reasons)}
        </p>
      ) : s.verdict === 'error' || s.verdict === null ? (
        <p className="design-summary-note" role="note" data-note="error">
          {words.failed(reasons)}
        </p>
      ) : null}
      {judgement === 1 && s.state === 'evaluated' && (
        <p className="design-summary-note" role="note" data-note="old-judgement">
          {words.oldJudgement}
          <small>{words.oldJudgementWhy}</small>
        </p>
      )}
      <table className="design-summary-rows">
        <thead>
          <tr>
            <th scope="col">{words.columns.requirement}</th>
            <th scope="col">{s.earlier ? words.columns.earlier : words.columns.result}</th>
            <th scope="col">{words.columns.verdict}</th>
            {anyDelta && <th scope="col">{words.columns.delta(s.baseId!)}</th>}
            {anyPredicted && (
              <th scope="col" className="design-summary-predicted">
                {words.predicted[s.proposer ?? 'rule']}
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {s.rows.map((r) => (
            <tr key={r.key} data-metric={r.metric} data-kind={r.kind} data-tone={r.tone}>
              <th scope="row">
                {(r.kind === 'constraint'
                  ? requirement(r.metric, r.bound!, r.limit!)
                  : [measureLabels[r.metric], words.lighter]
                ).map((part) => (
                  <span key={part}>{part} </span>
                ))}
              </th>
              <td
                className="design-summary-value"
                data-earlier={s.earlier || undefined}
                {...(r.value === null ? { 'data-missing': '' } : { 'data-value': String(r.value) })}
              >
                {measureText(r.metric, r.value)}
              </td>
              <td className="design-summary-verdict" data-tone={r.tone}>
                {r.kind === 'objective' ? (
                  <span className="design-summary-objective">
                    {words.objective}
                    <small>{words.objectiveNote}</small>
                  </span>
                ) : (
                  <>
                    <span aria-hidden="true">{rowMark[r.tone].mark}</span> {rowMark[r.tone].label}
                  </>
                )}
              </td>
              {anyDelta && (
                <td className="design-summary-delta">
                  {r.delta === undefined ? (
                    '—'
                  ) : (
                    <>
                      <span>{words.from(measureText(r.metric, r.from))}</span>{' '}
                      <span>{deltaText(r.metric, r.delta)}</span>
                    </>
                  )}
                </td>
              )}
              {anyPredicted && (
                <td className="design-summary-predicted" data-source="proposal">
                  {r.predicted === undefined ? '—' : measureText(r.metric, r.predicted)}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {anyPredicted && (
        // On a narrow screen the column has no room: the same predictions in one line.
        <p className="design-summary-predictions" data-source="proposal">
          <strong>{words.predicted[s.proposer ?? 'rule']}</strong>
          {s.rows
            .filter((r) => r.predicted !== undefined)
            .map((r) => (
              <span key={r.key}>
                {measureLabels[r.metric]}&nbsp;{measureText(r.metric, r.predicted)}
              </span>
            ))}
          <small>{words.predictedNote}</small>
        </p>
      )}
    </section>
  );
}
