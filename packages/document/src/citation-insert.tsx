/**
 * Inserting a cross-artifact citation into a document (stage O2e-2): the person picks a saved
 * source and one of its targets the Host lists; the Host issues a handle bound to this document's
 * editing generation; the cited figure (after the current block) or cited value (at the caret)
 * is then placed through the checked destination adapter. A handle whose insert does not land is
 * discarded at once, so nothing is left behind.
 */
import { useEffect, useRef, useState } from 'react';
import { newId } from '@editor-platform/artifact-core';
import { checkedCitationDestination } from '@editor-platform/artifact-references/citations';
import {
  CITATION_ISSUE_REASONS,
  type CitationChoice,
  type CitationInserter,
} from '@editor-platform/artifact-references/citation-drawing';
import type { EditorCommand } from '@editor-platform/editor-core';
import {
  createDocumentCitationDestination,
  documentCitationAccepts,
  documentCitationOperations,
  documentFigurePlace,
  documentValuePlace,
  newDocumentCitationBlockId,
  newDocumentCitationInlineId,
  type DocumentCitationPosition,
} from './citations';
import type { DocumentCitationConnection } from './citation-capture';
import { isDocument, type DocumentContent } from './model';

export type DocumentCitationInserter = CitationInserter;
/** Where the person is: the current block, and the caret's plain-text offset in it. */
export interface DocumentCitationCaret {
  blockId?: string;
  textOffset?: number;
  /** Cited values right before the caret at that offset (they stay before the new one). */
  valuesBefore?: number;
  /** The current block is a paragraph or heading (a value can go into it). */
  inText: boolean;
}

/**
 * Issues a handle and places the citation. Throws with a reason a person can read; the handle is
 * discarded when the citation is not placed. Returns the new block or inline ID.
 */
export async function placeDocumentCitation(options: {
  caret: DocumentCitationCaret;
  sourceArtifactId: string;
  choice: CitationChoice;
  connection: DocumentCitationConnection & { inserter: DocumentCitationInserter };
  /** The document as it is now (read again after the handle is issued). */
  content: () => DocumentContent;
  apply: (command: EditorCommand<DocumentContent>) => boolean;
  signal: AbortSignal;
}): Promise<string> {
  const { connection, choice, caret } = options;
  const version = connection.version();
  if (version.kind !== 'editing') throw new Error('保存した版には引用を挿入できません。');
  const figure = choice.usage === 'display';
  if (!figure && (!caret.inText || !caret.blockId))
    throw new Error('値の引用は段落か見出しの中に置きます。文字の位置を選んでください。');
  const id = figure ? newDocumentCitationBlockId() : newDocumentCitationInlineId();
  const place = figure ? documentFigurePlace(id) : documentValuePlace(caret.blockId!, id);
  const position: DocumentCitationPosition = figure
    ? { afterBlockId: caret.blockId }
    : { textOffset: caret.textOffset, valuesBefore: caret.valuesBefore };
  const adapter = checkedCitationDestination(
    createDocumentCitationDestination(() => position),
    {
      accepts: documentCitationAccepts,
      operations: documentCitationOperations,
      validate: isDocument,
    },
  );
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
    throw new Error(
      CITATION_ISSUE_REASONS[issued.reason] ?? `引用を発行できません（${issued.reason}）。`,
    );
  let placed = false;
  try {
    options.signal.throwIfAborted();
    const latest = connection.version();
    if (latest.kind !== 'editing' || latest.generation !== version.generation)
      throw new Error(CITATION_ISSUE_REASONS.conflict);
    const command = adapter.insert(options.content(), place, {
      citationId,
      handle: issued.handle,
    });
    placed = options.apply(command);
    if (!placed) throw new Error('引用を確定できませんでした。状態を確認してください。');
    return id;
  } finally {
    if (!placed) await connection.inserter.discard(issued.operationId).catch(() => undefined);
  }
}

/** The row that inserts a citation after the current block or at the caret. */
export function DocumentCitationInsertTools({
  connection,
  caret,
  content,
  apply,
}: {
  connection: DocumentCitationConnection & { inserter: DocumentCitationInserter };
  /** Read when the person presses the button. */
  caret: () => DocumentCitationCaret;
  content: () => DocumentContent;
  apply: (command: EditorCommand<DocumentContent>) => boolean;
}) {
  const sources = connection.inserter.sources();
  const [source, setSource] = useState('');
  const [choices, setChoices] = useState<readonly CitationChoice[]>([]);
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
    if (!picked) return;
    running.current?.abort();
    const controller = new AbortController();
    running.current = controller;
    setBusy(true);
    setMessage('');
    try {
      await placeDocumentCitation({
        caret: caret(),
        sourceArtifactId: source,
        choice: picked,
        connection,
        content,
        apply,
        signal: controller.signal,
      });
      setMessage('引用を挿入しました。');
    } catch (e) {
      if (!controller.signal.aborted) setMessage((e as Error).message);
    } finally {
      if (running.current === controller) setBusy(false);
    }
  };
  return (
    <div className="ep-citation-insert" role="group" aria-label="成果物から引用">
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
      <button
        type="button"
        // Keep the editor selection: the caret is read when the button is pressed.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => void insert()}
        disabled={busy || choice < 0}
      >
        成果物を引用
      </button>
      {message && <span role="status">{message}</span>}
    </div>
  );
}
