import { useId, useRef, useState } from 'react';
import type { ButtonHTMLAttributes, KeyboardEvent, ReactNode } from 'react';
import { useEditorInput } from '@editor-platform/editor-ui';
import type { AttributeFilter } from '@editor-platform/research-core';
import type { Edits, Outcome } from './context';
import { useResearch } from './context';

export const Reason = ({ children }: { children: string }) =>
  children ? (
    <small role="alert" className="research-reason">
      {children}
    </small>
  ) : null;

interface TextFieldProps {
  label: string;
  value: string;
  /** Edits for the confirmed text, or a reason to refuse it. */
  edits(value: string): Edits | { reason: string };
  multiline?: boolean;
  numeric?: boolean;
  placeholder?: string;
  hideLabel?: boolean;
  /** Clears after a successful edit, for fields that add something. */
  adds?: boolean;
  onDone?(): void;
}
/**
 * Text that becomes one edit when it is confirmed: Enter (Ctrl/Cmd+Enter for several lines),
 * leaving the field, or any Host step that needs settled input. Escape restores the stored text.
 */
export function TextField(props: TextFieldProps) {
  const { label, value, multiline, numeric, placeholder, hideLabel, adds } = props;
  const { inputs, readOnly, join } = useResearch();
  const [draft, setDraft] = useState<string | null>(null);
  const [composing, setComposing] = useState(false);
  const [reason, setReason] = useState('');
  const started = useRef(value);
  const pending = useRef<string | null>(null);
  const flushing = useRef(false);
  const field = useRef({});
  const element = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const id = useId();
  const keep = (next: string | null) => {
    pending.current = next;
    setDraft(next);
  };
  /** Everything that can be refused is checked here, before any field of a flush has run. */
  const plan = (): (() => Outcome) | { reason: string } => {
    const text = pending.current;
    if (text === null) return () => ({ ok: true });
    if (started.current !== value)
      return { reason: '内容が変わりました。Escで取り消して、もう一度入力してください' };
    const edits = props.edits(text);
    const planned = 'reason' in edits ? edits : join(field.current, edits);
    if ('reason' in planned) return planned;
    return () => {
      const outcome = planned();
      if (outcome.ok) {
        keep(null);
        props.onDone?.();
      }
      return outcome;
    };
  };
  const settle = () => {
    if (pending.current === null) return;
    const planned = plan();
    const outcome = 'reason' in planned ? planned : planned();
    setReason('reason' in outcome ? outcome.reason : '');
  };
  useEditorInput(
    {
      label,
      read: () => ({ dirty: pending.current !== null, composing }),
      prepare: () => {
        // A refused flush moves the focus to the reason. Leaving this field for that is not a
        // confirmation: its text stays as it is, for the next flush.
        flushing.current = true;
        queueMicrotask(() => (flushing.current = false));
        const planned = plan();
        if ('reason' in planned) {
          setReason(planned.reason);
          throw new Error(planned.reason);
        }
        return () => {
          const outcome = planned();
          if (!outcome.ok) setReason(outcome.reason);
          return outcome.ok;
        };
      },
      focus: () => element.current?.focus(),
    },
    inputs,
  );
  const shared = {
    id,
    ref: element,
    value: draft ?? value,
    placeholder,
    readOnly,
    'aria-label': hideLabel ? label : undefined,
    'aria-invalid': reason ? true : undefined,
    onChange: (event: { currentTarget: { value: string } }) => {
      const next = event.currentTarget.value;
      if (pending.current === null) started.current = value;
      keep(next === value ? null : next);
      setReason('');
    },
    onCompositionStart: () => setComposing(true),
    onCompositionEnd: () => setComposing(false),
    onBlur: () => {
      if (!composing && !flushing.current) settle();
    },
    onKeyDown: (event: KeyboardEvent) => {
      if (composing || event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape' && (pending.current !== null || reason)) {
        event.preventDefault();
        event.stopPropagation();
        keep(null);
        setReason('');
      } else if (event.key === 'Enter' && (!multiline || event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        settle();
      }
    },
  };
  return (
    <div className="research-field">
      {!hideLabel && <label htmlFor={id}>{label}</label>}
      {multiline ? (
        <textarea {...shared} rows={3} />
      ) : (
        <input
          {...shared}
          inputMode={numeric ? 'decimal' : undefined}
          enterKeyHint={adds ? 'done' : undefined}
        />
      )}
      <Reason>{reason}</Reason>
    </div>
  );
}
/** Read a number, an empty field as undefined, and anything else as a reason. */
export function readNumber(label: string, text: string): number | undefined | { reason: string } {
  if (!text.trim()) return undefined;
  const value = Number(text.normalize('NFKC'));
  return Number.isFinite(value) ? value : { reason: `${label}は数値で入力してください` };
}

/** Run edits and keep the reason of a refusal for the place that started them. */
export function useEdit() {
  const { run } = useResearch();
  const [reason, setReason] = useState('');
  const apply = (edits: Edits, done?: () => void) => {
    const outcome = run(edits);
    setReason(outcome.ok ? '' : outcome.reason);
    if (outcome.ok) done?.();
    return outcome.ok;
  };
  return { reason, setReason, apply };
}

interface EditButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick'> {
  edits: Edits;
  onDone?(): void;
  children: ReactNode;
}
export function EditButton({ edits, onDone, children, disabled, ...rest }: EditButtonProps) {
  const { readOnly } = useResearch();
  const { reason, apply } = useEdit();
  return (
    <span className="research-inline">
      <button
        type="button"
        {...rest}
        disabled={readOnly || disabled}
        onClick={() => apply(edits, onDone)}
      >
        {children}
      </button>
      <Reason>{reason}</Reason>
    </span>
  );
}

