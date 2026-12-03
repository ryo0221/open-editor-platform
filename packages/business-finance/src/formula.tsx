import { useRef, useState } from 'react';
import type { Formula } from '@editor-platform/business-finance-core';
import type { EditorInputs } from '@editor-platform/editor-core';
import { useExplicitEditorInput } from '@editor-platform/editor-ui';

export function FinanceFormula({
  formulas,
  inputs,
  readOnly,
  switchFormula,
  onCancel,
  apply,
}: {
  formulas: Formula[];
  inputs: EditorInputs;
  readOnly?: boolean;
  switchFormula(change: () => void): void;
  onCancel(): void;
  apply(formula: Formula): boolean;
}) {
  const [id, setId] = useState('');
  const formula = formulas.find((item) => item.id === id) ?? formulas[0];
  if (!formula) return null;
  return (
    <details className="business-finance-comparison">
      <summary>計算式と参照する前提</summary>
      <label>
        計算項目
        <select
          value={formula.id}
          onChange={(event) => {
            const next = event.currentTarget.value;
            switchFormula(() => setId(next));
          }}
        >
          {formulas.map((item) => (
            <option key={item.id} value={item.id}>
              {item.id}
            </option>
          ))}
        </select>
      </label>
      <p>結果の単位 {formula.unit}</p>
      <dl>
        {formula.reads.map((read) => (
          <div key={read.id}>
            <dt>{read.id}</dt>
            <dd>
              {read.seriesId} · {read.lag ? `${read.lag}か月前` : '当月'}
            </dd>
          </div>
        ))}
      </dl>
      <FormulaExpression
        key={JSON.stringify(formula)}
        formula={formula}
        inputs={inputs}
        readOnly={readOnly}
        onCancel={onCancel}
        apply={apply}
      />
    </details>
  );
}

function FormulaExpression({
  formula,
  inputs,
  readOnly,
  onCancel,
  apply,
}: {
  formula: Formula;
  inputs: EditorInputs;
  readOnly?: boolean;
  onCancel(): void;
  apply(formula: Formula): boolean;
}) {
  const original = JSON.stringify(formula.expression, null, 2);
  const [expression, setExpression] = useState(original);
  const [error, setError] = useState('');
  const [composing, setComposing] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const dirty = expression !== original;
  const commit = useExplicitEditorInput(inputs, {
    label: '計算式',
    dirty,
    composing,
    focus: () => {
      const details = field.current?.closest('details');
      if (details) details.open = true;
      field.current?.focus();
    },
  });
  function cancel() {
    setExpression(original);
    setError('');
    onCancel();
  }
  return (
    <form
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !dirty || composing || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        cancel();
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (readOnly || !dirty || composing) return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(expression);
        } catch {
          setError('計算式をJSON形式で入力してください。');
          field.current?.focus();
          return;
        }
        if (commit(() => apply({ ...formula, expression: parsed as Formula['expression'] }))) {
          setExpression(original);
          setError('');
        }
      }}
    >
      <label>
        式の構造（JSON）
        <textarea
          ref={field}
          rows={8}
          maxLength={24000}
          readOnly={readOnly}
          value={expression}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          onChange={(event) => {
            setError('');
            setExpression(event.currentTarget.value);
          }}
        />
      </label>
      {error && <p role="alert">{error}</p>}
      {!readOnly && (
        <>
          <button type="submit" disabled={!dirty || composing}>
            計算式を確定
          </button>
          {dirty && (
            <button type="button" disabled={composing} onClick={cancel}>
              計算式の編集を取り消す
            </button>
          )}
        </>
      )}
    </form>
  );
}
