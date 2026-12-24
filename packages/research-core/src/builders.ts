import { clone } from '@editor-platform/artifact-core';
import { find } from './edits';
import type { PutEdit, ResearchEdit } from './edits';
import { newId } from './identity';
import { earlierQuestions, earlierVersions, sameStructure, sameWording } from './lineage';
import { ResearchError } from './model';
import type {
  Evidence,
  Finding,
  Participant,
  Question,
  QuestionSet,
  ResearchCollection,
  ResearchContent,
  ResearchItem,
} from './model';
import { currentTranscripts } from './analysis';
import { findingReader } from './findings';
import type { FindingStatus } from './findings';
import { referencesTo } from './references';

// Edits that need a research rule to build. Screens only choose which one to run.

/**
 * Change one stored element. It is read when the edit is prepared, so that several inputs
 * confirmed together each change their own part instead of putting back what they had shown.
 */
export function amend<C extends ResearchCollection>(
  collection: C,
  id: string,
  change: (item: ResearchItem<C>) => ResearchItem<C>,
): (content: ResearchContent) => ResearchEdit[] {
  return (content) => {
    const item = change(find(content, collection, id));
    return [{ type: 'put', collection, item } as PutEdit];
  };
}

/** A new participant. An ID in use is refused, because a put would replace that person. */
export function addParticipant(content: ResearchContent, item: Participant): ResearchEdit[] {
  if (content.participants.some((p) => p.id === item.id))
    throw new ResearchError('参加者', item.id, '既にあります');
  return [{ type: 'put', collection: 'participants', item }];
}

/** The next draft of a published questionnaire. Unchanged questions need no confirmation. */
export function draftFrom(set: QuestionSet, label: string): QuestionSet {
  return {
    id: newId(),
    label,
    state: 'draft',
    supersedesId: set.id,
    questions: clone(set.questions).map((question) => {
      delete question.sameMeaning;
      return question;
    }),
  };
}

/** The question of the replaced version that this draft question started from. */
export function previousQuestion(
  content: ResearchContent,
  set: QuestionSet,
  questionId: string,
): Question | undefined {
  return earlierVersions(content, set)[0]?.questions.find((q) => q.id === questionId);
}

/**
 * Change one draft question. Other words than the previous version start a new lineage, unless
 * the person states that the meaning is the same; another structure always starts a new one.
 */
export function editQuestion(
  content: ResearchContent,
  questionSetId: string,
  question: Question,
  options: { sameMeaning?: boolean } = {},
): ResearchEdit[] {
  const set = content.questionSets.find((s) => s.id === questionSetId);
  const stored = set?.questions.find((q) => q.id === question.id);
  if (!set || !stored) throw new ResearchError('質問票', questionSetId, '質問が見つかりません');
  const next = { ...question };
  let confirm = false;
  const origin = previousQuestion(content, set, question.id);
  if (options.sameMeaning && origin) next.lineageId = origin.lineageId;
  const previous = earlierQuestions(earlierVersions(content, set), next.lineageId)[0];
  if (previous && !(sameStructure(previous, next) && sameWording(previous, next))) {
    // Moving choices around does not change the words that were confirmed.
    const confirmed = stored.sameMeaning !== undefined && sameWording(stored, next);
    if (options.sameMeaning || (confirmed && sameStructure(previous, next))) confirm = true;
    else next.lineageId = newId();
  }
  return [
    {
      type: 'put',
      collection: 'questionSets',
      item: { ...set, questions: set.questions.map((q) => (q.id === next.id ? next : q)) },
    },
    ...(confirm
      ? [{ type: 'confirmSameMeaning' as const, questionSetId, questionId: next.id }]
      : []),
  ];
}

/** A finding about one theme, starting from the evidence placed there. */
export function findingFromTheme(content: ResearchContent, themeId: string): Finding {
  const ids = (stance: string) =>
    content.placements
      .filter((p) => p.themeId === themeId && p.stance === stance)
      .map((p) => p.evidenceId);
  return {
    id: newId(),
    statement: '',
    qualification: '',
    themeIds: [themeId],
    supportIds: ids('supports'),
    counterIds: ids('counters'),
    viewIds: [],
    claim: 'hypothesis',
  };
}

export interface RebindTarget {
  transcriptId: string;
  segmentId: string;
  start: number;
  end: number;
}
/** Every place in the current transcript with the quoted words of older evidence. */
export function rebindTargets(content: ResearchContent, evidence: Evidence): RebindTarget[] {
  const { source } = evidence;
  if (source.kind !== 'segment') return [];
  const from = content.transcripts.find((t) => t.id === source.transcriptId);
  const current = from && currentTranscripts(content).get(from.interviewId);
  if (!current || current.id === source.transcriptId) return [];
  const targets: RebindTarget[] = [];
  for (const segment of current.segments) {
    if (segment.speaker !== 'participant') continue;
    for (
      let start = segment.text.indexOf(source.quote);
      start >= 0;
      start = segment.text.indexOf(source.quote, start + 1)
    )
      targets.push({
        transcriptId: current.id,
        segmentId: segment.id,
        start,
        end: start + source.quote.length,
      });
  }
  return targets;
}

/** How an edit changes the state shown for the findings that use one piece of evidence. */
export function confirmationEffect(
  before: ResearchContent,
  after: ResearchContent,
  evidenceId: string,
): { kept: string[]; recheck: string[] } {
  const now = findingReader(before),
    next = findingReader(after);
  const kept: string[] = [],
    recheck: string[] = [];
  const holds = (status: FindingStatus) => status.confirmed && !status.changed.length;
  const ids = new Set(
    referencesTo(before, 'evidence', evidenceId)
      .filter((r) => r.collection === 'findings')
      .map((r) => r.id),
  );
  for (const id of ids) {
    const old = before.findings.find((f) => f.id === id)!;
    const changed = after.findings.find((f) => f.id === id);
    if (!changed || !holds(now.status(old))) continue;
    (holds(next.status(changed)) ? kept : recheck).push(id);
  }
  return { kept, recheck };
}
