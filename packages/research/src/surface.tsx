import { useEditorWorkspace } from '@editor-platform/editor-ui';
import type { EditorWorkspaceProps } from '@editor-platform/editor-ui';
import type { EditorCommand, EditorInputs } from '@editor-platform/editor-core';
import {
  addressOf,
  moveAddress,
  resolveAddress,
  sameAddress,
} from '@editor-platform/research-core';
import type {
  AggregateConditions,
  AttributeFilter,
  PreparedResearchEdit,
  ResearchAddress,
  ResearchContent,
  ResearchEdit,
  ResearchTarget,
} from '@editor-platform/research-core';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { SurfaceContext } from './context';
import type {
  Edits,
  Outcome,
  Prepared,
  ResearchContext,
  ResearchView,
  ShownItems,
} from './context';
import { AffinityView, FindingDetails, ThemeDetails } from './views/affinity';
import { AnswerDetails, DashboardView, NamedViewDetails, ResponseDetails } from './views/dashboard';
import {
  EvidenceDetails,
  InterviewDetails,
  InterviewView,
  ParticipantDetails,
  SegmentDetails,
} from './views/interview';
import { EntryDetails, JourneyView, StageDetails } from './views/journey';
import { CellDetails, MatrixView } from './views/matrix';
import { ClaimDetails, PersonaView } from './views/persona';
import { ActionDetails, PriorityView } from './views/priority';
import { QuestionDetails, QuestionnaireView } from './views/questionnaire';
import './styles.css';

export type { ResearchView } from './context';
export const researchViews: readonly { id: ResearchView; label: string; about: string }[] = [
  {
    id: 'questionnaire',
    label: '質問票',
    about: '調査の目的と質問を決めます。確定した版に回答が結び付きます。',
  },
  { id: 'interview', label: 'インタビュー', about: '記録の原文から、分析に使う根拠を作ります。' },
  {
    id: 'affinity',
    label: 'アフィニティマップ',
    about: '根拠をテーマに分け、支持と反証から発見をまとめます。',
  },
  {
    id: 'matrix',
    label: '分析マトリクス',
    about: '参加者ごとに、テーマへの支持・反証・言及なしを見分けます。',
  },
  {
    id: 'dashboard',
    label: '集計ダッシュボード',
    about: '質問の版・対象・分母をそろえて回答を数えます。',
  },
  {
    id: 'journey',
    label: 'ジャーニーマップ',
    about: '体験の流れに沿って、観察と推定を分けて並べます。',
  },
  { id: 'persona', label: 'ペルソナ', about: '根拠のある仮説として、利用者の像をまとめます。' },
  { id: 'priority', label: '施策優先順位', about: '発見につながる施策を、影響と工数で比べます。' },
];

/** The view where each kind of element is read and edited. */
const homes: Record<ResearchTarget['kind'], ResearchView> = {
  questionSets: 'questionnaire',
  question: 'questionnaire',
  hypothesis: 'questionnaire',
  participants: 'interview',
  interviews: 'interview',
  transcripts: 'interview',
  segment: 'interview',
  evidence: 'interview',
  codes: 'interview',
  themes: 'affinity',
  placements: 'affinity',
  findings: 'affinity',
  responses: 'dashboard',
  answer: 'dashboard',
  exclusions: 'dashboard',
  namedViews: 'dashboard',
  journeys: 'journey',
  stage: 'journey',
  entry: 'journey',
  personas: 'persona',
  claim: 'persona',
  actions: 'priority',
  measure: 'priority',
};

export interface ResearchSurfaceProps extends EditorWorkspaceProps<ResearchView> {
  content: ResearchContent;
  inputs: EditorInputs;
  readOnly?: boolean;
  /** Prepare with `prepareResearchEdit` on the content shown, or say why it is refused. */
  prepareEdit(edits: ResearchEdit[]): PreparedResearchEdit | { reason: string };
  /** Run a prepared command as it is. The Host shows why it refuses one, such as a stale one. */
  execute(command: EditorCommand<ResearchContent>): boolean;
  onSelection?(addresses: ResearchAddress[]): void;
  /** Without it the CSV exports are not offered. */
  onDownload?(fileName: string, text: string): void;
}

