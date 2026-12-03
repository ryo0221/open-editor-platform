import { useMemo, useRef, useState, type ReactNode } from 'react';
import { canonicalJson, newId } from '@editor-platform/artifact-core';
import { compare, decimal } from '@editor-platform/calculation-core';
import type { EditorInputs } from '@editor-platform/editor-core';
import {
  createKpiEvaluator,
  type KpiContent,
  type KpiDefinition,
  type KpiEdit,
  type KpiReading,
  type KpiRunSelection,
  type KpiSeries,
} from '@editor-platform/kpi-tree-core';
import { GraphSurface } from '@editor-platform/structured-graph';
import { kpiCoverageByPopulation } from './coverage';
import { KpiField } from './field';
import { kpiGraphProfile, projectKpiGraph } from './projection';
import { columns, describeFormula, KpiChart, Reading, SeriesTable, unitLabel } from './report';
import './styles.css';

export interface KpiTreeSurfaceProps {
  content: KpiContent;
  inputs: EditorInputs;
  prepareEdit(edits: KpiEdit[]): () => boolean;
  readOnly?: boolean;
  trialMetricId?: string;
  onSelection?(metricId: string): void;
  renderPublication?(selection: KpiPublicationSelection): ReactNode;
}

export type KpiPublicationSelection = Omit<KpiRunSelection, 'series'>;

type EditMode = 'name' | 'target' | 'trial' | 'add';
type Tab = 'ツリー' | '指標一覧' | '時系列';
const tabs: Tab[] = ['ツリー', '指標一覧', '時系列'];
const roles = { kgi: '経営目標', kpi: 'KPI', activity: '活動指標' };
const unselectedScope = '集計範囲が未選択です。';

function calendarMonths(calendar: KpiContent['calendar']) {
  const [year, month] = calendar.firstMonth.split('-').map(Number);
  return Array.from({ length: calendar.monthCount }, (_, index) => {
    const offset = month - 1 + index;
    return (
      String(year + Math.floor(offset / 12)).padStart(4, '0') +
      '-' +
      String((offset % 12) + 1).padStart(2, '0')
    );
  });
}

function missesTarget(
  definition: KpiDefinition,
  actual: KpiReading | undefined,
  target: KpiReading | undefined,
) {
  if (actual?.state !== 'known' || target?.state !== 'known') return false;
  const order = compare(decimal(actual.decimal, false), decimal(target.decimal, false));
  return definition.direction === 'higher'
    ? order < 0
    : definition.direction === 'lower' && order > 0;
}

