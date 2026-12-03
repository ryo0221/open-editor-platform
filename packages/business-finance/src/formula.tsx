import { useState } from 'react';
import type { Formula } from '@editor-platform/business-finance-core';

export function FinanceFormula({
  formulas,
  readOnly,
  apply,
}: {
  formulas: Formula[];
  readOnly?: boolean;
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
        <select value={formula.id} onChange={(event) => setId(event.currentTarget.value)}>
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
        readOnly={readOnly}
        apply={apply}
      />
    </details>
  );
}

function FormulaExpression({
  formula,
  readOnly,
  apply,
}: {
  formula: Formula;
  readOnly?: boolean;
  apply(formula: Formula): boolean;
}) {
  const original = JSON.stringify(formula.expression, null, 2);
  const [expression, setExpression] = useState(original);
  const [error, setError] = useState('');
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (readOnly || expression === original) return;
        try {
          const parsed: unknown = JSON.parse(expression);
          if (apply({ ...formula, expression: parsed as Formula['expression'] })) setError('');
        } catch {
          setError('計算式をJSON形式で入力してください。');
        }
      }}
    >
      <label>
        式の構造（JSON）
        <textarea
          rows={8}
          maxLength={24000}
          readOnly={readOnly}
          value={expression}
          onChange={(event) => {
            setError('');
            setExpression(event.currentTarget.value);
          }}
        />
      </label>
      {error && <p role="alert">{error}</p>}
      {!readOnly && (
        <button type="submit" disabled={expression === original}>
          計算式を確定
        </button>
      )}
    </form>
  );
}