export function Choice({
  label,
  value,
  options,
  edits,
  hideLabel,
}: {
  label: string;
  value: string;
  options: readonly (readonly [value: string, label: string])[];
  edits(value: string): Edits;
  hideLabel?: boolean;
}) {
  const { readOnly } = useResearch();
  const { reason, apply } = useEdit();
  return (
    <div className="research-field">
      <label>
        <span className={hideLabel ? 'research-hidden' : undefined}>{label}</span>
        <select
          value={value}
          disabled={readOnly}
          onChange={(event) => apply(edits(event.currentTarget.value))}
        >
          {options.map(([key, text]) => (
            <option key={key} value={key}>
              {text}
            </option>
          ))}
        </select>
      </label>
      <Reason>{reason}</Reason>
    </div>
  );
}

/** Choose any of several items. Each change is one edit with the whole new list. */
export function Checks({
  label,
  options,
  value,
  edits,
  empty = '選べるものがありません',
}: {
  label: string;
  options: readonly (readonly [id: string, label: string])[];
  value: readonly string[];
  edits(ids: string[]): Edits;
  empty?: string;
}) {
  const { readOnly } = useResearch();
  const { reason, apply } = useEdit();
  return (
    <fieldset className="research-checks" disabled={readOnly}>
      <legend>{label}</legend>
      {options.length ? (
        options.map(([id, text]) => (
          <label key={id}>
            <input
              type="checkbox"
              checked={value.includes(id)}
              onChange={(event) =>
                apply(
                  edits(
                    event.currentTarget.checked ? [...value, id] : value.filter((v) => v !== id),
                  ),
                )
              }
            />
            <span>{text}</span>
          </label>
        ))
      ) : (
        <p className="research-note">{empty}</p>
      )}
      <Reason>{reason}</Reason>
    </fieldset>
  );
}

/** Move one item of a list up or down. */
export function MoveButtons({
  name,
  index,
  count,
  edits,
  sideways,
}: {
  name: string;
  index: number;
  count: number;
  edits(to: number): Edits;
  /** The items stand side by side. */
  sideways?: boolean;
}) {
  return (
    <span className="research-inline">
      <EditButton aria-label={`${name}を前へ`} disabled={!index} edits={edits(index - 1)}>
        {sideways ? '←' : '↑'}
      </EditButton>
      <EditButton
        aria-label={`${name}を後へ`}
        disabled={index === count - 1}
        edits={edits(index + 1)}
      >
        {sideways ? '→' : '↓'}
      </EditButton>
    </span>
  );
}
export function moved<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

/** Participants by attribute. The same condition may be a view filter or a persona's segment. */
export function FilterEditor({
  label,
  value,
  onChange,
  disabled,
}: {
  label: string;
  value: readonly AttributeFilter[];
  onChange(value: AttributeFilter[]): void;
  disabled?: boolean;
}) {
  const { content } = useResearch();
  return (
    <fieldset className="research-filter" disabled={disabled}>
      <legend>{label}</legend>
      {content.study.attributes.map(({ key, label: name }) => {
        const chosen = value.find((f) => f.attribute === key)?.values ?? [];
        const known = new Set(
          content.participants.flatMap((p) =>
            Object.hasOwn(p.attributes, key) ? [p.attributes[key]!] : [],
          ),
        );
        for (const text of chosen) known.add(text);
        return (
          <div key={key} role="group" aria-label={name}>
            <span>{name}</span>
            {[...known]
              .sort((a, b) => a.localeCompare(b, 'ja'))
              .map((text) => (
                <label key={text}>
                  <input
                    type="checkbox"
                    checked={chosen.includes(text)}
                    onChange={(event) => {
                      const values = event.currentTarget.checked
                        ? [...chosen, text]
                        : chosen.filter((v) => v !== text);
                      const others = value.filter((f) => f.attribute !== key);
                      onChange(values.length ? [...others, { attribute: key, values }] : others);
                    }}
                  />
                  {text}
                </label>
              ))}
          </div>
        );
      })}
      {!content.study.attributes.length && (
        <p className="research-note">参加者の属性はまだありません</p>
      )}
      {value.length > 0 && (
        <button type="button" onClick={() => onChange([])}>
          条件をすべて外す
        </button>
      )}
    </fieldset>
  );
}
export function filterText(
  filters: readonly AttributeFilter[],
  attributes: readonly { key: string; label: string }[],
): string {
  return filters.length
    ? filters
        .map(
          (f) =>
            `${attributes.find((a) => a.key === f.attribute)?.label ?? f.attribute}: ${f.values.join('・')}`,
        )
        .join('、')
    : '全参加者';
}
export const Tag = ({ tone, children }: { tone?: string; children: ReactNode }) => (
  <span className={`research-tag${tone ? ` is-${tone}` : ''}`}>{children}</span>
);
