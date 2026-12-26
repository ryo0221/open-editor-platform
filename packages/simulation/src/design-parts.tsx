/**
 * #432: the small parts every view of the design history says a verdict, a source and a
 * judgement's version with, so that a hold, a value that was not analysed and an old judgement
 * look and read the same in the summary, beside the 3D views and in the replay.
 */
import type {
  ConvergenceJudgement,
  DesignEvaluation,
  GenerationState,
} from '@editor-platform/simulation-core';
import { shownVerdict, type ShownVerdict } from './design-summary';
import {
  judgementLabels,
  provenanceLabels,
  shownVerdicts,
  sourceWords,
  summaryWords,
} from './design-words';

/**
 * A verdict as a badge: a mark, a word and a tone, never colour alone. A result of an old
 * judgement, or of other conditions, is drawn dashed: it is not a verified pass.
 */
export function VerdictBadge({ shown, old }: { shown: ShownVerdict; old?: boolean }) {
  const { mark, label, tone } = shownVerdicts[shown];
  return (
    <span
      className="design-verdict"
      data-tone={tone}
      data-shown-verdict={shown}
      data-old={old || undefined}
    >
      <span aria-hidden="true">{mark}</span> {label}
    </span>
  );
}

/** Who judged, and by which version of the convergence judgement when the analysis names one. */
export function JudgementChip({
  judgement,
  old,
}: {
  judgement?: ConvergenceJudgement;
  old?: boolean;
}) {
  return (
    <span className="design-origin" data-source="judgement" data-old={old || undefined}>
      {summaryWords.judged}
      {judgement ? ` · ${judgementLabels[judgement]}` : ''}
    </span>
  );
}

/** Where the values are from: an analysis that was run, or values made by hand. */
export function SourceChip({ provenance }: { provenance: DesignEvaluation['provenance'] }) {
  return (
    <span className="design-origin" data-source="analysis" data-provenance={provenance}>
      {sourceWords[provenance]}
    </span>
  );
}

/**
 * A generation's verdict and the source of its values in a caption (beside a 3D view, in the
 * replay): the same badge as the summary's, and the source in its short word.
 */
export function GenerationVerdict({
  state,
  source,
}: {
  /** The generation's state; where only its current evaluation is known, that alone. */
  state: Pick<GenerationState, 'current'> & Partial<Pick<GenerationState, 'kind'>>;
  source?: boolean;
}) {
  const { current } = state;
  const kind = state.kind ?? (current ? 'evaluated' : 'no-verdict');
  return (
    <>
      <span data-verdict={current?.verdict ?? 'none'}>
        <VerdictBadge shown={shownVerdict({ state: kind, verdict: current?.verdict ?? null })} />
      </span>
      {source && current && (
        <span data-provenance={current.provenance}>{provenanceLabels[current.provenance]}</span>
      )}
    </>
  );
}
