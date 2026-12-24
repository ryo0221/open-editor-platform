import type { ElementAddress } from '@editor-platform/editor-core';
import { researchCollections } from './model';
import type { ResearchCollection, ResearchContent } from './model';

/** An element inside one research Artifact. The Host adds the Artifact ID. */
export type ResearchAddress = Pick<ElementAddress, 'elementId' | 'pageId'>;
export type ResearchTarget =
  | { kind: ResearchCollection; id: string }
  | { kind: 'hypothesis'; id: string }
  | { kind: 'stage' | 'entry' | 'claim' | 'measure'; id: string; parentId: string }
  /** IDs that are unique only within their questionnaire, transcript or response. */
  | { kind: 'question' | 'segment' | 'answer'; id: string; parentId: string };

const paged = {
  question: 'questionSets',
  segment: 'transcripts',
  answer: 'responses',
} as const;

/** The one way to address an element (design §5.7), or undefined when it does not exist. */
export function addressOf(
  content: ResearchContent,
  target: ResearchTarget,
): ResearchAddress | undefined {
  const address: ResearchAddress =
    target.kind in paged
      ? { pageId: (target as { parentId: string }).parentId, elementId: target.id }
      : { elementId: target.id };
  const found = resolveAddress(content, address);
  return found && sameTarget(found, target) ? address : undefined;
}

/** Find the addressed element, or undefined. It never falls back to another element. */
export function resolveAddress(
  content: ResearchContent,
  address: ResearchAddress,
): ResearchTarget | undefined {
  const { elementId: id, pageId } = address;
  if (pageId !== undefined) {
    if (content.questionSets.find((s) => s.id === pageId)?.questions.some((q) => q.id === id))
      return { kind: 'question', id, parentId: pageId };
    if (content.transcripts.find((t) => t.id === pageId)?.segments.some((s) => s.id === id))
      return { kind: 'segment', id, parentId: pageId };
    if (content.responses.find((r) => r.id === pageId)?.answers.some((a) => a.questionId === id))
      return { kind: 'answer', id, parentId: pageId };
    return undefined;
  }
  for (const kind of researchCollections)
    if (content[kind].some((item) => item.id === id)) return { kind, id };
  if (content.study.hypotheses.some((h) => h.id === id)) return { kind: 'hypothesis', id };
  for (const journey of content.journeys) {
    if (journey.stages.some((s) => s.id === id)) return { kind: 'stage', id, parentId: journey.id };
    if (journey.entries.some((e) => e.id === id))
      return { kind: 'entry', id, parentId: journey.id };
  }
  for (const persona of content.personas)
    if (persona.claims.some((c) => c.id === id)) return { kind: 'claim', id, parentId: persona.id };
  for (const action of content.actions)
    if (action.measures.some((m) => m.id === id))
      return { kind: 'measure', id, parentId: action.id };
  return undefined;
}
const parentOf = (target: ResearchTarget) => ('parentId' in target ? target.parentId : undefined);
/** An ID alone does not make the same element: another kind, or another parent, may take it over. */
export const sameTarget = (a: ResearchTarget, b: ResearchTarget) =>
  a.kind === b.kind && a.id === b.id && parentOf(a) === parentOf(b);
export const sameAddress = (a: ResearchAddress, b: ResearchAddress) =>
  a.elementId === b.elementId && a.pageId === b.pageId;
/** Where a selection goes after an edit that replaced IDs. */
export interface AddressMove {
  from: ResearchAddress;
  to: ResearchAddress;
}
export const moveAddress = (address: ResearchAddress, moves: readonly AddressMove[]) =>
  moves.reduce((at, move) => (sameAddress(at, move.from) ? move.to : at), address);
