import { useEffect, useRef, useState } from 'react';
import type { EditorInputBoundary, EditorInputs } from '@editor-platform/editor-core';

/** A single numeric field. The domain supplies a validated, prepared native edit. */
export function BufferedNumber({
  label,
  value,
  basis,
  inputs,
  readOnly,
  prepare,
  onError,
}: {
  label: string;
  value: string;
  basis?: string;
  inputs?: EditorInputs;
  readOnly?: boolean;
  prepare(value: string): () => boolean;
  onError(message: string): void;
}) {
  const field = useRef<HTMLInputElement>(null);
  const pending = useRef({ base: value, basis, text: value, composing: false });
  const [text, setText] = useState(value);
  const latest = useRef({ value, basis, prepare, onError, readOnly, inputs });
  latest.current = { value, basis, prepare, onError, readOnly, inputs };

  useEffect(() => {
    if (pending.current.composing || pending.current.text !== pending.current.base) return;
    pending.current = { ...pending.current, base: value, basis, text: value };
    setText(value);
  }, [value, basis]);

  const boundary = useRef<EditorInputBoundary>({
    label,
    read: () => ({
      dirty: pending.current.text !== pending.current.base,
      composing: pending.current.composing,
    }),
    focus: () => field.current?.focus(),
    prepare: () => {
      const { base, basis, text: next, composing } = pending.current;
      if (composing) throw new Error('入力変換を確定してください。');
      if (next === base) return () => true;
      if (latest.current.readOnly) throw new Error('読み取り専用です。');
      if (latest.current.value !== base || latest.current.basis !== basis)
        throw new Error('編集中に値または根拠が変わりました。Escで取り消して再入力してください。');
      const value = next.trim();
      const apply = value === base ? () => true : latest.current.prepare(value);
      return () => {
        if (!apply()) return false;
        pending.current = { base: value, basis, text: value, composing: false };
        setText(value);
        latest.current.onError('');
        latest.current.inputs?.changed();
        return true;
      };
    },
  }).current;
  useEffect(() => inputs?.register(boundary), [inputs, boundary]);

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (pending.current.composing) return;
        try {
          if (boundary.prepare()() === false) throw new Error('変更を確定できません。');
        } catch (error) {
          latest.current.onError(error instanceof Error ? error.message : String(error));
        }
      }}
    >
      <label>
        {label}
        <input
          ref={field}
          value={text}
          inputMode="decimal"
          disabled={readOnly}
          onChange={(event) => {
            pending.current.text = event.currentTarget.value;
            setText(event.currentTarget.value);
            inputs?.changed();
          }}
          onCompositionStart={() => {
            pending.current.composing = true;
            inputs?.changed();
          }}
          onCompositionEnd={() => {
            pending.current.composing = false;
            if (pending.current.text === pending.current.base) {
              pending.current = { base: value, basis, text: value, composing: false };
              setText(value);
            }
            inputs?.changed();
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || pending.current.composing) return;
            if (pending.current.text === pending.current.base) return;
            event.stopPropagation();
            pending.current = { base: value, basis, text: value, composing: false };
            setText(value);
            onError('');
            inputs?.changed();
          }}
        />
      </label>
      {!readOnly && (
        <button type="submit" disabled={text === pending.current.base}>
          反映
        </button>
      )}
    </form>
  );
}
