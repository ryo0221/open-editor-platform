import { useMemo, useState } from 'react';
import {
  evaluateFinance,
  type FinanceContent,
  type FinanceEdit,
  type InputValue,
  type Value,
} from '@editor-platform/business-finance-core';
import type { EditorInputs } from '@editor-platform/editor-core';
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

export function BusinessFinanceSurface({
  content,
  readOnly,
  inputs,
  prepareEdit,
}: BusinessFinanceSurfaceProps) {
  const [scenarioId, setScenario] = useState('');
  const [driverId, setDriver] = useState('quantity');
  const [selectedMonth, setMonth] = useState('');
  const [error, setError] = useState('');
  const scenario = content.scenarios.find((item) => item.id === scenarioId);
  const driver = content.drivers.find((item) => item.id === driverId) ?? content.drivers[0];
  const result = useMemo(() => {
    try {
      return { data: evaluateFinance(content, scenario?.id) };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }, [content, scenario?.id]);
  const months = result.data?.months ?? [];
  const month = months.some((m) => m.periodKey === selectedMonth)
    ? selectedMonth
    : months[0]?.periodKey;
  const periodKey = driver?.kind === 'constant' ? '*' : month;
  const override = scenario?.overrides.find(
    (cell) => cell.driverId === driver?.id && cell.periodKey === periodKey,
  );
  const source =
    override?.value ?? driver?.inputs.find((cell) => cell.periodKey === periodKey)?.value;

  function leaveField(next: () => void) {
    try {
      inputs?.flush();
      next();
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  function updateDriver(text: string) {
    if (!driver || !periodKey) throw new Error('前提と期間を選択してください。');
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
                {scenarioNames.get(item.id) ?? item.id}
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
        {driver?.kind === 'monthly' && (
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
            inputs={inputs}
            readOnly={readOnly}
            prepare={updateDriver}
            onError={setError}
          />
        )}
        {scenario && driver && <small>{override ? 'このシナリオの前提' : '基準から継承'}</small>}
        {driver && periodKey && (
          <>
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
        {months.length > 0 && (
          <>
            <dl className="business-finance-summary">
              <div>
                <dt>{months[0].periodKey} 営業利益</dt>
                <dd data-testid="finance-profit">
                  {amount(months[0].operatingProfit)} {content.money.currency}
                </dd>
              </div>
              <div>
                <dt>{months[0].periodKey} 資金残高</dt>
                <dd data-testid="finance-cash">
                  {amount(months[0].closingCash)} {content.money.currency}
                </dd>
              </div>
            </dl>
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
                      {[
                        row.revenue,
                        row.operatingProfit,
                        row.cashIn,
                        row.cashOut,
                        row.closingCash,
                      ].map((value, index) => (
                        <td key={index}>{amount(value)}</td>
                      ))}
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
