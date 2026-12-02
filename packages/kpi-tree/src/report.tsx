import { decimal, formatDecimal, multiply } from '@editor-platform/calculation-core';
import type {
  KpiContent,
  KpiDefinition,
  KpiExpression,
  KpiReading,
} from '@editor-platform/kpi-tree-core';

export const columns = ['目標', '実績', '基準予測', '試算'] as const;
const qualities = { observed: '観測', estimated: '推定', planned: '計画' } as const;
const chartColors = ['#697580', '#1759a9', '#7557a2', '#147761'];

export function unitLabel(unit: string) {
  return (
    {
      'currency:JPY:0': '円',
      'currency:JPY:0/hour': '円/時',
      count: '件',
      minute: '分',
      hour: '時間',
      dimensionless: '',
    }[unit] ?? unit
  );
}

export function readingText(reading: KpiReading | undefined, unit: string, percent: boolean) {
  if (reading?.state !== 'known') return reading?.state === 'error' ? '計算不可' : '未入力';
  if (percent)
    return formatDecimal(multiply(decimal(reading.decimal, false), decimal('100'))) + '%';
  const suffix = unitLabel(unit);
  return suffix ? reading.decimal + ' ' + suffix : reading.decimal;
}

export function Reading({
  reading,
  definition,
}: {
  reading: KpiReading | undefined;
  definition: KpiDefinition;
}) {
  return (
    <>
      {readingText(
        reading,
        definition.unit,
        definition.unit === 'dimensionless' && definition.valueKind === 'ratio',
      )}
      {reading?.state === 'known' && (
        <small className="kpi-quality">{qualities[reading.quality]}</small>
      )}
    </>
  );
}

export function describeFormula(definition: KpiDefinition, content: KpiContent) {
  const title = (id: string) => {
    const metricId = content.definitions.find((item) => item.id === id)?.metricId;
    return content.metrics.find((metric) => metric.id === metricId)?.name ?? id;
  };
  function expression(node: KpiExpression): string {
    if (node.op === 'literal')
      return node.decimal + (unitLabel(node.unit) ? ' ' + unitLabel(node.unit) : '');
    if (node.op === 'ref') return title(node.definitionId);
    const symbol = { add: '+', subtract: '−', multiply: '×', divide: '÷' }[node.op];
    return `(${expression(node.left)} ${symbol} ${expression(node.right)})`;
  }
  const rollup = definition.rollup;
  if (rollup.kind === 'ratio')
    return title(rollup.numeratorId) + ' ÷ ' + title(rollup.denominatorId);
  if (rollup.kind === 'weighted-mean')
    return title(rollup.valueId) + ' を ' + title(rollup.weightId) + ' で加重平均';
  return definition.expression ? expression(definition.expression) : '入力値';
}

export function SeriesTable({
  rows,
  definition,
}: {
  rows: Array<{ period: string; readings: Array<KpiReading | undefined> }>;
  definition: KpiDefinition;
}) {
  return (
    <table>
      <thead>
        <tr>
          <th scope="col">対象月</th>
          {columns.map((column) => (
            <th key={column} scope="col">
              {column}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map(({ period, readings }) => (
          <tr key={period}>
            <th scope="row">{period}</th>
            {readings.map((reading, index) => (
              <td key={columns[index]}>
                <Reading reading={reading} definition={definition} />
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function KpiChart({
  rows,
}: {
  rows: Array<{ period: string; readings: Array<KpiReading | undefined> }>;
}) {
  const samples = rows.map(({ readings }) =>
    readings.map((reading) => (reading?.state === 'known' ? Number(reading.decimal) : NaN)),
  );
  const available = samples.flat().filter(Number.isFinite);
  if (!available.length) return <p>この指標の時系列データはまだありません。</p>;
  const min = Math.min(...available);
  const spread = Math.max(...available) - min;
  const x = (index: number) => 26 + (index * 468) / Math.max(1, samples.length - 1);
  const y = (value: number) => 132 - (spread === 0 ? 55 : ((value - min) / spread) * 110);
  return (
    <>
      <svg
        className="kpi-chart"
        viewBox="0 0 520 160"
        role="img"
        aria-label="選択中の指標の月次推移"
      >
        <path d="M26 20V137H494" stroke="#b5c3c8" fill="none" />
        {columns.map((column, index) => (
          <g key={column}>
            {samples.map((row, month) => {
              const value = row[index];
              const previous = samples[month - 1]?.[index];
              if (!Number.isFinite(value)) return null;
              return (
                <g key={rows[month].period}>
                  {Number.isFinite(previous) && (
                    <line
                      x1={x(month - 1)}
                      y1={y(previous)}
                      x2={x(month)}
                      y2={y(value)}
                      stroke={chartColors[index]}
                      strokeWidth="2"
                    />
                  )}
                  <circle cx={x(month)} cy={y(value)} r="3.5" fill={chartColors[index]} />
                </g>
              );
            })}
          </g>
        ))}
      </svg>
      <ul className="kpi-legend">
        {columns.map((column, index) => (
          <li key={column}>
            <span style={{ background: chartColors[index] }} />
            {column}
          </li>
        ))}
      </ul>
    </>
  );
}
