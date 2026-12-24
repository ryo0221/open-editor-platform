import { splitsCharacter } from '@editor-platform/research-core';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

export interface TextRange {
  start: number;
  end: number;
}
/** Widen a range that would cut a character in half. */
export function wholeCharacters(text: string, { start, end }: TextRange): TextRange {
  return {
    start: splitsCharacter(text, start) ? start - 1 : start,
    end: splitsCharacter(text, end) ? end + 1 : end,
  };
}
/**
 * The offset in the stored text for one in a text box, which turns every line break into one
 * character. Stored text keeps the breaks it was imported with.
 */
export function storedOffset(text: string, offset: number): number {
  let at = 0;
  for (let shown = 0; shown < offset && at < text.length; shown++)
    at += text[at] === '\r' && text[at + 1] === '\n' ? 2 : 1;
  return at;
}

/**
 * Choose a part of one original text. The text box can be selected with a pointer, touch or the
 * keyboard, and never changes the text.
 */
export function RangePicker({
  label,
  text,
  children,
}: {
  label: string;
  text: string;
  children(range: TextRange | undefined, clear: () => void): ReactNode;
}) {
  const [range, setRange] = useState<TextRange>();
  const box = useRef<HTMLTextAreaElement>(null);
  const read = () => {
    const { selectionStart, selectionEnd } = box.current!;
    setRange(
      selectionStart === selectionEnd
        ? undefined
        : wholeCharacters(text, {
            start: storedOffset(text, selectionStart),
            end: storedOffset(text, selectionEnd),
          }),
    );
  };
  // Touch handles change the selection without a key or pointer event for React's onSelect.
  const latest = useRef(read);
  latest.current = read;
  useEffect(() => {
    const area = box.current!;
    const changed = () => latest.current();
    area.addEventListener('selectionchange', changed);
    return () => area.removeEventListener('selectionchange', changed);
  }, []);
  return (
    <div className="research-range">
      <label>
        <span>{label}</span>
        <textarea ref={box} readOnly value={text} rows={4} onSelect={read} />
      </label>
      <div className="research-row">
        <button
          type="button"
          onClick={() => {
            box.current!.focus();
            box.current!.select();
            read();
          }}
        >
          全文を選ぶ
        </button>
        {children(range, () => setRange(undefined))}
      </div>
      <p className="research-note" aria-live="polite">
        {range ? `選択中: 「${text.slice(range.start, range.end)}」` : '文字の範囲を選んでください'}
      </p>
    </div>
  );
}

/** Original text with the quoted parts marked. */
export function MarkedText({ text, marks }: { text: string; marks: readonly TextRange[] }) {
  const edges = [...new Set([0, text.length, ...marks.flatMap((m) => [m.start, m.end])])].sort(
    (a, b) => a - b,
  );
  return (
    <>
      {edges.slice(0, -1).map((start, i) => {
        const part = text.slice(start, edges[i + 1]);
        return marks.some((m) => m.start <= start && start < m.end) ? (
          <mark key={start}>{part}</mark>
        ) : (
          <span key={start}>{part}</span>
        );
      })}
    </>
  );
}