export function KpiTreeSurface({
  content,
  inputs,
  prepareEdit,
  readOnly,
  trialMetricId,
  onSelection,
  renderPublication,
}: KpiTreeSurfaceProps) {
  const [tab, setTab] = useState<Tab>('ツリー');
  const [month, setMonth] = useState('');
  const [metricId, setMetric] = useState('');
  const [scenarioId, setScenario] = useState('');
  const [scopes, setScopes] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [mode, setMode] = useState<EditMode>();
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const months = useMemo(() => calendarMonths(content.calendar), [content.calendar]);
  const period = months.includes(month) ? month : months[0];
  const byId = useMemo(
    () => new Map(content.definitions.map((definition) => [definition.id, definition])),
    [content.definitions],
  );
  const coverage = useMemo(() => kpiCoverageByPopulation(content, scopes), [content, scopes]);
  const selected = content.metrics.find(({ id }) => id === metricId) ?? content.metrics[0];
  const definition = selected && byId.get(selected.activeDefinitionId);
  const selectedCoverage = definition && coverage.get(definition.populationId);
  const scope = selectedCoverage?.selected;
  const scenario = content.scenarios.find(({ id }) => id === scenarioId) ?? content.scenarios[0];
  const graph = useMemo(() => projectKpiGraph(content, collapsed), [content, collapsed]);
  const graphStamp = useMemo(() => canonicalJson(graph), [graph]);
  const graphVisible = new Set(graph.nodes.map(({ id }) => id));
  const evaluate = useMemo(() => createKpiEvaluator(content), [content]);
  const goal = content.metrics.find(({ role }) => role === 'kgi') ?? content.metrics[0];
  const goalDefinition = goal && byId.get(goal.activeDefinitionId);
  const trialMetric = content.metrics.find(({ id, activeDefinitionId }) => {
    if (id !== trialMetricId) return false;
    const definition = byId.get(activeDefinitionId);
    const selectedCoverage = definition && coverage.get(definition.populationId);
    const scope = selectedCoverage?.selected;
    return scenario?.overrides.some(
      (entry) =>
        entry.definitionId === activeDefinitionId &&
        entry.periodKey === period &&
        entry.coverageKey === scope?.key,
    );
  });

  function slotValue(definition: KpiDefinition, series: KpiSeries, month: string, trial = false) {
    const targetScope = coverage.get(definition.populationId)?.selected;
    if (!targetScope || (trial && !scenario)) return undefined;
    return evaluate.month({
      definitionId: definition.id,
      coverageKey: targetScope.key,
      periodKey: month,
      series,
      ...(trial && scenario ? { scenarioId: scenario.id } : {}),
    });
  }

  function readings(definition: KpiDefinition, month: string) {
    return [
      slotValue(definition, 'target', month),
      slotValue(definition, 'actual', month),
      slotValue(definition, 'forecast', month),
      slotValue(definition, 'forecast', month, true),
    ];
  }

  function leave(next: () => void) {
    try {
      inputs.flush();
      setError('');
      setMode(undefined);
      next();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  function focusMetric(id: string) {
    setMetric(id);
    if (!graphVisible.has(id)) setCollapsed(new Set());
    onSelection?.(id);
  }

  function chooseMetric(id: string) {
    if (id && id !== selected?.id) leave(() => focusMetric(id));
  }

  const override = scenario?.overrides.find(
    (entry) =>
      entry.definitionId === definition?.id &&
      entry.periodKey === period &&
      entry.coverageKey === scope?.key,
  );
  const observation = content.observations.find(
    (entry) =>
      entry.series === 'target' &&
      entry.definitionId === definition?.id &&
      entry.periodKey === period &&
      entry.coverageKey === scope?.key,
  );

  function applyEdits(edits: KpiEdit[]) {
    if (readOnly) throw new Error('閲覧専用のため変更できません。');
    return prepareEdit(edits);
  }

  function prepareField(raw: string) {
    const value = raw.trim();
    if (mode === 'name' && selected) {
      if (!value) throw new Error('名前を入力してください。');
      return applyEdits([
        { type: 'put', collection: 'metrics', item: { ...selected, name: value } },
      ]);
    }
    if (mode === 'add' && selected && definition) {
      if (!value) throw new Error('指標の名前を入力してください。');
      const id = newId('metric');
      return applyEdits([
        {
          type: 'put',
          collection: 'metrics',
          item: { id, name: value, role: 'activity', description: '', activeDefinitionId: id },
        },
        {
          type: 'put',
          collection: 'definitions',
          item: {
            id,
            metricId: id,
            unit: 'count',
            meaning: id,
            valueKind: 'flow',
            rollup: { kind: 'sum' },
            direction: 'higher',
            populationId: definition.populationId,
          },
        },
        {
          type: 'put',
          collection: 'displayLinks',
          item: {
            id: newId('link'),
            parentId: selected.id,
            childId: id,
            order: content.displayLinks.length,
          },
        },
      ]);
    }
    if (!definition || !scope) throw new Error('編集する指標と範囲を選択してください。');
    try {
      decimal(value);
    } catch {
      throw new Error('数値を半角の十進表記で入力してください。');
    }
    if (mode === 'trial' && override && scenario) {
      if (definition.unit === 'minute' && decimal(value).coefficient < 0n)
        throw new Error('処理時間は0分以上を入力してください。');
      const evidenceId = newId('evidence');
      return applyEdits([
        {
          type: 'put',
          collection: 'evidence',
          item: {
            id: evidenceId,
            kind: 'manual',
            note: `${period}の${selected?.name}を試算の推定値として入力。`,
          },
        },
        {
          type: 'put',
          collection: 'scenarios',
          item: {
            ...scenario,
            overrides: scenario.overrides.map((entry) =>
              entry === override
                ? {
                    ...entry,
                    datum: { state: 'known', decimal: value, quality: 'estimated', evidenceId },
                  }
                : entry,
            ),
          },
        },
      ]);
    }
    if (mode !== 'target') throw new Error('この指標に編集できる試算の前提がありません。');
    const evidenceId = newId('evidence');
    return applyEdits([
      {
        type: 'put',
        collection: 'evidence',
        item: {
          id: evidenceId,
          kind: 'manual',
          note: `${period}の${selected?.name}の目標を入力。`,
        },
      },
      {
        type: 'put',
        collection: 'observations',
        item: {
          id: observation?.id ?? newId('target'),
          definitionId: definition.id,
          periodKey: period,
          coverageKey: scope.key,
          series: 'target',
          datum: { state: 'known', decimal: value, quality: 'planned', evidenceId },
        },
      },
    ]);
  }

  function removeMetric() {
    if (!selected) return;
    leave(() => {
      try {
        const ids = new Set(
          content.definitions
            .filter(({ metricId }) => metricId === selected.id)
            .map(({ id }) => id),
        );
        const edits: KpiEdit[] = [
          { type: 'remove', collection: 'metrics', id: selected.id },
          ...[...ids].map((id): KpiEdit => ({ type: 'remove', collection: 'definitions', id })),
          ...content.displayLinks
            .filter(({ parentId, childId }) => parentId === selected.id || childId === selected.id)
            .map(({ id }): KpiEdit => ({ type: 'remove', collection: 'displayLinks', id })),
          ...content.observations
            .filter(({ definitionId }) => ids.has(definitionId))
            .map(({ id }): KpiEdit => ({ type: 'remove', collection: 'observations', id })),
        ];
        if (applyEdits(edits)()) {
          setMetric('');
          setNotice('指標を削除しました。');
        }
      } catch {
        setError(
          'この指標に計算式、試算、施策などの参照が残っているか、削除できる変更の上限を超えています。',
        );
      }
    });
  }

  const selectedReadings = definition ? readings(definition, period) : [];
  const topScope = goalDefinition && coverage.get(goalDefinition.populationId)?.selected;
  const topReadings = topScope && goalDefinition ? readings(goalDefinition, period) : [];
  const cited = new Set(
    selectedReadings.flatMap((reading) => (reading?.state === 'known' ? reading.evidenceIds : [])),
  );
  const evidence = content.evidence.filter(({ id }) => cited.has(id));
  const parents = content.displayLinks.filter(({ childId }) => childId === selected?.id);
  const children = content.displayLinks.filter(({ parentId }) => parentId === selected?.id);
  const fieldValue =
    mode === 'name'
      ? (selected?.name ?? '')
      : mode === 'trial'
        ? override?.datum.state === 'known'
          ? override.datum.decimal
          : ''
        : mode === 'target' && observation?.datum.state === 'known'
          ? observation.datum.decimal
          : '';
  const isPercent = definition?.unit === 'dimensionless' && definition.valueKind === 'ratio';
  const unit = definition ? unitLabel(definition.unit) : '';
  const fieldLabel =
    mode === 'name'
      ? '指標名'
      : mode === 'add'
        ? '追加する活動指標の名前'
        : (mode === 'trial' ? '試算値' : '目標値') +
          (isPercent ? '（小数。0.1 = 10%）' : unit ? `（${unit}）` : '');

  return (
    <section className="kpi-editor" aria-label="KPIツリー編集">
      <header className="kpi-header">
        <div>
          <h1>KPIツリー</h1>
        </div>
        <div className="kpi-actions">
          <label>
            対象月
            <select
              value={period}
              onChange={(event) => {
                const next = event.currentTarget.value;
                leave(() => setMonth(next));
              }}
            >
              {months.map((key) => (
                <option key={key}>{key}</option>
              ))}
            </select>
          </label>
          {scenario && (
            <label>
              試算シナリオ
              <select
                value={scenario.id}
                onChange={(event) => {
                  const next = event.currentTarget.value;
                  leave(() => setScenario(next));
                }}
              >
                {content.scenarios.map(({ id, label }) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {trialMetric && scenario && !readOnly && (
            <button
              className="kpi-primary"
              type="button"
              onClick={() =>
                leave(() => {
                  focusMetric(trialMetric.id);
                  setMode('trial');
                })
              }
            >
              試算を編集
            </button>
          )}
        </div>
      </header>

      {goal && goalDefinition && (
        <section className="kpi-summary" aria-label={goal.name}>
          <div className="kpi-summary-heading">
            <button
              type="button"
              className="kpi-title-button"
              onClick={() => chooseMetric(goal.id)}
            >
              {goal.name}
            </button>
            {missesTarget(goalDefinition, topReadings[1], topReadings[0]) && (
              <span className="kpi-warning">目標未達</span>
            )}
          </div>
          <p className="kpi-context">集計範囲 {topScope?.label ?? '未選択'}</p>
          {topScope ? (
            <dl>
              {columns.map((label, index) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd data-series={label}>
                    <Reading reading={topReadings[index]} definition={goalDefinition} />
                  </dd>
                </div>
              ))}
            </dl>
          ) : (
            <p>{unselectedScope}</p>
          )}
        </section>
      )}

      {error && (
        <p className="kpi-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="kpi-notice" role="status">
          {notice}
        </p>
      )}
      <nav className="kpi-tabs" aria-label="表示切替">
        {tabs.map((label) => (
          <button
            type="button"
            key={label}
            aria-pressed={tab === label}
            onClick={() => leave(() => setTab(label))}
          >
            {label}
          </button>
        ))}
      </nav>
      <div className="kpi-work">
        <div className="kpi-view">
          {tab === 'ツリー' && (
            <>
              <div className="kpi-graph">
                <GraphSurface
                  content={graph}
                  profile={kpiGraphProfile}
                  stamp={graphStamp}
                  select={chooseMetric}
                  selectedId={selected?.id}
                  onEdit={() => false}
                  readOnly
                  showInspector={false}
                  initialView="fit"
                  fitMinZoom={0.42}
                  locale="ja"
                />
              </div>
              <ul aria-label="ツリーに表示する指標" className="kpi-outline">
                {content.metrics
                  .filter(({ id }) => graphVisible.has(id))
                  .map((metric) => {
                    const branch = content.displayLinks.some(
                      ({ parentId }) => parentId === metric.id,
                    );
                    return (
                      <li key={metric.id}>
                        <button
                          type="button"
                          aria-pressed={selected?.id === metric.id}
                          onClick={() => chooseMetric(metric.id)}
                        >
                          {metric.name}
                        </button>
                        {branch && (
                          <button
                            type="button"
                            aria-expanded={!collapsed.has(metric.id)}
                            aria-label={
                              metric.name + (collapsed.has(metric.id) ? 'を展開' : 'を折りたたむ')
                            }
                            onClick={() =>
                              leave(() =>
                                setCollapsed((current) => {
                                  const next = new Set(current);
                                  if (!next.delete(metric.id)) next.add(metric.id);
                                  return next;
                                }),
                              )
                            }
                          >
                            {collapsed.has(metric.id) ? '展開' : '折りたたむ'}
                          </button>
                        )}
                      </li>
                    );
                  })}
              </ul>
            </>
          )}
          {tab === '指標一覧' && (
            <div className="kpi-scroll">
              <table>
                <thead>
                  <tr>
                    <th scope="col">指標</th>
                    <th scope="col">集計範囲</th>
                    {columns.map((label) => (
                      <th key={label} scope="col">
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {content.metrics.map((metric) => {
                    const item = byId.get(metric.activeDefinitionId)!;
                    const itemScope = coverage.get(item.populationId)?.selected;
                    return (
                      <tr key={metric.id}>
                        <th scope="row">
                          <button
                            type="button"
                            aria-pressed={metric.id === selected?.id}
                            onClick={() => chooseMetric(metric.id)}
                          >
                            {metric.name}
                          </button>
                        </th>
                        <td>{itemScope?.label ?? '未選択'}</td>
                        {itemScope ? (
                          readings(item, period).map((reading, index) => (
                            <td key={columns[index]}>
                              <Reading reading={reading} definition={item} />
                            </td>
                          ))
                        ) : (
                          <td colSpan={columns.length}>{unselectedScope}</td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {tab === '時系列' && definition && (
            <div className="kpi-scroll">
              <h2>{selected?.name}</h2>
              <p className="kpi-context">集計範囲 {scope?.label ?? '未選択'}</p>
              {scope ? (
                <>
                  <KpiChart
                    rows={months.map((month) => ({
                      period: month,
                      readings: readings(definition, month),
                    }))}
                  />
                  <SeriesTable
                    rows={months.map((month) => ({
                      period: month,
                      readings: readings(definition, month),
                    }))}
                    definition={definition}
                  />
                </>
              ) : (
                <p>{unselectedScope}</p>
              )}
            </div>
          )}
        </div>
        {selected && definition && (
          <aside className="kpi-inspector" aria-label="選択した指標">
            <p className="kpi-context">{roles[selected.role]}</p>
            <h2 ref={heading} tabIndex={-1}>
              {selected.name}
            </h2>
            <label className="kpi-scope-control">
              集計範囲
              <select
                value={scope?.key ?? ''}
                disabled={!selectedCoverage?.options.length}
                onChange={(event) => {
                  const key = event.currentTarget.value;
                  leave(() =>
                    setScopes((previous) => new Map(previous).set(definition.populationId, key)),
                  );
                }}
              >
                <option value="">範囲を選択</option>
                {selectedCoverage?.options.map(({ key, label }) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            {selected.description && <p>{selected.description}</p>}
            {scope ? (
              <dl className="kpi-inspector-values">
                {columns.map((label, index) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>
                      <Reading reading={selectedReadings[index]} definition={definition} />
                    </dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p>{unselectedScope}</p>
            )}
            <details>
              <summary>計算式と根拠</summary>
              <p>{describeFormula(definition, content)}</p>
              {evidence.length > 0 ? (
                <ul>
                  {evidence.map(({ id, note, locator }) => (
                    <li key={id}>
                      {note}
                      {locator && <span> {locator}</span>}
                    </li>
                  ))}
                </ul>
              ) : (
                <p>この月に表示できる入力根拠はありません。</p>
              )}
            </details>
            {scope &&
              renderPublication?.({
                metricId: selected.id,
                definitionId: definition.id,
                periodKey: period,
                coverageKey: scope.key,
                calendarId: content.calendar.id,
                timezone: content.calendar.timezone,
                ...(scenario && { scenarioId: scenario.id }),
              })}
            {(parents.length > 0 || children.length > 0) && (
              <details>
                <summary>上下の指標</summary>
                {(
                  [
                    ['上位', parents.map(({ parentId }) => parentId)],
                    ['下位', children.map(({ childId }) => childId)],
                  ] as const
                ).map(
                  ([label, ids]) =>
                    ids.length > 0 && (
                      <div key={label} className="kpi-related">
                        <span>{label}</span>
                        {ids.map((id) => (
                          <button key={id} type="button" onClick={() => chooseMetric(id)}>
                            {content.metrics.find((item) => item.id === id)?.name}
                          </button>
                        ))}
                      </div>
                    ),
                )}
              </details>
            )}
            {!readOnly &&
              (mode ? (
                <KpiField
                  key={[selected.id, period, scenario?.id, scope?.key, mode].join('/')}
                  value={fieldValue}
                  label={fieldLabel}
                  scopeLabel={mode === 'trial' || mode === 'target' ? scope?.label : undefined}
                  action={
                    mode === 'trial' ? '試算を反映' : mode === 'add' ? '追加する' : '変更を反映'
                  }
                  numeric={mode === 'trial' || mode === 'target'}
                  snapshot={content}
                  inputs={inputs}
                  prepare={prepareField}
                  complete={() => {
                    setMode(undefined);
                    setError('');
                  }}
                  onError={setError}
                />
              ) : (
                <div className="kpi-actions kpi-inspector-actions">
                  {override && (
                    <button type="button" onClick={() => setMode('trial')}>
                      試算値を変更
                    </button>
                  )}
                  <button type="button" disabled={!scope} onClick={() => setMode('target')}>
                    目標を編集
                  </button>
                  <button type="button" onClick={() => setMode('name')}>
                    名前を編集
                  </button>
                  <button type="button" onClick={() => setMode('add')}>
                    下位に活動指標を追加
                  </button>
                  <button type="button" onClick={removeMetric}>
                    指標を削除
                  </button>
                </div>
              ))}
          </aside>
        )}
      </div>
      {!selected && <p>この成果物に指標はありません。</p>}
    </section>
  );
}
