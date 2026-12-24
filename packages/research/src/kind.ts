import { defineKind } from '@editor-platform/artifact-kinds';
import type { DisplayUnit } from '@editor-platform/artifact-kinds';
import {
  certifiedId,
  collectionLabels,
  currentTranscripts,
  draftFrom,
  isResearchContent,
  researchCollections,
} from '@editor-platform/research-core';
import type {
  ResearchCollection,
  ResearchContent,
  ResearchItem,
} from '@editor-platform/research-core';
import { sampleResearch } from '@editor-platform/research-core/sample';
import { researchOperations } from './kind-operations';

/** How the display check makes a valid new member of a collection, or changes one. */
interface Samples<C extends ResearchCollection> {
  add?(copy: ResearchItem<C>, id: string, content: ResearchContent): ResearchItem<C>;
  change?(item: ResearchItem<C>): ResearchItem<C>;
}
const english: Record<ResearchCollection, string> = {
  questionSets: 'questionnaire',
  participants: 'participant',
  responses: 'response',
  exclusions: 'exclusion',
  interviews: 'interview',
  transcripts: 'transcript',
  evidence: 'evidence item',
  codes: 'code',
  themes: 'theme',
  placements: 'placement',
  findings: 'finding',
  journeys: 'journey',
  personas: 'persona',
  actions: 'action',
  namedViews: 'named view',
};
// The IDs of observations are computed from their content, so a new one gets its own.
// A response or transcript has nothing else to change: a correction is another member.
const samples: { [C in ResearchCollection]?: Samples<C> } = {
  questionSets: {
    add: (set, _id, { questionSets }) => draftFrom(questionSets.at(-1)!, `${set.label} 次の版`),
  },
  responses: {
    add: (response, _id, { participants, responses }) => {
      const answered = new Set(
        responses
          .filter((r) => r.questionSetId === response.questionSetId)
          .map((r) => r.participantId),
      );
      const free = participants.find((p) => !answered.has(p.id));
      const next = {
        ...response,
        participantId: free?.id ?? response.participantId,
        key: `${response.key}-check`,
      };
      return { ...next, id: certifiedId.response(next) };
    },
  },
  exclusions: {
    add: (exclusion, id, content) => {
      const taken = new Set(content.exclusions.map((e) => `${e.responseId} ${e.questionId}`));
      const free = content.responses
        .flatMap((r) => r.answers.map((a) => ({ responseId: r.id, questionId: a.questionId })))
        .find((a) => !taken.has(`${a.responseId} ${a.questionId}`));
      return { ...exclusion, ...free, id };
    },
  },
  interviews: {
    add: (interview) => {
      const next = { ...interview, key: `${interview.key}-check` };
      return { ...next, id: certifiedId.interview(next) };
    },
  },
  transcripts: {
    add: ({ interviewId, segments }, _id, content) => {
      const supersedesId = currentTranscripts(content).get(interviewId)!.id;
      const next = { interviewId, supersedesId, segments };
      return { ...next, id: certifiedId.transcript(next) };
    },
  },
  evidence: {
    add: ({ anchor: _anchor, ...evidence }) => {
      const { source } = evidence;
      const next = {
        ...evidence,
        source: { ...source, end: source.end - 1, quote: source.quote.slice(0, -1) },
      };
      return { ...next, id: certifiedId.evidence(next) };
    },
  },
  placements: {
    add: (placement, id, content) => {
      const used = new Set(
        content.placements
          .filter((p) => p.evidenceId === placement.evidenceId)
          .map((p) => p.themeId),
      );
      const free = content.themes.find((t) => !used.has(t.id));
      return { ...placement, id, themeId: free?.id ?? placement.themeId };
    },
    change: (placement) => ({
      ...placement,
      stance: placement.stance === 'supports' ? 'counters' : 'supports',
    }),
  },
};

export const researchKind = defineKind<ResearchContent>({
  kind: 'research',
  display: {
    family: 'diagram',
    iconName: 'analysis',
    units: [
      { id: 'settings', label: { ja: '調査の設定', en: 'study settings' } },
      ...researchCollections.map((collection): DisplayUnit => {
        const { add, change } = (samples[collection] ?? {}) as Samples<ResearchCollection>;
        return {
          id: collection,
          at: `/${collection}`,
          label: { ja: collectionLabels[collection], en: english[collection] },
          ...(add
            ? {
                sampleMember: (copy, id, content) =>
                  add(copy as ResearchItem, id, content as ResearchContent),
              }
            : {}),
          ...(change ? { sampleChange: (item) => change(item as ResearchItem) } : {}),
        };
      }),
    ],
    // The review diff names a member `<collection>:<id>` and the settings '' (kind-operations.ts).
    unitOf: (change) => change.elementId.split(':')[0] || 'settings',
  },
  area: 'office',
  label: 'リサーチ',
  icon: 'R',
  description: '質問票・インタビュー・集計から発見と施策まで、根拠をたどれる形で整理',
  creatable: true,
  create: (count) => ({ name: `申請業務の使いやすさ調査 ${count}`, content: sampleResearch() }),
  operations: researchOperations,
  validate: isResearchContent,
});
