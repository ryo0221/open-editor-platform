/** The native model of a research study, schema 1. See docs/research/design.md §5.2. */
export interface ResearchContent {
  schemaVersion: 1;
  study: Study;
  questionSets: QuestionSet[];
  participants: Participant[];
  responses: Response[];
  exclusions: Exclusion[];
  interviews: Interview[];
  transcripts: Transcript[];
  evidence: Evidence[];
  codes: Code[];
  themes: Theme[];
  placements: Placement[];
  findings: Finding[];
  journeys: Journey[];
  personas: Persona[];
  actions: Action[];
  namedViews: NamedView[];
}
export interface Study {
  title: string;
  purpose: string;
  hypotheses: { id: string; text: string }[];
  attributes: { key: string; label: string }[];
}
export interface QuestionSet {
  id: string;
  label: string;
  state: 'draft' | 'published';
  supersedesId?: string;
  questions: Question[];
}
export type QuestionType = 'text' | 'single' | 'multi' | 'scale' | 'number';
export interface Question {
  id: string;
  /** Questions that ask the same thing across the versions of one questionnaire. */
  lineageId: string;
  /** Hash of the compared wordings, written only by `confirmSameMeaning`. */
  sameMeaning?: string;
  text: string;
  required: boolean;
  hypothesisIds: string[];
  type: QuestionType;
  options?: { id: string; label: string }[];
  scale?: { min: number; max: number; minLabel?: string; maxLabel?: string };
  range?: { min?: number; max?: number; unit?: string };
}
export interface Participant {
  id: string;
  pseudonym: string;
  attributes: Record<string, string>;
}
export interface Response {
  id: string;
  key: string;
  participantId: string;
  questionSetId: string;
  answers: Answer[];
}
export type MissingReason = 'skipped' | 'not-applicable' | 'unknown';
export type AnswerValue = string | number | string[];
export type Answer =
  | { questionId: string; value: AnswerValue; missing?: undefined }
  | { questionId: string; missing: MissingReason; value?: undefined };
export interface Exclusion {
  id: string;
  responseId: string;
  questionId: string;
  reason: string;
}
export interface Interview {
  id: string;
  key: string;
  participantId: string;
  questionSetId?: string;
  title: string;
}
export interface Transcript {
  id: string;
  interviewId: string;
  supersedesId?: string;
  segments: Segment[];
}
export interface Segment {
  id: string;
  speaker: 'participant' | 'interviewer';
  label: string;
  startMs?: number;
  endMs?: number;
  text: string;
}
export type EvidenceSource =
  | {
      kind: 'segment';
      transcriptId: string;
      segmentId: string;
      start: number;
      end: number;
      quote: string;
    }
  | {
      kind: 'answer';
      responseId: string;
      questionId: string;
      start: number;
      end: number;
      quote: string;
    };
