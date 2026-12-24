import { useEditorInput, useEditorWorkspace } from '@editor-platform/editor-ui';
import type { EditorWorkspaceProps } from '@editor-platform/editor-ui';
import type { EditorCommand, EditorInputs } from '@editor-platform/editor-core';
import {
  addressOf,
  evidenceReader,
  findingReader,
  moveAddress,
  resolveAddress,
  sameAddress,
  stageResearchEdits,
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
import { Owned, SurfaceContext } from './context';
import type {
  Edits,
  Destination,
  InputOwner,
  Outcome,
  PendingInput,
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
import { QuestionDetails, QuestionnaireView, shownQuestionSet } from './views/questionnaire';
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

export function ResearchSurface(props: ResearchSurfaceProps) {
  const { content, inputs, readOnly = false } = props;
  const view = useEditorWorkspace<ResearchView>('questionnaire', props, inputs, {
    pointerSelector: '[draggable="true"]',
  });
  const [selected, setSelected] = useState<ResearchTarget>();
  const [cell, setCell] = useState<{ participantId: string; themeId: string }>();
  const [others, setShown] = useState<ShownItems>({});
  // The questionnaires shown so far, newest last. When an Undo takes the shown one away, the one
  // before it returns.
  const [sheets, setSheets] = useState<string[]>([]);
  const addSheets = (...ids: string[]) =>
    setSheets((seen) => [...seen.filter((id) => !ids.includes(id)), ...ids]);
  const shown: ShownItems = {
    ...others,
    questionSet: sheets.filter((id) => content.questionSets.some((s) => s.id === id)).at(-1),
  };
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

  // A selection that no longer exists is dropped for good: it neither moves to something else nor
  // returns when a Redo or an outside change brings its ID back, also for something of another kind.
  const known = useMemo(() => selected && addressOf(content, selected), [content, selected]);
  if (selected && !known) setSelected(undefined);
  const target = known && selected;
  if (
    cell &&
    !(
      addressOf(content, { kind: 'participants', id: cell.participantId }) &&
      addressOf(content, { kind: 'themes', id: cell.themeId })
    )
  )
    setCell(undefined);
  const trace = useMemo(
    () => ({ evidence: evidenceReader(content), findings: findingReader(content) }),
    [content],
  );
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
  // Everything typed but not confirmed. A field is confirmed alone when it is left, and together
  // with all others, as one edit or not at all, before a save, Undo or another view.
  const pending = useRef(new Set<PendingInput>());
  const held = useRef<PendingInput>(undefined);
  const committing = useRef(false);
  const moving = useRef(false);
  // A field that is left by a press is confirmed as the press ends, just before the click. Earlier
  // it could move the button away from under the pointer, and the click would be lost.
  const pressing = useRef(false);
  const left = useRef<PendingInput[]>([]);
  const endPress = useRef(() => {});
  endPress.current = () => {
    pressing.current = false;
    for (const input of left.current.splice(0)) if (pending.current.has(input)) settleField(input);
  };
  useEffect(() => {
    const end = (event: Event) => {
      // A field also sends blur as it is left, which is the start of a press.
      if (event.type === 'blur' && event.target !== window) return;
      endPress.current();
    };
    // Not every press has a mouseup: a drag ends with drop or dragend.
    const ends = ['mouseup', 'drop', 'dragend', 'contextmenu', 'keydown', 'blur'] as const;
    for (const type of ends) window.addEventListener(type, end, true);
    return () => {
      for (const type of ends) window.removeEventListener(type, end, true);
    };
  }, []);
  // Why the view still waits after Escape gave up only one of several refused texts.
  const [stillHeld, setStillHeld] = useState('');
  const registry = useRef(inputs);
  registry.current = inputs;
  const changed = () => registry.current.changed();
  const waiting = () => [...pending.current].filter((input) => input.read().waiting);
  type Refusal = { input: PendingInput; reason: string };
  /** Check them as one edit: only the result has to be valid, not the way to it. */
  const check = (list: PendingInput[]): { prepared?: PreparedResearchEdit } | Refusal => {
    const units = new Map<unknown, PendingInput[]>();
    for (const input of list) {
      const key = input.together ?? input;
      units.set(key, [...(units.get(key) ?? []), input]);
    }
    const edits: ResearchEdit[] = [];
    const steps: { input: PendingInput; end: number }[] = [];
    let base = latest.current;
    for (const unit of units.values()) {
      for (const input of unit)
        try {
          const own = input.edits(base);
          if ('reason' in own) return { input, reason: own.reason };
          base = stageResearchEdits(base, own).after;
          edits.push(...own);
        } catch (error) {
          return { input, ...refused(error) };
        }
      steps.push({ input: unit[0]!, end: edits.length });
    }
    if (!edits.length) return {};
    const prepared = prepare(edits);
    if (!('reason' in prepared)) return { prepared };
    // Find the unit that spoils it by halves, since every try checks the whole study.
    let { reason } = prepared;
    let [passes, fails] = [0, steps.length];
    while (fails - passes > 1) {
      const middle = (passes + fails) >> 1;
      const part = prepare(edits.slice(0, steps[middle - 1]!.end));
      if ('reason' in part) [fails, reason] = [middle, part.reason];
      else passes = middle;
    }
    return { input: steps[fails - 1]!.input, reason };
  };
  const refuse = ({ input, reason }: Refusal) => {
    held.current = input;
    input.refuse(reason);
  };
  const confirm = (list: PendingInput[], prepared: PreparedResearchEdit | undefined): boolean => {
    const { ok } = prepared ? commit(prepared, list) : { ok: true };
    if (ok) for (const input of list) input.confirmed();
    else held.current = list[0];
    return ok;
  };
  const settle = (list: PendingInput[]): boolean => {
    const result = check(list);
    if (!('reason' in result)) return confirm(list, result.prepared);
    refuse(result);
    return false;
  };
  /** Confirm one field, with the waiting ones that belong together with it, or none of them. */
  const settleField = (input: PendingInput) => {
    if (!input.read().waiting) return;
    const unit = waiting().filter(
      (other) => other === input || (input.together && other.together === input.together),
    );
    const result = check(unit);
    if (!('reason' in result)) return void confirm(unit, result.prepared);
    const { input: other, reason } = result;
    refuse({ input, reason: other === input ? reason : `${other.label}: ${reason}` });
  };
  /** Moving the focus to a refusal is not leaving a field: what was typed there still waits. */
  const focusOn = (input: PendingInput | undefined) => {
    const node = input?.element();
    for (let up = node?.closest('details'); up; up = up.parentElement?.closest('details'))
      up.open = true;
    moving.current = true;
    try {
      const inner = ':is(input, textarea, button):not(:disabled)';
      (node?.matches(inner) ? node : node?.querySelector<HTMLElement>(inner))?.focus();
    } finally {
      moving.current = false;
    }
  };
  useEditorInput(
    {
      get label() {
        return held.current?.label ?? '入力';
      },
      read: () => {
        const states = [...pending.current].map((input) => input.read());
        return {
          dirty: !committing.current && states.some((s) => s.waiting),
          composing: states.some((s) => s.composing),
        };
      },
      prepare: () => {
        setStillHeld('');
        const list = waiting();
        const result = check(list);
        if (!('reason' in result)) return () => confirm(list, result.prepared);
        refuse(result);
        throw new Error(result.reason);
      },
      focus: () => {
        const composing = [...pending.current].find((input) => input.read().composing);
        if (composing) held.current = composing;
        focusOn(held.current);
      },
    },
    inputs,
  );
  /** Text is never thrown away: what holds it stays until the text is confirmed or cancelled. */
  const holds = (within: (input: PendingInput) => boolean) => {
    if (settle(waiting().filter(within))) return false;
    focusOn(held.current);
    return true;
  };
  const inDetails = (input: PendingInput) => input.owners.some((owner) => owner.details);
  const commit = (
    prepared: PreparedResearchEdit,
    confirmed: readonly PendingInput[] = [],
  ): Outcome => {
    // Whatever the edit does, by removal, by another format or by a new ID: if it takes away what a
    // field belongs to, the text there is confirmed or cancelled first.
    const lost = waiting().find(
      (input) =>
        !confirmed.includes(input) && input.owners.some((owner) => !owner.exists(prepared.after)),
    );
    if (lost) {
      focusOn(lost);
      const reason = `${lost.label}の入力を確定するか、Escで取り消してください`;
      return { ok: false, reason };
    }
    committing.current = true;
    try {
      if (!props.execute(prepared.command)) return { ok: false, reason: '' };
    } finally {
      committing.current = false;
    }
    const before = latest.current;
    latest.current = prepared.after;
    // A new version must not replace the one on screen, which was shown only as the last one.
    const sheet =
      view.displayed === 'questionnaire'
        ? shownQuestionSet(content.questionSets, shown.questionSet)?.id
        : undefined;
    setSelected((element) => {
      const from = element && addressOf(before, element);
      const to = from && moveAddress(from, prepared.moves);
      return to === from ? element : to && resolveAddress(prepared.after, to);
    });
    if (sheet !== undefined)
      addSheets(...new Set([sheet, moveAddress({ elementId: sheet }, prepared.moves).elementId]));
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
  /**
   * The one way to show other items, to select another element, or both. Everything that would be
   * replaced is asked first, so either all of it changes or nothing does.
   */
  const go = (to: Destination, leaves = false): boolean => {
    // Selecting inside an item also settles on it: an Undo that brings a deleted one back does not
    // put that one beside the details of this one.
    // Evidence is listed in other views too, where it leaves the record of the interviews as it is.
    const settles = to.select && (to.select.kind !== 'evidence' || view.displayed === 'interview');
    const within = settles ? contain(to.select!) : {};
    const items = { ...within, ...to.show };
    const replaced = ({ shows = {} }: InputOwner) =>
      Object.entries(shows).some(([name, id]) => {
        const next = items[name as keyof ShownItems];
        return next !== undefined && next !== id;
      });
    const selects = 'select' in to;
    if (holds((input) => leaves || (selects && inDetails(input)) || input.owners.some(replaced)))
      return false;
    const { questionSet, ...rest } = items;
    if (questionSet !== undefined) addSheets(questionSet);
    setShown((s) => ({ ...s, ...rest }));
    if (selects) {
      setCell(undefined);
      setSelected(to.select);
    }
    return true;
  };
  const select = (to: ResearchTarget | undefined) => go({ select: to });
  const context: ResearchContext = {
    content,
    trace,
    readOnly,
    prepare,
    commit,
    register: (input) => {
      pending.current.add(input);
      return () => {
        pending.current.delete(input);
        changed();
      };
    },
    changed,
    settle: settleField,
    leave: (input) => {
      if (moving.current) return;
      if (pressing.current) left.current.push(input);
      else settleField(input);
    },
    run: (edits) => {
      const prepared = prepare(edits);
      return 'reason' in prepared ? { ok: false, reason: prepared.reason } : commit(prepared);
    },
    selected: known,
    isSelected: (to) => {
      const at = known && addressOf(content, to);
      return !!at && sameAddress(at, known);
    },
    select,
    shown,
    go,
    open: (to) => {
      const leaves = homes[to.kind] !== view.displayed;
      if (!go({ show: contain(to), select: to }, leaves)) return;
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
      view.request(homes[to.kind]);
      reveal();
    },
    download: props.onDownload,
  };
  /**
   * A refused text keeps the view. Going on with other work gives up the switch, which would
   * otherwise be tried again, and take the focus, with every key.
   */
  const stay = (event: Event) => {
    const composing = 'isComposing' in event && event.isComposing;
    if (view.pending && !composing && !inputs.getSnapshot().composing) view.request(view.displayed);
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
          if (select(undefined)) setCell(value);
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
      <div
        className="research"
        {...view.events}
        onPointerDownCapture={(event) => {
          view.events.onPointerDownCapture(event);
          stay(event.nativeEvent);
        }}
        onMouseDownCapture={(event) => {
          // A list opens as it is pressed. The field before it is confirmed now, before the choice.
          pressing.current = !(event.target instanceof HTMLSelectElement);
        }}
        onInputCapture={(event) => stay(event.nativeEvent)}
        onKeyDownCapture={(event) => {
          if (event.key !== 'Escape') stay(event.nativeEvent);
        }}
        onKeyUp={(event) => {
          // After Escape gives up a refused text, the others are confirmed and the view follows.
          if (event.key !== 'Escape' || !view.pending) return;
          const list = waiting();
          const result = check(list);
          if (!('reason' in result)) return void confirm(list, result.prepared);
          refuse(result);
          setStillHeld(`${result.input.label}: ${result.reason}`);
          focusOn(result.input);
        }}
      >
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
                {view.pending && (stillHeld || view.reason) && (
                  <p role="status" className="research-warning">
                    {stillHeld || view.reason}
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
              <Owned details by={(c) => !target || !!addressOf(c, target)}>
                <Details
                  key={
                    known ? `${known.pageId ?? ''} ${known.elementId}` : JSON.stringify(cell ?? '')
                  }
                  target={target}
                  cell={view.displayed === 'matrix' ? cell : undefined}
                  conditions={conditions}
                />
              </Owned>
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
