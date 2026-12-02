import { useMemo, useState } from 'react';
import {
  evaluateFinance,
  financeCurrency,
  type FinanceContent,
  type FinanceEdit,
  type InputValue,
  type Value,
} from '@editor-platform/business-finance-core';
import { EditorInputs } from '@editor-platform/editor-core';
import { BufferedNumber } from '@editor-platform/editor-ui/buffered-number';
import './styles.css';

export interface BusinessFinanceSurfaceProps {
  content: FinanceContent;
  readOnly?: boolean;
  inputs?: EditorInputs;
  prepareEdit(edits: FinanceEdit[]): () => boolean;
}

const driverNames = new Map([
  ['opening', '開始時資金'],
  ['price', '契約単価'],
  ['quantity', '契約数'],
  ['unit-cost', '契約あたりの変動費'],
  ['fixed', '固定費'],
]);
const scenarioNames = new Map([
  ['optimistic', '楽観'],
  ['pessimistic', '悲観'],
]);
function scenarioLabel(id?: string) {
  return id === undefined ? '基準' : (scenarioNames.get(id) ?? id);
}

const inputStates: Record<InputValue['state'], string> = {
  unknown: '未入力',
  estimated: '推定',
  observed: '実績',
  confirmed: '確認済み',
};

function amount(value: Value) {
  if (value.state === 'unknown') return '未入力';
  if (value.state === 'error') return `計算不可（${value.code}）`;
  if (!('decimal' in value)) throw new Error('Invalid value');
  return value.state === 'estimated' ? `${value.decimal}（推定）` : value.decimal;
}

function displayUnit(unit: string, money: FinanceContent['money']) {
  const currency = financeCurrency(money);
  if (unit === 'count') return '件';
  if (unit === currency) return money.currency;
  if (unit === `${currency}/count`) return `${money.currency}/件`;
  return unit;
}

function cashShortage(value: Value) {
  return 'decimal' in value && value.decimal.startsWith('-');
}

const nonnegativeSubscriptionDrivers = new Set(['price', 'unit-cost', 'fixed']);

