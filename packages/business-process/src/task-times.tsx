import { useEffect, useRef, useState } from 'react';
import type { EditorInputBoundary, EditorInputs } from '@editor-platform/editor-core';

export interface TimeField {
  /** '' is the task's elapsed minutes; anything else is a person's resource ID. */
  id: string;
  label: string;
  value: string;
}

type Pending = {
  base: Record<string, string>;
  basis: string;
  text: Record<string, string>;
  composing: boolean;
};
const valuesOf = (fields: readonly TimeField[]) =>
  Object.fromEntries(fields.map((f) => [f.id, f.value]));
const same = (a: Record<string, string>, b: Record<string, string>) =>
  Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((k) => a[k] === b[k]);

/**
 * A task's minutes side by side, applied together: the elapsed minutes and each person's own
 * minutes. One 反映 sends every changed field as one edit, so the comparison is checked once.
 */
export function TaskTimes({
  fields,
  basis,
  inputs,
  readOnly,
  prepare,
  onError,
}: {
  fields: readonly TimeField[];
  basis: string;
  inputs?: EditorInputs;
  readOnly?: boolean;
  /** The changed values only, by field ID. */
  prepare(changed: Record<string, string>): () => boolean;
  onError(message: string): void;
}) {
  const values = valuesOf(fields);
  const refs = useRef<Record<string, HTMLInputElement | null>>({});
  const pending = useRef<Pending>({ base: values, basis, text: values, composing: false });
  const [text, setText] = useState(values);
  const latest = useRef({ values, basis, prepare, onError, readOnly, inputs });
  latest.current = { values, basis, prepare, onError, readOnly, inputs };
  const dirty = () => !same(pending.current.text, pending.current.base);

  useEffect(() => {
    if (pending.current.composing || dirty()) return;
    const next = valuesOf(fields);
    pending.current = { base: next, basis, text: next, composing: false };
    setText(next);
  }, [JSON.stringify(values), basis]);

  const reset = () => {
    const next = latest.current.values;
    pending.current = { base: next, basis: latest.current.basis, text: next, composing: false };
    setText(next);
  };

  const boundary = useRef<EditorInputBoundary>({
    label: '作業の時間',
    read: () => ({ dirty: dirty(), composing: pending.current.composing }),
    focus: () => {
      const { base, text: typed } = pending.current;
      const dirtyId = Object.keys(typed).find((id) => typed[id] !== base[id]);
      (dirtyId !== undefined ? refs.current[dirtyId] : Object.values(refs.current)[0])?.focus();
    },
    prepare: () => {
      const { base, basis, text: typed, composing } = pending.current;
      if (composing) throw new Error('入力変換を確定してください。');
      const changed = Object.fromEntries(
        Object.entries(typed)
          .map(([id, value]) => [id, value.trim()] as const)
          .filter(([id, value]) => value !== base[id]),
      );
      // 前後の空白だけの直しは変更なし：欄を元の値に戻して、入力中の印も消す（残すと構造の編集が断られ続ける：Codex on #169）
      if (!Object.keys(changed).length)
        return () => {
          pending.current = { base, basis, text: base, composing: false };
          setText(base);
          latest.current.inputs?.changed();
          return true;
        };
      if (latest.current.readOnly) throw new Error('読み取り専用です。');
      if (!same(latest.current.values, base) || latest.current.basis !== basis)
        throw new Error('編集中に値または根拠が変わりました。Escで取り消して再入力してください。');
      const apply = latest.current.prepare(changed);
      return () => {
        if (!apply()) return false;
        const next = { ...base, ...changed };
        pending.current = { base: next, basis, text: next, composing: false };
        setText(next);
        latest.current.onError('');
        latest.current.inputs?.changed();
        return true;
      };
    },
  }).current;
  useEffect(() => inputs?.register(boundary), [inputs, boundary]);

  return (
    <form
      className="business-process-times"
      aria-label="作業の時間"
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
      {fields.map((field) => (
        <label key={field.id}>
          {field.label}
          <input
            ref={(el) => {
              refs.current[field.id] = el;
            }}
            value={text[field.id] ?? ''}
            inputMode="decimal"
            disabled={readOnly}
            onChange={(event) => {
              const value = event.currentTarget.value;
              pending.current.text = { ...pending.current.text, [field.id]: value };
              setText(pending.current.text);
              inputs?.changed();
            }}
            onCompositionStart={() => {
              pending.current.composing = true;
              inputs?.changed();
            }}
            onCompositionEnd={() => {
              pending.current.composing = false;
              inputs?.changed();
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Escape' || pending.current.composing || !dirty()) return;
              event.stopPropagation();
              reset();
              onError('');
              inputs?.changed();
            }}
          />
        </label>
      ))}
      {!readOnly && (
        <button type="submit" disabled={same(text, pending.current.base)}>
          反映
        </button>
      )}
    </form>
  );
}