/** The fields confirmed by one flush, as one edit. */
interface Batch {
  fields: Set<object>;
  edits: ResearchEdit[];
  prepared: PreparedResearchEdit;
  outcome?: Outcome;
}

export function ResearchSurface(props: ResearchSurfaceProps) {
  const { content, inputs, readOnly = false } = props;
  const view = useEditorWorkspace<ResearchView>('questionnaire', props, inputs, {
    pointerSelector: '[draggable="true"]',
  });
  const [selected, setSelected] = useState<ResearchAddress>();
  const [cell, setCell] = useState<{ participantId: string; themeId: string }>();
  const [shown, setShown] = useState<ShownItems>({});
  const [filters, setFilters] = useState<AttributeFilter[]>([]);
  const [conditions, setConditions] = useState<AggregateConditions>();
  // The newest content, also between an edit and the render that follows it.
  const latest = useRef(content);
  latest.current = content;
  const main = useRef<HTMLDivElement>(null);
  const details = useRef<HTMLElement>(null);
  const [revealed, setRevealed] = useState(0);
  const revealing = useRef(false);
  const lastView = useRef(view.displayed);
  const reveal = () => {
    revealing.current = true;
    setRevealed((n) => n + 1);
  };

  // A selection that no longer exists is dropped, never attached to something else.
  const target = useMemo(() => selected && resolveAddress(content, selected), [content, selected]);
  const known = target && selected;
  const notify = useRef(props.onSelection);
  notify.current = props.onSelection;
  const [elementId, pageId] = [known?.elementId, known?.pageId];
  useEffect(() => {
    notify.current?.(
      elementId === undefined ? [] : [pageId === undefined ? { elementId } : { elementId, pageId }],
    );
  }, [elementId, pageId]);
  // A new view starts at its top, except that following a link shows the element it opened.
  const arrived = view.displayed === view.requested;
  useEffect(() => {
    const top = main.current!;
    if (!revealing.current || !arrived) {
      if (lastView.current !== view.displayed) top.scrollTop = top.parentElement!.scrollTop = 0;
      lastView.current = view.displayed;
      return;
    }
    revealing.current = false;
    lastView.current = view.displayed;
    const current = top.querySelector<HTMLElement>('[aria-current="true"],[aria-pressed="true"]');
    if (!current) top.scrollIntoView({ block: 'start' });
    current?.closest('details')?.setAttribute('open', '');
    current?.scrollIntoView({ block: 'nearest' });
    current?.focus({ preventScroll: true });
  }, [revealed, view.displayed, arrived]);

  const editsOn = (base: ResearchContent, edits: Edits) =>
    typeof edits === 'function' ? edits(base) : edits;
  const refused = (error: unknown) => ({
    reason: error instanceof Error ? error.message : String(error),
  });
  const prepare = (edits: Edits) => {
    try {
      return props.prepareEdit(editsOn(latest.current, edits));
    } catch (error) {
      return refused(error);
    }
  };
  const batch = useRef<Batch>(undefined);
  const join: ResearchContext['join'] = (field, edits) => {
    const before = batch.current?.fields.has(field) ? undefined : batch.current;
    batch.current = undefined;
    let prepared: Prepared;
    let all: ResearchEdit[];
    try {
      const base = before?.prepared.after ?? latest.current;
      all = [...(before?.edits ?? []), ...editsOn(base, edits)];
      prepared = props.prepareEdit(all);
    } catch (error) {
      return refused(error);
    }
    if ('reason' in prepared) return prepared;
    const own: Batch = before ?? { fields: new Set(), edits: all, prepared };
    own.fields.add(field);
    Object.assign(own, { edits: all, prepared });
    batch.current = own;
    // A flush is synchronous. What it prepared is not kept for the next one.
    queueMicrotask(() => {
      if (batch.current === own) batch.current = undefined;
    });
    return () => (own.outcome ??= commit(own.prepared));
  };
  const commit = (prepared: PreparedResearchEdit): Outcome => {
    if (!props.execute(prepared.command)) return { ok: false, reason: '' };
    latest.current = prepared.after;
    setSelected((at) => at && moveAddress(at, prepared.moves));
    setShown((items) => {
      const move = (id: string | undefined) =>
        id === undefined ? id : moveAddress({ elementId: id }, prepared.moves).elementId;
      return { ...items, questionSet: move(items.questionSet) };
    });
    return { ok: true };
  };
  /** Bring the container of an element into its view. */
  const contain = (to: ResearchTarget): ShownItems => {
    const c = latest.current;
    const transcriptOf = (id: string): ShownItems => {
      const transcript = c.transcripts.find((t) => t.id === id);
      return { interview: transcript?.interviewId, transcript: id };
    };
    if (to.kind === 'segment') return transcriptOf(to.parentId);
    if (to.kind === 'transcripts') return transcriptOf(to.id);
    if (to.kind === 'evidence') {
      const source = c.evidence.find((e) => e.id === to.id)?.source;
      return source?.kind === 'segment' ? transcriptOf(source.transcriptId) : {};
    }
    if (to.kind === 'interviews') return { interview: to.id, transcript: undefined };
    if (to.kind === 'question') return { questionSet: to.parentId };
    if (to.kind === 'questionSets') return { questionSet: to.id };
    if (to.kind === 'stage' || to.kind === 'entry') return { journey: to.parentId };
    if (to.kind === 'journeys') return { journey: to.id };
    if (to.kind === 'claim') return { persona: to.parentId };
    return to.kind === 'personas' ? { persona: to.id } : {};
  };
  /** Unfinished or refused text is not thrown away: what holds it stays until it is settled. */
  const holds = (root: Element | null | undefined = details.current) => {
    const field = root?.querySelector<HTMLElement>(
      '[aria-invalid="true"], [data-unfinished] :is(input, textarea, button):not(:disabled)',
    );
    field?.focus();
    return !!field;
  };
  /** Show other items, unless one that they replace still holds text. */
  const show = (items: ShownItems): boolean => {
    for (const box of main.current?.querySelectorAll<HTMLElement>('[data-shown]') ?? []) {
      const [name, id] = box.dataset.shown!.split(' ') as [keyof ShownItems, string];
      if (items[name] !== undefined && items[name] !== id && holds(box)) return false;
    }
    setShown((s) => ({ ...s, ...items }));
    return true;
  };
  const select = (to: ResearchTarget | undefined) => {
    if (holds()) return;
    setCell(undefined);
    setSelected(to && addressOf(latest.current, to));
  };
  const context: ResearchContext = {
    content,
    readOnly,
    inputs,
    prepare,
    commit,
    join,
    run: (edits) => {
      const prepared = prepare(edits);
      return 'reason' in prepared ? { ok: false, reason: prepared.reason } : commit(prepared);
    },
    selected: known,
    isSelected: (to) => {
      const at = known && addressOf(content, to);
      return !!at && sameAddress(at, known) && target!.kind === to.kind;
    },
    select,
    shown,
    show,
    open: (to) => {
      if (holds() || !show(contain(to))) return;
      if (to.kind === 'answer') {
        const response = content.responses.find((r) => r.id === to.parentId);
        const question = content.questionSets
          .find((s) => s.id === response?.questionSetId)
          ?.questions.find((q) => q.id === to.id);
        if (response && question)
          setConditions({
            lineageId: question.lineageId,
            questionSetIds: [response.questionSetId],
            filters: [],
            base: 'valid',
          });
      }
      select(to);
      view.request(homes[to.kind]);
      reveal();
    },
    download: props.onDownload,
  };
  const current = researchViews.find((v) => v.id === view.displayed)!;
  const screens: Record<ResearchView, () => ReactNode> = {
    questionnaire: () => <QuestionnaireView />,
    interview: () => <InterviewView />,
    affinity: () => <AffinityView />,
    matrix: () => (
      <MatrixView
        filters={filters}
        onFilters={setFilters}
        cell={cell}
        onCell={(value) => {
          if (holds()) return;
          select(undefined);
          setCell(value);
        }}
      />
    ),
    dashboard: () => <DashboardView conditions={conditions} onConditions={setConditions} />,
    journey: () => <JourneyView />,
    persona: () => <PersonaView />,
    priority: () => <PriorityView />,
  };
  return (
    <SurfaceContext.Provider value={context}>
      <div className="research" {...view.events}>
        <div className="research-frame">
          <nav className="research-nav" aria-label="調査のビュー">
            <label className="research-view-select">
              <span>ビュー</span>
              <select
                value={view.requested}
                onChange={(event) => view.request(event.currentTarget.value as ResearchView)}
              >
                {researchViews.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.label}
                  </option>
                ))}
              </select>
            </label>
            <ul>
              {researchViews.map((v) => (
                <li key={v.id}>
                  <button
                    type="button"
                    aria-current={v.id === view.displayed ? 'page' : undefined}
                    onClick={() => view.request(v.id)}
                  >
                    {v.label}
                  </button>
                </li>
              ))}
            </ul>
            <p className="research-note">
              参加者 {content.participants.length}名・インタビュー {content.interviews.length}
              件・回答票 {content.responses.length}件
            </p>
          </nav>
          <div className="research-body">
            <div className="research-main" ref={main}>
              <header className="research-heading">
                <h2>{current.label}</h2>
                <p>{current.about}</p>
                {view.pending && view.reason && (
                  <p role="status" className="research-warning">
                    {view.reason}
                  </p>
                )}
                {readOnly && <p className="research-note">閲覧専用です。編集はできません。</p>}
              </header>
              {screens[view.displayed]()}
              {(known || (view.displayed === 'matrix' && cell)) && (
                <button
                  type="button"
                  className="research-primary research-jump"
                  onClick={() => {
                    details.current?.scrollIntoView({ block: 'start' });
                    details.current?.focus({ preventScroll: true });
                  }}
                >
                  選んだ項目の詳細へ
                </button>
              )}
            </div>
            <aside className="research-details" aria-label="詳細と根拠" ref={details} tabIndex={-1}>
              <p className="research-kicker">詳細 / 根拠</p>
              <button type="button" className="research-link research-back" onClick={reveal}>
                ビューに戻る
              </button>
              {/* A new element gets new fields, so no draft moves from one to another. */}
              <Details
                key={
                  known ? `${known.pageId ?? ''} ${known.elementId}` : JSON.stringify(cell ?? '')
                }
                target={target}
                cell={view.displayed === 'matrix' ? cell : undefined}
                conditions={conditions}
              />
            </aside>
          </div>
        </div>
      </div>
    </SurfaceContext.Provider>
  );
}

