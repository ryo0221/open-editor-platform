/**
 * #432: the judgement of the generation looked at, beside its 3D view. Read in this order: the
 * generation and its verdict, with one sentence on what changed against the compared one; a
 * figure per requirement and for the objective; what each difference means; the limit; and,
 * apart from all of those, what the proposer predicted. Read-only, from the record
 * (`verdictSummary`): the same parts on a wide and on a narrow screen.
 */
import {
  displayMeasure,
  type ConvergenceJudgement,
  type DesignRecord,
  type ResolvedDesignInputs,
} from '@editor-platform/simulation-core';
import { measureLabels } from './design-chart';
import { JudgementChip, SourceChip, VerdictBadge } from './design-parts';
import {
  changeTone,
  deltaText,
  measureText,
  shownVerdict,
  verdictSummary,
  type SummaryRow,
  type VerdictSummary,
} from './design-summary';
import { resultReasonText, summaryWords as words } from './design-words';

const rowMarks = { pass: '●', fail: '▲', hold: '◇', none: '–' } as const;
/** A limit in words: which side passes is said, with the unit kept on the number. */
const limitText = (r: SummaryRow) => {
  const { unit } = displayMeasure(r.metric, null);
  return `${r.limit}${unit ? `\u00a0${unit}` : ''}\u00a0${r.bound === 'max' ? '以下' : '以上'}`;
};

/** One sentence: what this generation is against the compared one, in the record's verdicts. */
export function summaryMeaning(s: VerdictSummary): string | undefined {
  if (!s.baseId || s.state !== 'evaluated' || (s.tone !== 'pass' && s.tone !== 'fail'))
    return undefined;
  const mass = s.rows.find((r) => r.kind === 'objective');
  const amount = mass?.delta ? measureText(mass.metric, Math.abs(mass.delta)) : undefined;
  if (s.baseTone !== 'pass' && s.baseTone !== 'fail') return words.meaning.unjudged(s.baseId);
  if (s.tone === 'pass') {
    if (s.baseTone === 'fail')
      return (
        words.meaning.reached(s.baseId) +
        (amount && mass!.change === 'cost'
          ? words.meaning.cost(amount)
          : amount && mass!.change === 'gain'
            ? words.meaning.gain(amount)
            : '')
      );
    return amount && mass!.change === 'lighter'
      ? words.meaning.lighter(amount)
      : amount && mass!.change === 'heavier'
        ? words.meaning.heavier(amount)
        : words.meaning.stillPassing;
  }
  if (s.baseTone === 'pass') return words.meaning.lost(s.baseId);
  const nearer = s.rows.filter((r) => r.change === 'nearer').map((r) => measureLabels[r.metric]);
  return words.meaning.stillUnmet + (nearer.length ? words.meaning.nearer(nearer.join('・')) : '');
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
  judgement?: ConvergenceJudgement;
}) {
  const s = verdictSummary(record, resolved, a, b);
  const shown = shownVerdict(s);
  // An old judgement's result, and one of other conditions, is never drawn as a verified pass.
  const old = s.earlier || (judgement === 1 && s.state === 'evaluated');
  const reasons = s.reasons.map(resultReasonText).join('、');
  const meaning = summaryMeaning(s);
  const predicted = s.rows.filter((r) => r.predicted !== undefined);
  const note =
    shown === 'earlier'
      ? words.earlier
      : shown === 'not-evaluated'
        ? words.notEvaluated
        : shown === 'no-verdict'
          ? words.noVerdict
          : shown === 'hold'
            ? words.held(reasons)
            : shown === 'error'
              ? words.failed(reasons)
              : undefined;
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
      <div className="design-summary-head">
        <strong className="design-summary-id">{b}</strong>
        <VerdictBadge shown={shown} old={old} />
        <span className="design-summary-sources">
          <JudgementChip judgement={judgement} old={old} />
          {s.evaluation && <SourceChip provenance={s.evaluation.provenance} />}
        </span>
      </div>
      {(meaning || note) && (
        <p
          className="design-summary-meaning"
          role={note ? 'note' : undefined}
          data-note={note ? shown : undefined}
          title={note ?? undefined}
        >
          {note ?? meaning}
        </p>
      )}
      <ul className="design-summary-figures" aria-label={words.requirement}>
        {s.rows.map((r) => (
          <li
            key={r.key}
            data-metric={r.metric}
            data-kind={r.kind}
            data-tone={r.tone}
            data-change={r.change}
          >
            <span className="design-summary-name">{measureLabels[r.metric]}</span>
            <strong
              className="design-summary-value"
              data-earlier={s.earlier || undefined}
              {...(r.value === null ? { 'data-missing': '' } : { 'data-value': String(r.value) })}
            >
              {measureText(r.metric, r.value)}
            </strong>
            {r.kind === 'constraint' && (
              <span className="design-summary-verdict" data-tone={r.tone}>
                <span aria-hidden="true">{rowMarks[r.tone]}</span> {words.rows[r.tone]}
              </span>
            )}
            {r.delta !== undefined && (
              <span
                className="design-summary-delta"
                data-change-tone={r.change ? changeTone[r.change] : undefined}
              >
                <span>{words.from(s.baseId!, measureText(r.metric, r.from))}</span>{' '}
                <span>{deltaText(r.metric, r.delta)}</span>
                {r.change && <em>{words.change[r.change]}</em>}
              </span>
            )}
            <span className="design-summary-limit">
              {r.kind === 'constraint' ? `${words.requirement} ${limitText(r)}` : words.objective}
            </span>
            {r.predicted !== undefined && (
              <span className="design-summary-predicted" data-source="proposal">
                {words.predictedShort}&nbsp;{measureText(r.metric, r.predicted)}
              </span>
            )}
          </li>
        ))}
      </ul>
      <div className="design-summary-foot">
        {s.changes.length > 0 && (
          <p className="design-summary-changes">
            <span>{words.changed}</span>
            {s.changes.map((c) => (
              <span key={c.parameterId} data-parameter={c.parameterId}>
                {c.name}&nbsp;{c.from}&nbsp;→&nbsp;{c.to}&nbsp;{c.unit}
              </span>
            ))}
          </p>
        )}
        {predicted.length > 0 && (
          <>
            <p className="design-summary-predicted-legend" data-source="proposal">
              <strong>{words.predicted[s.proposer ?? 'rule']}</strong>
              <small>{words.predictedNote}</small>
            </p>
            {/* A narrow screen has no room for a prediction in each figure: they fold away. */}
            <details className="design-summary-predictions" data-source="proposal">
              <summary>{words.predicted[s.proposer ?? 'rule']}</summary>
              {predicted.map((r) => (
                <span key={r.key}>
                  {measureLabels[r.metric]}&nbsp;{measureText(r.metric, r.predicted)}
                </span>
              ))}
              <small>{words.predictedNote}</small>
            </details>
          </>
        )}
        {judgement === 1 && s.state === 'evaluated' && (
          <p className="design-summary-note" role="note" data-note="old-judgement">
            {words.oldJudgement}
            <small>{words.oldJudgementWhy}</small>
          </p>
        )}
      </div>
    </section>
  );
}
