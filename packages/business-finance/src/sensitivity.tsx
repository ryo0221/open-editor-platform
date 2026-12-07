import { useMemo, useState } from 'react';
import {
  add,
  compare,
  decimal,
  divide,
  formatDecimal,
  multiply,
  subtract,
} from '@editor-platform/calculation-core';
import {
  evaluateFinanceSensitivity,
  type FinanceContent,
  type Value,
} from '@editor-platform/business-finance-core';

/** The currency as written on screen: 円 for JPY (the editor speaks Japanese), the code otherwise. */
const currencyLabel = (code: string) => (code === 'JPY' ? '円' : code);

export function Sensitivity({
  content,
  scenarioId,
  driverId,
  periodKey,
  month,
  current,
  integer,
  unit,
  readOnly,
  validate,
  format,
  apply,
}: {
  content: FinanceContent;
  scenarioId?: string;
  driverId: string;
  periodKey: string;
  month: string;
  current?: string;
  integer: boolean;
  unit: string;
  readOnly?: boolean;
  validate(value: string): void;
  format(value: Value): string;
  apply(value: string): void;
}) {
  const [bounds, setBounds] = useState<{ low: string; high: string }>();
  const [selected, setSelected] = useState(2);
  const [failure, setFailure] = useState('');
  const [range, setRange] = useState(() => {
    if (current === undefined) return { low: '', high: '' };
    const base = decimal(current);
    const delta =
      base.coefficient === 0n
        ? decimal('1')
        : multiply(base, decimal(base.coefficient < 0n ? '-0.2' : '0.2'));
    return { low: formatDecimal(subtract(base, delta)), high: formatDecimal(add(base, delta)) };
  });
  const results = useMemo(() => {
    if (!bounds) return undefined;
    try {
      const low = decimal(bounds.low);
      const high = decimal(bounds.high);
      const step = subtract(high, low);
      const values = Array.from({ length: 5 }, (_, index) => ({
        state: 'estimated' as const,
        decimal: formatDecimal(
          divide(
            add(multiply(low, decimal('4')), multiply(step, decimal(String(index)))),
            decimal('4'),
            integer ? 0 : 12,
            'half-even',
          ),
        ),
      }));
      values.forEach((value) => validate(value.decimal));
      return {
        values,
        rows: evaluateFinanceSensitivity(content, scenarioId, driverId, periodKey, values).map(
          (result) => result.months.find((row) => row.periodKey === month),
        ),
      };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  }, [bounds, content, driverId, integer, month, periodKey, scenarioId, validate]);
  const rows = results?.rows;
  const values = results?.values;
  const trial = rows?.[selected];
  return (
    <details className="business-finance-comparison">
      <summary>感度分析</summary>
      <p>
        選択した前提だけを5通りで試算します。対象月は {month}、入力単位は {unit} です。
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          try {
            if (compare(decimal(range.low), decimal(range.high)) >= 0)
              throw new Error('上限を下限より大きくしてください。');
            setBounds(range);
            setSelected(2);
            setFailure('');
          } catch (error) {
            setFailure(error instanceof Error ? error.message : String(error));
          }
        }}
      >
        <label>
          試算の下限
          <input
            inputMode="decimal"
            required
            value={range.low}
            onChange={(event) => {
              setBounds(undefined);
              setRange({ ...range, low: event.currentTarget.value });
            }}
          />
        </label>
        <label>
          試算の上限
          <input
            inputMode="decimal"
            required
            value={range.high}
            onChange={(event) => {
              setBounds(undefined);
              setRange({ ...range, high: event.currentTarget.value });
            }}
          />
        </label>
        <button type="submit">5通りを試算</button>
      </form>
      {(failure || results?.error) && <p role="alert">{failure || results?.error}</p>}
      {values && rows && trial && (
        <>
          <label>
            試算値を選択
            <input
              type="range"
              min={0}
              max={4}
              step={1}
              value={selected}
              aria-valuetext={`${values[selected].decimal} ${unit}`}
              onChange={(event) => setSelected(Number(event.currentTarget.value))}
            />
          </label>
          <p aria-live="polite">
            試算値 {values[selected].decimal} {unit} · 営業利益 {format(trial.operatingProfit)}{' '}
            {currencyLabel(content.money.currency)} · 月末資金残高 {format(trial.closingCash)}{' '}
            {currencyLabel(content.money.currency)}
          </p>
          <button
            type="button"
            disabled={readOnly || current === values[selected].decimal}
            onClick={() => apply(values[selected].decimal)}
          >
            選択した試算値を前提に反映
          </button>
          <div className="business-finance-overflow" tabIndex={0} aria-label="感度分析の表">
            <table>
              <caption>
                {month} の感度分析（{currencyLabel(content.money.currency)}）
              </caption>
              <thead>
                <tr>
                  <th scope="col">前提（{unit}）</th>
                  <th scope="col">営業利益</th>
                  <th scope="col">月末資金残高</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(
                  (row, index) =>
                    row && (
                      <tr key={index}>
                        <th scope="row">{values[index].decimal}</th>
                        <td>{format(row.operatingProfit)}</td>
                        <td>{format(row.closingCash)}</td>
                      </tr>
                    ),
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </details>
  );
}