function Details({
  target,
  cell,
  conditions,
}: {
  target: ResearchTarget | undefined;
  cell: { participantId: string; themeId: string } | undefined;
  conditions: AggregateConditions | undefined;
}) {
  if (cell) return <CellDetails {...cell} />;
  switch (target?.kind) {
    case 'question':
      return <QuestionDetails setId={target.parentId} questionId={target.id} />;
    case 'participants':
      return <ParticipantDetails id={target.id} />;
    case 'interviews':
      return <InterviewDetails id={target.id} />;
    case 'segment':
      return <SegmentDetails transcriptId={target.parentId} id={target.id} />;
    case 'evidence':
      return <EvidenceDetails id={target.id} />;
    case 'themes':
      return <ThemeDetails id={target.id} />;
    case 'findings':
      return <FindingDetails id={target.id} />;
    case 'responses':
      return <ResponseDetails id={target.id} />;
    case 'answer':
      return <AnswerDetails responseId={target.parentId} questionId={target.id} />;
    case 'namedViews':
      return <NamedViewDetails id={target.id} conditions={conditions} />;
    case 'stage':
      return <StageDetails journeyId={target.parentId} id={target.id} />;
    case 'entry':
      return <EntryDetails journeyId={target.parentId} id={target.id} />;
    case 'claim':
      return <ClaimDetails personaId={target.parentId} id={target.id} />;
    case 'actions':
      return <ActionDetails id={target.id} />;
    default:
      return (
        <p className="research-note">
          一覧や表の項目を選ぶと、内容の編集と根拠をここに表示します。
        </p>
      );
  }
}
