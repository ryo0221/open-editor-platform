import { useMemo, useState, type ReactNode } from 'react';
import {
  evaluateFinance,
  breakEvenQuantity,
  financeLimits,
  financeCurrency,
  summarizeFinance,
  type Driver,
  type DriverMeaning,
  type FinanceContent,
  type FinanceEdit,
  type Formula,
  type InputValue,
  type ProcessBinding,
  type Value,
} from '@editor-platform/business-finance-core';
import { EditorInputs } from '@editor-platform/editor-core';
import { BufferedNumber } from '@editor-platform/editor-ui/buffered-number';
import { Sensitivity } from './sensitivity';
import { FinanceFormula } from './formula';
import { FinanceTrend } from './trend';
import './styles.css';

export interface BusinessFinanceSurfaceProps {
  content: FinanceContent;
  readOnly?: boolean;
  inputs?: EditorInputs;
  relatedAnalysis?: ReactNode;
  prepareEdit(edits: FinanceEdit[]): () => boolean;
}

const driverNames = new Map([
  ['opening', '開始時資金'],
  ['price', '契約単価'],
  ['quantity', '契約数'],
  ['unit-cost', '契約あたりの変動費'],
  ['fixed', '固定費'],
]);
const meaningNames: Record<DriverMeaning, string> = {
  'gross-avoidable-cash': '業務改善の回避可能支出（採用値）',
  'incremental-operating-cash': '業務改善の追加運用費（採用値）',
};
function driverName(driver: Driver) {
  return driver.meaning ? meaningNames[driver.meaning] : (driverNames.get(driver.id) ?? driver.id);
}
const metricNames: Record<ProcessBinding['selector']['metricId'], string> = {
  'avoidable-labor-cost': '回避可能人件費',
  'incremental-operating-cost': '追加運用費',
};

function BindingDetails({ binding }: { binding: ProcessBinding }) {
  return (
    <dl className="business-finance-binding" aria-label="採用した値の出典">
      <div>
        <dt>引用元</dt>
        <dd>
          業務プロセス {binding.pin.artifactId} · 版 {binding.pin.revision}
        </dd>
      </div>
      <div>
        <dt>比較と指標</dt>
        <dd>
          {binding.selector.comparisonId} · {metricNames[binding.selector.metricId]}
        </dd>
      </div>
      <div>
        <dt>対象月と単位</dt>
        <dd>
          {binding.selector.periodKey} · {binding.unit}
        </dd>
      </div>
      {binding.economicEventIds && (
        <div>
          <dt>内訳の費目ID</dt>
          <dd>{binding.economicEventIds.join(', ')}</dd>
        </div>
      )}
      <div>
        <dt>計算根拠</dt>
        <dd>
          <code title={binding.basis.basisHash}>{binding.basis.basisHash.slice(0, 12)}</code> ·{' '}
          {binding.basis.engineVersion}
        </dd>
      </div>
    </dl>
  );
}

/** Comma or space separated IDs, normalized to the model's sorted unique form. */
function parseEventIds(text: string) {
  const ids = [...new Set(text.split(/[\s,、]+/).filter(Boolean))].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  return ids.length ? ids : undefined;
}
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

/** A calculated decimal with thousands separators; the digits themselves are unchanged. */
/** The currency as written on screen: 円 for JPY (the editor speaks Japanese), the code otherwise. */
export const currencyLabel = (code: string) => (code === 'JPY' ? '円' : code);

export function groupDecimal(decimal: string) {
  const match = /^(-?)(\d+)(\.\d+)?$/.exec(decimal);
  if (!match) return decimal;
  const [, sign, whole, fraction = ''] = match;
  return `${sign}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${fraction}`;
}

function amount(value: Value) {
  if (value.state === 'unknown') return '未入力';
  if (value.state === 'error') return `計算不可（${value.code}）`;
  if (!('decimal' in value)) throw new Error('Invalid value');
  const shown = groupDecimal(value.decimal);
  return value.state === 'estimated' ? `${shown}（推定）` : shown;
}

function displayUnit(unit: string, money: FinanceContent['money']) {
  const currency = financeCurrency(money);
  if (unit === 'count') return '件';
  if (unit === 'hour') return '時間';
  if (unit === 'minute') return '分';
  if (unit === currency) return currencyLabel(money.currency);
  if (unit === `${currency}/count`) return `${currencyLabel(money.currency)}/件`;
  return unit;
}