export interface Evidence {
  id: string;
  codeIds: string[];
  note: string;
  /** The observation this evidence was rebound from, written only by `rebind`. */
  anchor?: string;
  source: EvidenceSource;
}
export interface Code {
  id: string;
  label: string;
}
export interface Theme {
  id: string;
  label: string;
  questionLineageIds: string[];
}
export type Stance = 'supports' | 'counters';
export interface Placement {
  id: string;
  evidenceId: string;
  themeId: string;
  stance: Stance;
}
export interface Finding {
  id: string;
  statement: string;
  qualification: string;
  themeIds: string[];
  supportIds: string[];
  counterIds: string[];
  viewIds: string[];
  claim: 'hypothesis' | 'supported';
  /** The meaning at the last confirmation, written only by `confirm`. */
  confirmed?: FindingBasis;
}
export interface FindingBasis {
  statement: string;
  qualification: string;
  claim: string;
  support: string;
  counter: string;
  quantitative: string;
}
export interface Journey {
  id: string;
  label: string;
  personaId?: string;
  stages: { id: string; label: string }[];
  entries: JourneyEntry[];
}
export type JourneyLane = 'action' | 'touchpoint' | 'emotion' | 'pain' | 'opportunity';
export interface JourneyEntry {
  id: string;
  stageId: string;
  lane: JourneyLane;
  text: string;
  note: string;
  emotion?: -2 | -1 | 0 | 1 | 2;
  basis: 'observed' | 'self-reported' | 'inferred';
  evidenceIds: string[];
}
export interface AttributeFilter {
  attribute: string;
  values: string[];
}
export type PersonaClaimKind = 'goal' | 'behavior' | 'need' | 'pain' | 'counterexample';
export interface Persona {
  id: string;
  name: string;
  criteria: AttributeFilter[];
  claims: { id: string; kind: PersonaClaimKind; text: string; evidenceIds: string[] }[];
  limitations: string;
}
export type Rating = 1 | 2 | 3 | 4 | 5;
export interface Measure {
  id: string;
  name: string;
  unit: string;
  baseline?: { value: number; basis: 'measured' | 'estimated' };
  target?: number;
}
export interface Action {
  id: string;
  title: string;
  findingIds: string[];
  impact?: Rating;
  effort?: Rating;
  confidence: 'low' | 'medium' | 'high' | 'unknown';
  rationale: string;
  state: 'idea' | 'planned' | 'testing' | 'done' | 'dropped';
  measures: Measure[];
}
export type CrossAxis =
  | { attribute: string; lineageId?: undefined }
  | { lineageId: string; attribute?: undefined };
export interface AggregateConditions {
  lineageId: string;
  questionSetIds: string[];
  filters: AttributeFilter[];
  crossBy?: CrossAxis;
  base: 'valid' | 'target';
}
export interface NamedView extends AggregateConditions {
  id: string;
  label: string;
}

/** Top-level collections in the order used by diffs, display units and messages. */
export const researchCollections = [
  'questionSets',
  'participants',
  'responses',
  'exclusions',
  'interviews',
  'transcripts',
  'evidence',
  'codes',
  'themes',
  'placements',
  'findings',
  'journeys',
  'personas',
  'actions',
  'namedViews',
] as const;
export type ResearchCollection = (typeof researchCollections)[number];
export type ResearchItem<C extends ResearchCollection = ResearchCollection> =
  ResearchContent[C][number];

export const collectionLabels: Record<ResearchCollection, string> = {
  questionSets: '質問票',
  participants: '参加者',
  responses: '回答票',
  exclusions: '除外',
  interviews: 'インタビュー',
  transcripts: '記録',
  evidence: '根拠',
  codes: 'コード',
  themes: 'テーマ',
  placements: '配置',
  findings: '発見',
  journeys: 'ジャーニー',
  personas: 'ペルソナ',
  actions: '施策',
  namedViews: '名前付き集計',
};

export function emptyResearchContent(title = '新しい調査'): ResearchContent {
  return {
    schemaVersion: 1,
    study: { title, purpose: '', hypotheses: [], attributes: [] },
    questionSets: [],
    participants: [],
    responses: [],
    exclusions: [],
    interviews: [],
    transcripts: [],
    evidence: [],
    codes: [],
    themes: [],
    placements: [],
    findings: [],
    journeys: [],
    personas: [],
    actions: [],
    namedViews: [],
  };
}

export interface ResearchProblem {
  /** The kind of element, as shown to people. */
  element: string;
  id: string;
  reason: string;
}
export const problemText = (problem: ResearchProblem) =>
  `${problem.element}${problem.id ? ` ${problem.id}` : ''}: ${problem.reason}`;

/** A refused edit, import or content. The message names the element, its ID and the reason. */
export class ResearchError extends Error {
  readonly problem: ResearchProblem;
  constructor(element: string, id: string, reason: string) {
    const problem = { element, id, reason };
    super(problemText(problem));
    this.name = 'ResearchError';
    this.problem = problem;
  }
}
