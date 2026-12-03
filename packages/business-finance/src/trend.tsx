import type { FinanceResult, Value } from '@editor-platform/business-finance-core';

/** Display-scale numbers are used only for marks; labels retain the calculated decimal. */
export function FinanceTrend({
  rows,
  currency,
  format,
}: {
  rows: FinanceResult['months'];
  currency: string;
  format(value: Value): string;
}) {
  const metrics = [
    { id: 'operatingProfit', label: '営業利益' },
    { id: 'closingCash', label: '月末資金残高' },
  ] as const;
  const magnitude = Math.max(
    1,
    ...rows.flatMap((row) =>
      metrics.map(({ id }) => {
        const value = row[id];
        return 'decimal' in value ? Math.abs(Number(value.decimal)) : 0;
      }),
    ),
  );
  return (
    <details className="business-finance-comparison">
      <summary>利益と資金残高の推移</summary>
      <p>中央が0です。棒の右側が正、左側が負の値です。</p>
      <ul className="business-finance-trend" aria-label={`月次推移（${currency}）`}>
        {rows.map((row) => (
          <li key={row.periodKey}>
            <strong>{row.periodKey}</strong>
            {metrics.map(({ id, label }) => {
              const value = row[id];
              const amount = 'decimal' in value ? Number(value.decimal) : 0;
              const width = (Math.abs(amount) / magnitude) * 50;
              return (
                <div key={id}>
                  <span>
                    {label} {format(value)}
                  </span>
                  <span className="business-finance-trend-axis" aria-hidden="true">
                    <span
                      className={`business-finance-bar ${id}`}
                      style={{ width: `${width}%`, left: `${amount < 0 ? 50 - width : 50}%` }}
                    />
                  </span>
                </div>
              );
            })}
          </li>
        ))}
      </ul>
    </details>
  );
}
