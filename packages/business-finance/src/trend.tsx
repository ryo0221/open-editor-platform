import type { FinanceResult, Value } from '@editor-platform/business-finance-core';

const metrics = [
  { id: 'operatingProfit', label: '営業利益' },
  { id: 'closingCash', label: '月末資金残高' },
] as const;

const numeric = (value: Value) => ('decimal' in value ? Number(value.decimal) : 0);

/**
 * Monthly profit and closing cash as a column chart, always shown under the table. Display-scale
 * numbers are used only for marks; the labels keep the calculated decimal.
 */
export function FinanceTrend({
  rows,
  currency,
  format,
}: {
  rows: FinanceResult['months'];
  currency: string;
  format(value: Value): string;
}) {
  const magnitude = Math.max(
    1,
    ...rows.flatMap((row) => metrics.map(({ id }) => Math.abs(numeric(row[id])))),
  );
  const hasNegative = rows.some((row) => metrics.some(({ id }) => numeric(row[id]) < 0));
  const hasPositive = rows.some((row) => metrics.some(({ id }) => numeric(row[id]) > 0));
  const slot = 140,
    bar = 44,
    left = 12,
    top = 24,
    plot = 150,
    // The zero line sits where the signs need it: at the bottom, the top or the middle.
    zero = top + (hasNegative && hasPositive ? plot / 2 : hasNegative ? 0 : plot),
    scale = (hasNegative && hasPositive ? plot / 2 : plot) / magnitude,
    width = left * 2 + Math.max(1, rows.length) * slot,
    height = top + plot + 44;
  return (
    <figure className="business-finance-chart" aria-label={`月次推移（${currency}）`}>
      <figcaption>
        利益と資金残高の推移（{currency}）
        <span className="business-finance-legend" aria-hidden="true">
          <span className="operatingProfit">営業利益</span>
          <span className="closingCash">月末資金残高</span>
        </span>
      </figcaption>
      <div className="business-finance-overflow">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          width={width}
          height={height}
          role="group"
          aria-label={`営業利益と月末資金残高の月次推移（${currency}）`}
        >
          <line className="zero" x1={left} x2={width - left} y1={zero} y2={zero} />
          {rows.map((row, index) => {
            const x = left + index * slot + (slot - bar * 2 - 10) / 2;
            return (
              <g key={row.periodKey}>
                {metrics.map(({ id }, offset) => {
                  const value = numeric(row[id]);
                  const size = Math.abs(value) * scale;
                  const y = value < 0 ? zero : zero - size;
                  const bx = x + offset * (bar + 10);
                  return (
                    <g key={id}>
                      <rect
                        className={`${id} ${value < 0 ? 'negative' : ''}`}
                        x={bx}
                        y={y}
                        width={bar}
                        height={Math.max(size, 1)}
                        rx="2"
                      />
                      <text
                        x={bx + bar / 2}
                        y={value < 0 ? y + size + 12 : y - 4}
                        textAnchor="middle"
                      >
                        {format(row[id]).replace(/（.*）$/, '')}
                      </text>
                    </g>
                  );
                })}
                <text
                  className="period"
                  x={left + index * slot + slot / 2}
                  y={top + plot + 34}
                  textAnchor="middle"
                >
                  {row.periodKey}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </figure>
  );
}
