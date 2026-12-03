import { useState } from 'react';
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
  readOnly,
  apply,
}: {
  variant: ProcessVariant;
  comparison: Comparison;
  side: 'baseline' | 'candidate';
  readOnly?: boolean;
  apply(edit: () => ProcessEdit): boolean;
}) {
  const workload = comparison.inputs[side];
  const saved = new Map(workload.counts.map(({ routeId, cases }) => [routeId, cases]));
  const [draft, setDraft] = useState(() => new Map<string, string>());
  const names = routeLabels(variant);
  const value = (id: string) => draft.get(id) ?? String(saved.get(id) ?? 0);
  return (
    <details className="business-process-decision">
      <summary>経路の件数配分</summary>
      <p>
        {variant.title} · {workload.periodKey} · 対象 {workload.totalCases} 件
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (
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
              onChange={(event) => {
                const text = event.currentTarget.value;
                setDraft((current) => new Map(current).set(id, text));
              }}
            />
          </label>
        ))}
        <button type="submit" disabled={readOnly || !draft.size}>
          件数配分を確定
        </button>
      </form>
    </details>
  );
}