function cashShortage(value: Value) {
  return 'decimal' in value && value.decimal.startsWith('-');
}

const nonnegativeSubscriptionDrivers = new Set(['price', 'unit-cost', 'fixed']);

function matchesUnitCost(formula: Formula | undefined, driver: string) {
  if (!formula || formula.expression.op !== 'multiply' || formula.reads.length !== 2) return false;
  const { left, right } = formula.expression;
  if (left.op !== 'field' || right.op !== 'field') return false;
  const referenced = formula.reads.filter(
    (read) => read.lag === 0 && [left.id, right.id].includes(read.id),
  );
  return (
    referenced.some((read) => read.seriesId === 'quantity') &&
    referenced.some((read) => read.seriesId === driver)
  );
}

function linearBreakEvenDrivers(content: FinanceContent) {
  const account = (kind: 'revenue' | 'variableCost') =>
    content.accounts.find((item) => item.kind === kind)?.seriesId;
  if (
    content.accounts.length === 3 &&
    content.accounts.some((item) => item.kind === 'fixedCost' && item.seriesId === 'fixed') &&
    content.drivers.some((driver) => driver.id === 'fixed') &&
    matchesUnitCost(
      content.formulas.find((formula) => formula.id === account('revenue')),
      'price',
    ) &&
    matchesUnitCost(
      content.formulas.find((formula) => formula.id === account('variableCost')),
      'unit-cost',
    )
  ) {
    const price = content.drivers.find((driver) => driver.id === 'price');
    const cost = content.drivers.find((driver) => driver.id === 'unit-cost');
    const quantity = content.drivers.find((driver) => driver.id === 'quantity');
    if (price && cost && quantity) return { price, cost, quantity };
  }
}

