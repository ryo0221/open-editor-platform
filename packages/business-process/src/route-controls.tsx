import { useRef, useState } from 'react';
import type { EditorInputs } from '@editor-platform/editor-core';
import { useExplicitEditorInput } from '@editor-platform/editor-ui';
import type {
  Comparison,
  ProcessEdit,
  ProcessVariant,
} from '@editor-platform/business-process-core';
import { routeLabels, workloadAllocation } from './structure';

export function RouteAllocation({
  variant,
  comparison,
  side,
  inputs,
  readOnly,
  onCancel,
  apply,
}: {
  variant: ProcessVariant;
  comparison: Comparison;
  side: 'baseline' | 'candidate';
  inputs: EditorInputs;
  readOnly?: boolean;
  onCancel(): void;
  apply(edit: () => ProcessEdit): boolean;
}) {
  const workload = comparison.inputs[side];
  const saved = new Map(workload.counts.map(({ routeId, cases }) => [routeId, cases]));
  const [draft, setDraft] = useState(() => new Map<string, string>());
  const [composing, setComposing] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const commit = useExplicitEditorInput(inputs, {
    label: '経路の件数配分',
    dirty: draft.size > 0,
    composing,
    focus: () => {
      const details = field.current?.closest('details');
      if (details) details.open = true;
      field.current?.focus();
    },
  });
  const names = routeLabels(variant);
  const value = (id: string) => draft.get(id) ?? String(saved.get(id) ?? 0);
  function cancel() {
    setDraft(new Map());
    onCancel();
  }
  return (
    <details className="business-process-decision">
      <summary>経路の件数配分</summary>
      <p>
        {variant.title} · {workload.periodKey} · 対象 {workload.totalCases} 件
      </p>
      <form
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || !draft.size || composing || event.nativeEvent.isComposing)
            return;
          event.preventDefault();
          event.stopPropagation();
          cancel();
        }}
        onSubmit={(event) => {
          event.preventDefault();
          if (readOnly || !draft.size || composing) return;
          if (
            commit(() =>
              apply(() =>
                workloadAllocation(
                  comparison,
                  side,
                  variant.routes.flatMap(({ id }) => {
                    const text = value(id);
                    const cases = /^(0|[1-9]\d{0,8})$/.test(text) ? Number(text) : NaN;
                    return saved.has(id) || cases !== 0 ? [{ routeId: id, cases }] : [];
                  }),
                ),
              ),
            )
          )
            setDraft(new Map());
        }}
      >
        {variant.routes.map(({ id }) => (
          <label key={id}>
            {names.get(id)} の件数
            <input
              data-testid={`process-route-allocation-${id}`}
              inputMode="numeric"
              value={value(id)}
              readOnly={readOnly}
              onCompositionStart={(event) => {
                field.current = event.currentTarget;
                setComposing(true);
              }}
              onCompositionEnd={() => setComposing(false)}
              onChange={(event) => {
                const text = event.currentTarget.value;
                field.current = event.currentTarget;
                setDraft((current) => {
                  const next = new Map(current);
                  if (text === String(saved.get(id) ?? 0)) next.delete(id);
                  else next.set(id, text);
                  return next;
                });
              }}
            />
          </label>
        ))}
        <button type="submit" disabled={readOnly || !draft.size || composing}>
          件数配分を確定
        </button>
        {!readOnly && !!draft.size && (
          <button type="button" disabled={composing} onClick={cancel}>
            件数配分の編集を取り消す
          </button>
        )}
      </form>
    </details>
  );
}
