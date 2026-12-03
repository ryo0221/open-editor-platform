import { useLayoutEffect, useRef, useState } from 'react';
import type { EditorInputs } from '@editor-platform/editor-core';
import type { KpiContent } from '@editor-platform/kpi-tree-core';

interface FieldProps {
  label: string;
  action: string;
  value: string;
  snapshot: KpiContent;
  scopeLabel?: string;
  numeric: boolean;
  inputs: EditorInputs;
  prepare(value: string): () => boolean;
  complete(): void;
  onError(message: string): void;
}

/** One private edit form at a time, with the same save boundary as the Host. */
export function KpiField(props: FieldProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const pending = useRef<{ value: string; snapshot: KpiContent } | null>(null);
  const composing = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const current = useRef(props);
  useLayoutEffect(() => {
    input.current?.focus();
  }, []);
  useLayoutEffect(() => {
    current.current = props;
  });

  function clear() {
    pending.current = null;
    setDraft(null);
    current.current.inputs.changed();
  }
  useLayoutEffect(
    () =>
      props.inputs.register({
        label: props.label,
        read: () => ({ dirty: pending.current !== null, composing: composing.current }),
        focus: () => input.current?.focus(),
        prepare: () => {
          const candidate = pending.current;
          if (!candidate) return () => true;
          const latest = current.current;
          if (latest.snapshot !== candidate.snapshot)
            throw new Error('元の内容が変更されました。入力を取り消して、編集し直してください。');
          const apply = latest.prepare(candidate.value);
          return () => {
            if (!apply()) return false;
            clear();
            return true;
          };
        },
      }),
    [props.inputs, props.label],
  );

  function accept() {
    try {
      props.inputs.flush();
      props.complete();
    } catch (error) {
      props.onError(error instanceof Error ? error.message : String(error));
    }
  }

  return (
    <form
      className="kpi-field"
      onSubmit={(event) => {
        event.preventDefault();
        accept();
      }}
    >
      <label>
        {props.label}
        <input
          ref={input}
          value={draft ?? props.value}
          inputMode={props.numeric ? 'decimal' : 'text'}
          onChange={(event) => {
            const value = event.currentTarget.value;
            pending.current =
              value === props.value
                ? null
                : {
                    value,
                    snapshot: pending.current?.snapshot ?? props.snapshot,
                  };
            setDraft(pending.current?.value ?? null);
            props.inputs.changed();
          }}
          onCompositionStart={() => {
            composing.current = true;
            props.inputs.changed();
          }}
          onCompositionEnd={() => {
            composing.current = false;
            props.inputs.changed();
          }}
          onKeyDown={(event) => {
            if (
              (event.key === 'Enter' || event.key === 'Escape') &&
              (composing.current || event.nativeEvent.isComposing || event.keyCode === 229)
            ) {
              event.preventDefault();
              return;
            }
            if (event.key === 'Escape') {
              event.preventDefault();
              clear();
              props.complete();
            }
          }}
        />
      </label>
      {props.scopeLabel && <p className="kpi-context">集計範囲 {props.scopeLabel}</p>}
      <div className="kpi-actions">
        <button className="kpi-primary" type="submit" disabled={draft === null}>
          {props.action}
        </button>
        <button
          type="button"
          onClick={() => {
            clear();
            props.complete();
          }}
        >
          取り消す
        </button>
      </div>
    </form>
  );
}
