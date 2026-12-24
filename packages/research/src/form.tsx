import { useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useExplicitEditorInput } from '@editor-platform/editor-ui';
import type { PreparedResearchEdit } from '@editor-platform/research-core';
import { useResearch } from './context';
import type { Edits } from './context';
import { Reason } from './fields';

export interface FormField {
  name: string;
  label: string;
  kind?: 'text' | 'multiline' | 'select';
  options?: readonly (readonly [value: string, label: string])[];
  initial?: string;
  placeholder?: string;
}
/**
 * Several values confirmed together by a button. Saving or switching views waits until the form
 * is confirmed or cleared. With `preview`, the exact prepared edit is shown before it can run.
 */
export function Form({
  label,
  action,
  fields,
  edits,
  preview,
  onDone,
}: {
  label: string;
  action: string;
  fields: readonly FormField[];
  /** Throws an Error with the reason when the values cannot be used. */
  edits(values: Record<string, string>): Edits;
  preview?(prepared: PreparedResearchEdit): ReactNode;
  onDone?(prepared: PreparedResearchEdit): void;
}) {
  const { inputs, readOnly, prepare, commit } = useResearch();
  const initial = Object.fromEntries(
    fields.map((f) => [
      f.name,
      f.initial ?? (f.kind === 'select' ? (f.options?.[0]?.[0] ?? '') : ''),
    ]),
  );
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [composing, setComposing] = useState(false);
  const [reason, setReason] = useState('');
  const [prepared, setPrepared] = useState<PreparedResearchEdit>();
  const form = useRef<HTMLFormElement>(null);
  const id = useId();
  // A choice alone is not unfinished input: the options stay as they are.
  const dirty = fields.some((f) => f.kind !== 'select' && (draft[f.name] ?? '') !== '');
  const applying = useExplicitEditorInput(inputs, {
    label,
    dirty,
    composing,
    focus: () => {
      form.current?.closest('details')?.setAttribute('open', '');
      form.current?.querySelector<HTMLElement>('input,textarea,button')?.focus();
    },
  });
  const clear = () => {
    setDraft({});
    setPrepared(undefined);
    setReason('');
    // What follows a confirmation asks before the next render whether the form is settled.
    delete form.current?.dataset.unfinished;
  };
  const confirm = (value: PreparedResearchEdit) =>
    applying(() => {
      const outcome = commit(value);
      if (!outcome.ok) {
        setReason(outcome.reason);
        return false;
      }
      clear();
      onDone?.(value);
      return true;
    });
  const submit = () => {
    if (composing || readOnly) return;
    try {
      const next = prepare(edits({ ...initial, ...draft }));
      if ('reason' in next) {
        setReason(next.reason);
        return;
      }
      setReason('');
      if (preview) setPrepared(next);
      else confirm(next);
    } catch (error) {
      setReason(error instanceof Error ? error.message : String(error));
    }
  };
  return (
    <form
      ref={form}
      className="research-form"
      aria-label={label}
      data-unfinished={dirty || prepared ? '' : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      onCompositionStart={() => setComposing(true)}
      onCompositionEnd={() => setComposing(false)}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing || (!dirty && !prepared))
          return;
        event.preventDefault();
        event.stopPropagation();
        clear();
      }}
    >
      <fieldset disabled={readOnly || !!prepared}>
        <legend>{label}</legend>
        {fields.map((f) => {
          const shared = {
            id: `${id}-${f.name}`,
            value: draft[f.name] ?? initial[f.name],
            placeholder: f.placeholder,
            onChange: (event: { currentTarget: { value: string } }) => {
              const { value } = event.currentTarget;
              setDraft((d) => ({ ...d, [f.name]: value }));
              setReason('');
            },
          };
          return (
            <div key={f.name} className="research-field">
              <label htmlFor={shared.id}>{f.label}</label>
              {f.kind === 'select' ? (
                <select {...shared}>
                  {f.options!.map(([value, text]) => (
                    <option key={value} value={value}>
                      {text}
                    </option>
                  ))}
                </select>
              ) : f.kind === 'multiline' ? (
                <textarea {...shared} rows={5} />
              ) : (
                <input {...shared} />
              )}
            </div>
          );
        })}
        {!prepared && <button type="submit">{preview ? '内容を確認' : action}</button>}
      </fieldset>
      {prepared && preview && (
        <Preview
          prepared={prepared}
          action={action}
          onConfirm={() => confirm(prepared)}
          onCancel={() => setPrepared(undefined)}
        >
          {preview(prepared)}
        </Preview>
      )}
      <Reason>{reason}</Reason>
    </form>
  );
}

/** What an edit will do, with the two ways out of it. Nothing has changed yet. */
export function Preview({
  action,
  onConfirm,
  onCancel,
  children,
}: {
  prepared: PreparedResearchEdit;
  action: string;
  onConfirm(): void;
  onCancel(): void;
  children: ReactNode;
}) {
  const { readOnly } = useResearch();
  return (
    <div className="research-preview" role="group" aria-label="確認">
      {children}
      <div className="research-row">
        <button type="button" className="research-primary" disabled={readOnly} onClick={onConfirm}>
          {action}
        </button>
        <button type="button" onClick={onCancel}>
          取り消す
        </button>
      </div>
    </div>
  );
}