function financeReport(content: FinanceContent, scenarioId?: string) {
  try {
    return { data: evaluateFinance(content, scenarioId) };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

export function BusinessFinanceSurface({
  content,
  readOnly,
  inputs,
  prepareEdit,
}: BusinessFinanceSurfaceProps) {
  const [scenarioId, setScenario] = useState('');
  const [driverId, setDriver] = useState('quantity');
  const [selectedMonth, setMonth] = useState('');
  const [comparing, setComparing] = useState(false);
  const [error, setError] = useState('');
  const fieldInputs = useMemo(() => inputs ?? new EditorInputs(), [inputs]);
  const scenario = content.scenarios.find((item) => item.id === scenarioId);
  const driver = content.drivers.find((item) => item.id === driverId) ?? content.drivers[0];
  const result = useMemo(() => financeReport(content, scenario?.id), [content, scenario?.id]);
  const comparisons = useMemo(
    () =>
      comparing
        ? [undefined, ...content.scenarios.map((item) => item.id)].map((id) => ({
            id,
            report: financeReport(content, id),
          }))
        : [],
    [comparing, content],
  );
  const months = result.data?.months ?? [];
  const summary = months.find((row) => row.periodKey === selectedMonth) ?? months[0];
  const month = summary?.periodKey;
  const periodKey = driver?.kind === 'constant' ? '*' : month;
  const override = scenario?.overrides.find(
    (cell) => cell.driverId === driver?.id && cell.periodKey === periodKey,
  );
  const source =
    override?.value ?? driver?.inputs.find((cell) => cell.periodKey === periodKey)?.value;

  function leaveField(next: () => void) {
    try {
      fieldInputs.flush();
      next();
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  function clearOverride() {
    if (readOnly || !scenario || !override) return;
    const pending = fieldInputs.getSnapshot();
    try {
      if (pending.composing || pending.dirty)
        throw new Error('編集中の数値を反映するか、Escで取り消してください。');
      const apply = prepareEdit([
        {
          type: 'putScenario',
          scenario: {
            ...scenario,
            overrides: scenario.overrides.filter(
              (cell) =>
                cell.driverId !== override.driverId || cell.periodKey !== override.periodKey,
            ),
          },
        },
      ]);
      if (!apply()) throw new Error('シナリオの前提を基準に戻せませんでした。');
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  function updateDriver(text: string) {
    if (!driver || !periodKey) throw new Error('前提と期間を選択してください。');
    if (content.id === 'subscriptions' && text) {
      if (driver.id === 'quantity' && driver.unit === 'count' && !/^(0|[1-9]\d*)$/.test(text))
        throw new Error('サンプルの契約数は0以上の整数で入力してください。');
      if (
        nonnegativeSubscriptionDrivers.has(driver.id) &&
        driver.unit.startsWith('currency:') &&
        text.startsWith('-')
      )
        throw new Error('サンプルの単価と費用は0以上で入力してください。');
    }
    const value: InputValue =
      text === '' ? { state: 'unknown' } : { state: 'estimated', decimal: text };
    const edit: FinanceEdit = scenario
      ? {
          type: 'putScenario',
          scenario: {
            ...scenario,
            overrides: [
              ...scenario.overrides.filter(
                (cell) => cell.driverId !== driver.id || cell.periodKey !== periodKey,
              ),
              { driverId: driver.id, periodKey, value },
            ],
          },
        }
      : { type: 'setInput', driverId: driver.id, periodKey, value };
    return prepareEdit([edit]);
  }

  return (
    <section className="business-finance-surface" aria-label="事業収支の編集">
      <div className="business-finance-inputs">
        <h2>前提</h2>
        <label>
          シナリオ
          <select
            value={scenario?.id ?? ''}
            onChange={(e) => {
              const id = e.currentTarget.value;
              leaveField(() => setScenario(id));
            }}
          >
            <option value="">基準</option>
            {content.scenarios.map((item) => (
              <option key={item.id} value={item.id}>
                {scenarioLabel(item.id)}
              </option>
            ))}
          </select>
        </label>
        <label>
          前提項目
          <select
            value={driver?.id ?? ''}
            onChange={(e) => {
              const id = e.currentTarget.value;
              leaveField(() => setDriver(id));
            }}
          >
            {content.drivers.map((item) => (
              <option key={item.id} value={item.id}>
                {driverNames.get(item.id) ?? item.id}
              </option>
            ))}
          </select>
        </label>
        {summary && (
          <label>
            対象月
            <select
              value={month ?? ''}
              onChange={(e) => {
                const key = e.currentTarget.value;
                leaveField(() => setMonth(key));
              }}
            >
              {months.map((row) => (
                <option key={row.periodKey}>{row.periodKey}</option>
              ))}
            </select>
          </label>
        )}
        {driver && periodKey && (
          <BufferedNumber
            key={JSON.stringify([scenario?.id, driver.id, periodKey])}
            label={driverNames.get(driver.id) ?? driver.id}
            value={source && source.state !== 'unknown' ? source.decimal : ''}
            basis={JSON.stringify([driver.unit, driver.kind, override !== undefined, source])}
            inputs={fieldInputs}
            readOnly={readOnly}
            prepare={updateDriver}
            onError={setError}
          />
        )}
        {scenario && driver && <small>{override ? 'このシナリオの前提' : '基準から継承'}</small>}
        {override && !readOnly && (
          <button type="button" onClick={clearOverride}>
            この前提を基準に戻す
          </button>
        )}
        {driver && periodKey && (
          <>
            <p className="business-finance-input-quality">
              単位 {displayUnit(driver.unit, content.money)}。適用範囲{' '}
              {periodKey === '*' ? '計画の全期間' : periodKey}
            </p>
            <p className="business-finance-input-quality">
              前提の状態 {inputStates[source?.state ?? 'unknown']}
            </p>
            {source && source.state !== 'unknown' && source.evidence && (
              <p className="business-finance-input-quality">根拠 {source.evidence}</p>
            )}
            {!readOnly && <small>数値を変更すると、推定として保存し、根拠欄をクリアします。</small>}
          </>
        )}
      </div>
      <div className="business-finance-results">
        <h2>月次結果</h2>
        {(error || result.error) && <p role="alert">{error || result.error}</p>}
        {summary && (
          <>
            <dl className="business-finance-summary">
              <div>
                <dt>{summary.periodKey} 営業利益</dt>
                <dd data-testid="finance-profit">
                  {amount(summary.operatingProfit)} {content.money.currency}
                </dd>
              </div>
              <div>
                <dt>{summary.periodKey} 資金残高</dt>
                <dd data-testid="finance-cash">
                  {amount(summary.closingCash)} {content.money.currency}
                </dd>
              </div>
            </dl>
            {cashShortage(summary.closingCash) && (
              <p role="status">{summary.periodKey}は資金不足です。</p>
            )}
            {content.scenarios.length > 0 && (
              <details
                className="business-finance-comparison"
                onToggle={(event) => setComparing(event.currentTarget.open)}
              >
                <summary>シナリオを比較</summary>
                {comparing && (
                  <div
                    className="business-finance-overflow"
                    tabIndex={0}
                    aria-label="シナリオ比較表"
                  >
                    <table>
                      <caption>
                        {summary.periodKey} のシナリオ比較（{content.money.currency}）
                      </caption>
                      <thead>
                        <tr>
                          <th scope="col">シナリオ</th>
                          <th scope="col">売上</th>
                          <th scope="col">営業利益</th>
                          <th scope="col">月末資金残高</th>
                        </tr>
                      </thead>
                      <tbody>
                        {comparisons.map(({ id, report }) => {
                          const row = report.data?.months.find(
                            (value) => value.periodKey === month,
                          );
                          return (
                            <tr key={id ?? ''}>
                              <th scope="row">{scenarioLabel(id)}</th>
                              {row ? (
                                <>
                                  <td>{amount(row.revenue)}</td>
                                  <td>{amount(row.operatingProfit)}</td>
                                  <td>
                                    {amount(row.closingCash)}
                                    {cashShortage(row.closingCash) && <small> 資金不足</small>}
                                  </td>
                                </>
                              ) : (
                                <td colSpan={3}>{report.error ?? '対象月の結果がありません。'}</td>
                              )}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </details>
            )}
            <div className="business-finance-overflow" tabIndex={0} aria-label="月次収支の表">
              <table>
                <caption>月次損益と資金繰り（{content.money.currency}）</caption>
                <thead>
                  <tr>
                    {['期間', '売上', '営業利益', '入金', '出金', '月末資金残高'].map((label) => (
                      <th key={label} scope="col">
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {months.map((row) => (
                    <tr key={row.periodKey}>
                      <th scope="row">{row.periodKey}</th>
                      {[row.revenue, row.operatingProfit, row.cashIn, row.cashOut].map(
                        (value, index) => (
                          <td key={index}>{amount(value)}</td>
                        ),
                      )}
                      <td>
                        {amount(row.closingCash)}
                        {cashShortage(row.closingCash) && <small> 資金不足</small>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {result.data?.unpaid.length ? (
              <details>
                <summary>期間終了後の入出金（{result.data.unpaid.length}件）</summary>
                <ul>
                  {result.data.unpaid.map((item) => (
                    <li key={item.key}>
                      {item.periodKey} {item.direction === 'in' ? '入金' : '出金'}{' '}
                      {amount(item.amount)} {content.money.currency}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}