const errorMessages: Record<string, string> = {
  'duplicate-cost-event':
    '同じ月に同じ費目IDが二重に計上されます。前提か採用値のどちらかで計上してください。',
  'invalid-economic-events': '費目IDは英数字とハイフンなどで、20件まで指定してください。',
  'unbound-operating-cost':
    '追加運用費の採用値には手入力できません。業務プロセスから採用してください。',
  'process-binding-override': '採用値はシナリオで上書きできません。',
  'process-binding-requires-adoption':
    '採用値は業務プロセスの保存版からの採用操作でのみ追加できます。',
};
function describeError(e: unknown) {
  if (e instanceof Error && 'code' in e && typeof e.code === 'string' && errorMessages[e.code])
    return `${errorMessages[e.code]}（${e.message}）`;
  return e instanceof Error ? e.message : String(e);
}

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
  relatedAnalysis,
  prepareEdit,
}: BusinessFinanceSurfaceProps) {
  const [scenarioId, setScenario] = useState('');
  const [driverId, setDriver] = useState('quantity');
  const [selectedMonth, setMonth] = useState('');
  const [comparing, setComparing] = useState(false);
  const [error, setError] = useState('');
  const [newScenario, setNewScenario] = useState('');
  const [grain, setGrain] = useState<'month' | 'quarter' | 'year'>('month');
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
  const rows =
    result.data && grain !== 'month'
      ? summarizeFinance(result.data, content.calendar.fiscalStartMonth, grain)
      : months;
  const periodKey = driver?.kind === 'constant' ? '*' : month;
  const override = scenario?.overrides.find(
    (cell) => cell.driverId === driver?.id && cell.periodKey === periodKey,
  );
  const source =
    override?.value ?? driver?.inputs.find((cell) => cell.periodKey === periodKey)?.value;
  const binding = source && 'processBinding' in source ? source.processBinding : undefined;
  // Adopted values change only through a new adoption, and operating totals only by adoption.
  const adoptedOnly = binding !== undefined || driver?.meaning === 'incremental-operating-cash';
  const [eventText, setEventText] = useState<{ driverId: string; text: string }>();
  const eventDraft =
    eventText?.driverId === driver?.id
      ? eventText.text
      : (driver?.economicEventIds?.join(', ') ?? '');
  const breakEven = useMemo(() => {
    const drivers = linearBreakEvenDrivers(content);
    if (!result.data || !summary || !drivers) return undefined;
    const quantityUnit = drivers.quantity.unit;
    const label = quantityUnit === 'count' ? '損益分岐の契約数' : '損益分岐点';
    const monthIndex = result.data.months.indexOf(summary);
    const values = ['price', 'unit-cost', 'fixed'].map(
      (id) => result.data?.series.find((series) => series.id === id)?.values[monthIndex],
    );
    const [price, variable, fixed] = values;
    if (
      !price ||
      !variable ||
      !fixed ||
      !('decimal' in price) ||
      !('decimal' in variable) ||
      !('decimal' in fixed)
    )
      return { label, value: '前提を確認してください' };
    try {
      const computed = breakEvenQuantity(
        { decimal: price.decimal, unit: drivers.price.unit },
        { decimal: variable.decimal, unit: drivers.cost.unit },
        fixed.decimal,
        quantityUnit,
        content.money,
      );
      return {
        label,
        value:
          computed.state === 'known'
            ? `${computed.decimal} ${displayUnit(quantityUnit, content.money)}${values.some((value) => value?.state === 'estimated') ? '（推定）' : ''}`
            : '限界利益が0以下',
      };
    } catch {
      return { label, value: '前提を確認してください' };
    }
  }, [content, result.data, summary]);

  function leaveField(next: () => void) {
    try {
      fieldInputs.flush();
      next();
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  function commitEdit(edit: () => () => boolean) {
    if (readOnly) return false;
    try {
      fieldInputs.assertNoPendingInput();
      if (!edit()()) throw new Error('変更を反映できませんでした。');
      setError('');
      return true;
    } catch (e) {
      setError(describeError(e));
      return false;
    }
  }

  function clearOverride() {
    if (!scenario || !override) return;
    commitEdit(() =>
      prepareEdit([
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
      ]),
    );
  }
  function validateSampleInput(text: string) {
    if (content.id === 'subscriptions' && driver && text) {
      if (driver.id === 'quantity' && driver.unit === 'count' && !/^(0|[1-9]\d*)$/.test(text))
        throw new Error('サンプルの契約数は0以上の整数で入力してください。');
      if (
        nonnegativeSubscriptionDrivers.has(driver.id) &&
        driver.unit.startsWith('currency:') &&
        text.startsWith('-')
      )
        throw new Error('サンプルの単価と費用は0以上で入力してください。');
    }
  }

  function updateDriver(text: string) {
    if (!driver || !periodKey) throw new Error('前提と期間を選択してください。');
    validateSampleInput(text);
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
        <details>
          <summary>シナリオを管理</summary>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const id = newScenario.trim();
              if (!id || content.scenarios.length >= financeLimits.scenarios) return;
              if (
                commitEdit(() => {
                  if (content.scenarios.some((item) => item.id === id))
                    throw new Error('異なるシナリオIDを入力してください。');
                  return prepareEdit([
                    { type: 'putScenario', scenario: { id, overrides: scenario?.overrides ?? [] } },
                  ]);
                })
              ) {
                setScenario(id);
                setNewScenario('');
              }
            }}
          >
            <label>
              新しいシナリオID
              <input
                value={newScenario}
                disabled={readOnly}
                maxLength={60}
                placeholder="growth-2027"
                onChange={(event) => setNewScenario(event.currentTarget.value)}
              />
            </label>
            <small>
              半角英数字とハイフンなどのIDを指定できます。現在のシナリオの上書きだけを複製します。
            </small>
            <button
              type="submit"
              disabled={
                readOnly ||
                !newScenario.trim() ||
                content.scenarios.length >= financeLimits.scenarios
              }
            >
              現在のシナリオから作成
            </button>
          </form>
        </details>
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
                {driverName(item)}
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
            label={driverName(driver)}
            value={source && source.state !== 'unknown' ? source.decimal : ''}
            basis={JSON.stringify([driver.unit, driver.kind, override !== undefined, source])}
            inputs={fieldInputs}
            readOnly={readOnly || adoptedOnly}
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
            {source && 'evidence' in source && source.evidence && (
              <p className="business-finance-input-quality">根拠 {source.evidence}</p>
            )}
            {binding && <BindingDetails binding={binding} />}
            {binding && !scenario && !readOnly && (
              <button
                type="button"
                onClick={() =>
                  commitEdit(() =>
                    prepareEdit([
                      {
                        type: 'setInput',
                        driverId: driver.id,
                        periodKey,
                        value: { state: 'unknown' },
                      },
                    ]),
                  )
                }
              >
                この月の採用を解除
              </button>
            )}
            {adoptedOnly ? (
              <small>
                採用値は業務プロセスの保存版から明示的に採用して変更します。引用元に新しい版ができても自動では変わりません。
              </small>
            ) : (
              !readOnly && <small>数値を変更すると、推定として保存し、根拠欄をクリアします。</small>
            )}
            {!driver.meaning && driver.unit === financeCurrency(content.money) && (
              <form
                className="business-finance-events"
                onSubmit={(event) => {
                  event.preventDefault();
                  const economicEventIds = parseEventIds(eventDraft);
                  const { economicEventIds: _previous, ...rest } = driver;
                  if (
                    commitEdit(() =>
                      prepareEdit([
                        {
                          type: 'putDriver',
                          driver: economicEventIds ? { ...rest, economicEventIds } : rest,
                        },
                      ]),
                    )
                  )
                    setEventText(undefined);
                }}
              >
                <label>
                  この前提が計上する費目ID
                  <input
                    value={eventDraft}
                    disabled={readOnly}
                    placeholder="ai-subscription"
                    onChange={(event) =>
                      setEventText({ driverId: driver.id, text: event.currentTarget.value })
                    }
                  />
                </label>
                <small>同じ月に同じ費目IDを二つの前提や採用値で計上すると、保存できません。</small>
                <button type="submit" disabled={readOnly}>
                  費目IDを設定
                </button>
              </form>
            )}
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
                  {amount(summary.operatingProfit)} {currencyLabel(content.money.currency)}
                </dd>
              </div>
              {breakEven && (
                <div>
                  <dt>
                    {summary.periodKey} {breakEven.label}
                  </dt>
                  <dd>{breakEven.value}</dd>
                </div>
              )}
              <div>
                <dt>{summary.periodKey} 資金残高</dt>
                <dd data-testid="finance-cash">
                  {amount(summary.closingCash)} {currencyLabel(content.money.currency)}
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
                        {summary.periodKey} のシナリオ比較（{currencyLabel(content.money.currency)}
                        ）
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
            {driver && periodKey && month && (
              <Sensitivity
                key={JSON.stringify([scenario?.id, driver.id, periodKey, source])}
                content={content}
                scenarioId={scenario?.id}
                driverId={driver.id}
                periodKey={periodKey}
                month={month}
                current={source && 'decimal' in source ? source.decimal : undefined}
                integer={
                  content.id === 'subscriptions' &&
                  driver.id === 'quantity' &&
                  driver.unit === 'count'
                }
                unit={displayUnit(driver.unit, content.money)}
                readOnly={readOnly}
                validate={validateSampleInput}
                format={amount}
                apply={(value) => {
                  commitEdit(() => updateDriver(value));
                }}
              />
            )}
            <label>
              表の集計単位
              <select
                value={grain}
                onChange={(event) => setGrain(event.currentTarget.value as typeof grain)}
              >
                <option value="month">月次</option>
                <option value="quarter">四半期</option>
                <option value="year">年次</option>
              </select>
            </label>
            <div
              className="business-finance-overflow"
              tabIndex={0}
              aria-label={grain === 'month' ? '月次収支の表' : '集計した収支の表'}
            >
              <table>
                <caption>
                  {grain === 'month' ? '月次' : grain === 'quarter' ? '四半期' : '年次'}
                  損益と資金繰り（{currencyLabel(content.money.currency)}）
                </caption>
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
                  {rows.map((row) => (
                    <tr key={row.periodKey}>
                      <th scope="row">
                        {row.periodKey}
                        {'partial' in row && row.partial ? '（一部期間）' : ''}
                      </th>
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
            <FinanceTrend
              rows={months}
              currency={currencyLabel(content.money.currency)}
              format={amount}
            />
            <FinanceFormula
              key={content.id}
              formulas={content.formulas}
              inputs={fieldInputs}
              readOnly={readOnly}
              switchFormula={leaveField}
              onCancel={() => setError('')}
              apply={(formula) => commitEdit(() => prepareEdit([{ type: 'putFormula', formula }]))}
            />
            {relatedAnalysis}
            {result.data?.unpaid.length ? (
              <details>
                <summary>期間終了後の入出金（{result.data.unpaid.length}件）</summary>
                <ul>
                  {result.data.unpaid.map((item) => (
                    <li key={item.key}>
                      {item.periodKey} {item.direction === 'in' ? '入金' : '出金'}{' '}
                      {amount(item.amount)} {currencyLabel(content.money.currency)}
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
