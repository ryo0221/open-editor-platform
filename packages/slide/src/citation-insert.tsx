/**
 * Inserting a cross-artifact citation into a deck (stage O2d-3): the person picks a saved source
 * and one of its targets the Host lists; the Host issues a handle bound to this deck's editing
 * generation; the citation object is then placed through the checked destination adapter. A
 * handle whose insert does not land is discarded at once, so nothing is left behind.
 */
import { useEffect, useRef, useState } from 'react';
import { newId } from '@editor-platform/artifact-core';
import { checkedCitationDestination } from '@editor-platform/artifact-references/citations';
import type { EditorCommand } from '@editor-platform/editor-core';
import type { CitationPlace, CitationTargetRef } from '@editor-platform/extension-contract';
import {
  createSlideCitationDestination,
  newSlideCitationObjectId,
  slideCitationAccepts,
  slideCitationOperations,
  slideCitationPlace,
} from './citations';
import type { SlideCitationConnection } from './citation-capture';
import { isDeck, type SlideContent } from './model';

/** A saved artifact the Host lets this deck cite. */
export interface SlideCitationSourceChoice {
  artifactId: string;
  label: string;
}
/** One target of the source's latest saved version, as the source Editor lists it. */
export interface SlideCitationChoice {
  label: string;
  usage: 'display' | 'value';
  target: CitationTargetRef;
}
export interface SlideCitationIssue {
  sourceArtifactId: string;
  choice: SlideCitationChoice;
  citationId: string;
  place: CitationPlace;
  /** The editing generation the deck was at when the person asked. */
  generation: number;
}
export type SlideCitationIssued =
  | { ok: true; handle: string; operationId: string }
  | { ok: false; reason: string };
/** What the Host gives the surface to insert citations. */
export interface SlideCitationInserter {
  sources(): readonly SlideCitationSourceChoice[];
  targets(sourceArtifactId: string, signal: AbortSignal): Promise<readonly SlideCitationChoice[]>;
  issue(request: SlideCitationIssue, signal: AbortSignal): Promise<SlideCitationIssued>;
  /** The insert did not land: the candidate handle is dropped. */
  discard(operationId: string): Promise<void>;
}

const destination = () =>
  checkedCitationDestination(createSlideCitationDestination(), {
    accepts: slideCitationAccepts,
    operations: slideCitationOperations,
    validate: isDeck,
  });

const REASONS: Record<string, string> = {
  conflict: '引用の発行中にデッキが変わりました。もう一度挿入してください。',
  unavailable: '引用元を読めません。保存した版と権限を確認してください。',
  capability: 'この組み合わせはこのデッキに引用できません。',
  'too-large': '引用元の投影が大きすぎます。',
};

/**
 * Issues a handle and places the citation object on the page. Throws with a reason a person can
 * read; the handle is discarded when the object is not placed.
 */
export async function placeSlideCitation(options: {
  slideId: string;
  sourceArtifactId: string;
  choice: SlideCitationChoice;
  connection: SlideCitationConnection & { inserter: SlideCitationInserter };
  /** The deck as it is now (read again after the handle is issued). */
  content: () => SlideContent;
  apply: (command: EditorCommand<SlideContent>) => boolean;
  signal: AbortSignal;
}): Promise<string> {
  const { connection, choice } = options;
  const version = connection.version();
  if (version.kind !== 'editing') throw new Error('保存した版には引用を挿入できません。');
  const objectId = newSlideCitationObjectId();
  const place = slideCitationPlace(
    options.slideId,
    objectId,
    choice.usage === 'display' ? 'object' : 'inline',
  );
  const adapter = destination();
  const problems = adapter.checkPlace(options.content(), place);
  if (problems.length) throw new Error(`ここには引用を置けません（${problems[0]}）。`);
  const citationId = newId('citation');
  const issued = await connection.inserter.issue(
    {
      sourceArtifactId: options.sourceArtifactId,
      choice,
      citationId,
      place,
      generation: version.generation,
    },
    options.signal,
  );
  if (!issued.ok)
    throw new Error(REASONS[issued.reason] ?? `引用を発行できません（${issued.reason}）。`);
  let placed = false;
  try {
    options.signal.throwIfAborted();
    const latest = connection.version();
    if (latest.kind !== 'editing' || latest.generation !== version.generation)
      throw new Error(REASONS.conflict);
    const command = adapter.insert(options.content(), place, {
      citationId,
      handle: issued.handle,
    });
    placed = options.apply(command);
    if (!placed) throw new Error('引用を確定できませんでした。状態を確認してください。');
    return objectId;
  } finally {
    if (!placed) await connection.inserter.discard(issued.operationId).catch(() => undefined);
  }
}

/** The toolbar row that inserts a citation on the current page. */
export function SlideCitationInsertTools({
  connection,
  slideId,
  content,
  apply,
  onPlaced,
}: {
  connection: SlideCitationConnection & { inserter: SlideCitationInserter };
  slideId: string | undefined;
  content: () => SlideContent;
  apply: (command: EditorCommand<SlideContent>) => boolean;
  onPlaced: (objectId: string, slideId: string) => void;
}) {
  const sources = connection.inserter.sources();
  const [source, setSource] = useState('');
  const [choices, setChoices] = useState<readonly SlideCitationChoice[]>([]);
  const [choice, setChoice] = useState(-1);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const running = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => running.current?.abort(), []);
  useEffect(() => {
    setChoices([]);
    setChoice(-1);
    if (!source) return;
    const controller = new AbortController();
    connection.inserter.targets(source, controller.signal).then(
      (list) => !controller.signal.aborted && setChoices(list),
      (e: unknown) => !controller.signal.aborted && setMessage((e as Error).message),
    );
    return () => controller.abort();
  }, [source, connection]);
  if (!sources.length) return null;
  const insert = async () => {
    const picked = choices[choice];
    if (!slideId || !picked) return;
    running.current?.abort();
    const controller = new AbortController();
    running.current = controller;
    setBusy(true);
    setMessage('');
    try {
      const objectId = await placeSlideCitation({
        slideId,
        sourceArtifactId: source,
        choice: picked,
        connection,
        content,
        apply,
        signal: controller.signal,
      });
      onPlaced(objectId, slideId);
      setMessage('引用を挿入しました。');
    } catch (e) {
      if (!controller.signal.aborted) setMessage((e as Error).message);
    } finally {
      if (running.current === controller) setBusy(false);
    }
  };
  return (
    <div className="slide-citation-insert" role="group" aria-label="成果物から引用">
      <select
        aria-label="引用元"
        value={source}
        onChange={(e) => setSource(e.target.value)}
        disabled={busy}
      >
        <option value="">引用元を選ぶ…</option>
        {sources.map((s) => (
          <option key={s.artifactId} value={s.artifactId}>
            {s.label}
          </option>
        ))}
      </select>
      <select
        aria-label="引用する対象"
        value={choice}
        onChange={(e) => setChoice(Number(e.target.value))}
        disabled={busy || !choices.length}
      >
        <option value={-1}>対象を選ぶ…</option>
        {choices.map((c, i) => (
          <option key={i} value={i}>
            {c.label}
          </option>
        ))}
      </select>
      <button type="button" onClick={() => void insert()} disabled={busy || !slideId || choice < 0}>
        成果物を引用
      </button>
      {message && <span role="status">{message}</span>}
    </div>
  );
}
