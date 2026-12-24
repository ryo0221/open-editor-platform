import { canonicalJson } from '@editor-platform/artifact-core';
import { contentHash } from './identity';
import type { Question, QuestionSet, ResearchContent } from './model';

// Design §5.5: what makes questions of two questionnaire versions the same question.

/** The compared wording. Field names and option order are part of the stored hash input. */
const wording = (q: Question) => ({
  text: q.text,
  options: q.options?.map(({ id, label }) => ({ id, label })),
  scale: q.scale && { minLabel: q.scale.minLabel, maxLabel: q.scale.maxLabel },
});
const byId = (options: Question['options']) =>
  options && Object.fromEntries(options.map((o) => [o.id, o.label]));
/** Same words for the same choices. The order of choices is presentation, not wording. */
export const sameWording = (a: Question, b: Question): boolean =>
  canonicalJson({ ...wording(a), options: byId(a.options) }) ===
  canonicalJson({ ...wording(b), options: byId(b.options) });
/** Same type, choices, scale points and unit, so that answers can be counted together. */
export const sameStructure = (a: Question, b: Question): boolean => {
  const structure = (q: Question) => ({
    type: q.type,
    options: q.options?.map((o) => o.id).sort(),
    scale: q.scale && { min: q.scale.min, max: q.scale.max },
    unit: q.range?.unit,
  });
  return canonicalJson(structure(a)) === canonicalJson(structure(b));
};
export const sameMeaningHash = (before: Question, after: Question): string =>
  contentHash({ before: wording(before), after: wording(after) });

/** True when `after` gives a choice or scale end the words that meant another one before. */
export function swappedMeaning(before: Question, after: Question): boolean {
  const labels = (q: Question): [string, string][] =>
    q.scale
      ? [
          ['min', q.scale.minLabel ?? ''],
          ['max', q.scale.maxLabel ?? ''],
        ]
      : (q.options ?? []).map((o) => [o.id, o.label]);
  const earlier = labels(before);
  const own = new Map(earlier);
  return labels(after).some(
    ([id, label]) =>
      label.trim() !== '' &&
      own.get(id) !== label &&
      earlier.some(([other, text]) => other !== id && text === label),
  );
}

/** The published versions before `set`, nearest first. */
export function earlierVersions(content: ResearchContent, set: QuestionSet): QuestionSet[] {
  const byId = new Map(content.questionSets.map((s) => [s.id, s]));
  const found: QuestionSet[] = [];
  const seen = new Set([set.id]);
  for (
    let next = set.supersedesId === undefined ? undefined : byId.get(set.supersedesId);
    next && !seen.has(next.id);
    next = next.supersedesId === undefined ? undefined : byId.get(next.supersedesId)
  ) {
    seen.add(next.id);
    found.push(next);
  }
  return found;
}
/** Every earlier question of the same lineage, nearest version first. */
export const earlierQuestions = (versions: readonly QuestionSet[], lineageId: string): Question[] =>
  versions.flatMap((set) => set.questions.filter((q) => q.lineageId === lineageId));

/** Why `question` cannot continue its lineage, or undefined. `earlier` is nearest first. */
export function lineageProblem(
  question: Question,
  earlier: readonly Question[],
): string | undefined {
  const previous = earlier[0];
  if (!previous)
    return question.sameMeaning === undefined
      ? undefined
      : `質問 ${question.id} には比べる前の版がないため「同じ意味」の確認は置けません`;
  if (!sameStructure(previous, question))
    return `質問 ${question.id} は前の版と型・選択肢・尺度・単位が違うため同じ系統にできません`;
  if (sameWording(previous, question))
    return question.sameMeaning === undefined
      ? undefined
      : `質問 ${question.id} は前の版と文言が同じため「同じ意味」の確認は置けません`;
  if (earlier.some((q) => swappedMeaning(q, question)))
    return `質問 ${question.id} は選択肢または尺度の端の意味が入れ替わっているため同じ系統にできません`;
  if (question.sameMeaning === undefined)
    return `質問 ${question.id} は前の版と文言が違います。同じ意味であることの確認か、新しい系統が必要です`;
  if (question.sameMeaning !== sameMeaningHash(previous, question))
    return `質問 ${question.id} は「同じ意味」の確認の後に文言が変わっています`;
  return undefined;
}

export type Compatibility =
  | { status: 'ok'; question: Question }
  | { status: 'missing-question'; questionSetIds: string[] };
/**
 * Whether the chosen questionnaire versions all ask one lineage. Only the questionnaires decide
 * this. The definition shown is that of the last chosen version in `questionSets` order.
 */
export function compatibility(
  content: ResearchContent,
  lineageId: string,
  questionSetIds: readonly string[],
): Compatibility {
  const chosen = new Set(questionSetIds);
  const missing = new Set(questionSetIds);
  let question: Question | undefined;
  for (const set of content.questionSets) {
    if (!chosen.has(set.id)) continue;
    const found = set.questions.find((q) => q.lineageId === lineageId);
    if (!found) continue;
    missing.delete(set.id);
    question = found;
  }
  return question && !missing.size
    ? { status: 'ok', question }
    : { status: 'missing-question', questionSetIds: [...missing] };
}
