import {
  editBatchOperations,
  editBatchRequest,
  entriesDiff,
  type DiffEntry,
  type KindOperations,
} from '@editor-platform/artifact-kinds/operations';
import {
  buildResearchEdit,
  collectionLabels,
  evidenceReader,
  findingReader,
  findingStates,
  researchCollections,
  researchTransitionProblems,
} from '@editor-platform/research-core';
import type {
  ResearchCollection,
  ResearchContent,
  ResearchEdit,
  ResearchItem,
  Transcript,
} from '@editor-platform/research-core';
import { sampleResearch } from '@editor-platform/research-core/sample';
import { counterText, recheckText } from './labels';

export const RESEARCH_EDITS = 'research.edits';

/** The segments around a quote, so a rebound quote shows what was said before and after it. */
function contextOf(transcript: Transcript, segmentId: string): string {
  const at = transcript.segments.findIndex((s) => s.id === segmentId);
  return transcript.segments
    .slice(Math.max(0, at - 1), at + 2)
    .map((s) => `${s.label}: ${s.text}`)
    .join('\n');
}
const nameOf = (item: ResearchItem): string => {
  for (const key of ['title', 'label', 'name', 'statement', 'pseudonym', 'key'] as const) {
    const value = (item as unknown as Record<string, unknown>)[key];
    if (typeof value === 'string' && value) return value;
  }
  return 'source' in item ? item.source.quote : item.id;
};

/** One entry for the settings and the order, and one for each item, named `<collection>:<id>`. */
function researchEntries(content: ResearchContent): DiffEntry[] {
  const evidence = evidenceReader(content);
  const findings = findingReader(content);
  const derived: { [C in ResearchCollection]?: (item: ResearchItem<C>) => object } = {
    evidence: (item) => {
      const found = evidence(item.id);
      return found?.kind === 'segment'
        ? { 発言の文脈: contextOf(found.transcript, found.segment.id) }
        : {};
    },
    findings: (item) => {
      const status = findings.status(item);
      const recheck = recheckText(status);
      return {
        表示する状態: `${findingStates[status.state]}・${counterText(status)}${recheck && `・${recheck}`}`,
      };
    },
  };
  return [
    {
      id: '',
      label: '調査の設定',
      properties: {
        study: content.study,
        order: Object.fromEntries(
          researchCollections.map((c) => [c, content[c].map((item) => item.id)]),
        ),
      },
    },
    ...researchCollections.flatMap((collection) =>
      content[collection].map((item): DiffEntry => {
        const { id, ...properties } = item;
        const more = derived[collection] as ((item: ResearchItem) => object) | undefined;
        return {
          id: `${collection}:${id}`,
          label: `${collectionLabels[collection]} ${nameOf(item)}`,
          properties: { ...properties, ...more?.(item) },
        };
      }),
    ),
  ];
}
export const researchProposalDiff = entriesDiff('research', researchEntries);

/** Add (or remove) "(agent)" in the selected or first finding, or else in the study's purpose. */
function example(content: ResearchContent, selected: readonly string[]) {
  const mark = ' (agent)';
  const toggle = (text: string) =>
    text.endsWith(mark) ? text.slice(0, -mark.length) : text + mark;
  const finding =
    content.findings.find(
      (f) => selected.includes(f.id) || selected.includes(`findings:${f.id}`),
    ) ?? content.findings[0];
  const { study } = content;
  const edit: ResearchEdit = finding
    ? {
        type: 'put',
        collection: 'findings',
        item: { ...finding, qualification: toggle(finding.qualification) },
      }
    : { type: 'study', study: { ...study, purpose: toggle(study.purpose) } };
  return {
    summary: finding ? '発見の限定条件を書き換える' : '調査の目的を書き換える',
    operations: [editBatchRequest(RESEARCH_EDITS, [edit])],
  };
}

/** The sample, and someone who has not answered yet, so that a new response has a place. */
function conformanceSample(): ResearchContent {
  const content = sampleResearch();
  content.participants.push({ id: 'P13', pseudonym: '参加者 P13', attributes: {} });
  return content;
}

export const researchOperations: KindOperations<ResearchContent> = {
  ...editBatchOperations<ResearchContent>(
    RESEARCH_EDITS,
    'Edit the research study (a batch of put, remove, order, publish, rebind, mergeThemes and confirm edits as JSON)',
    (content, edits) => buildResearchEdit(content, edits as ResearchEdit[]),
  ),
  // Removing an observation and writing another one in its place is judged on one batch as a whole.
  checkRequest: (requests) =>
    requests.filter((r) => r?.id === RESEARCH_EDITS).length > 1
      ? [`one proposal may hold one ${RESEARCH_EDITS} operation; put every edit in its batch`]
      : [],
  checkChange: researchTransitionProblems,
  review: researchProposalDiff,
  conformance: {
    content: conformanceSample,
    operationsFor: (content) => example(content, []).operations,
    outside: {
      exempt: 'Research offers no content.patch; every change goes through research.edits',
    },
    example,
  },
};
