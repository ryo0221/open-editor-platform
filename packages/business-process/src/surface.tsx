import { useMemo, useState } from 'react';
import { canonicalJson } from '@editor-platform/artifact-core';
import { decimal, divide, formatDecimal, multiply } from '@editor-platform/calculation-core';
import {
  evaluateComparison,
  prepareProcessEdit,
  type Amount,
  type ProcessContent,
  type ProcessEdit,
  type Metric,
} from '@editor-platform/business-process-core';
import { EditorInputs } from '@editor-platform/editor-core';
import { BufferedNumber } from '@editor-platform/editor-ui/buffered-number';
import { GraphSurface } from '@editor-platform/structured-graph';
import {
  processGraphProfile,
  processHiddenTypeCaptions,
  processNodeSize,
  processDrawingHeight,
  processOverlay,
  projectProcessVariant,
} from './projection';
import {
  addParallelTask,
  checkedStructure,
  decisionBranchEdits,
  decisionRoutes,
  forkProcessVariant,
  insertTask,
  removeTask,
  reconnectEdge,
  routeLabels,
  taskLinks,
  taskActor,
  withTaskActor,
  type TaskActor,
} from './structure';
import { RouteAllocation } from './route-controls';
import './styles.css';

export interface BusinessProcessSurfaceProps {
  content: ProcessContent;
  readOnly?: boolean;
  inputs?: EditorInputs;
  prepareEdit(edits: ProcessEdit[]): () => boolean;
  select?(id: string): void;
}

/** Thousands separators for display; the decimal digits are unchanged. */
function grouped(decimal: string) {
  const match = /^(-?)(\d+)(\.\d+)?$/.exec(decimal);
  if (!match) return decimal;
  const [, sign, whole, fraction = ''] = match;
  return `${sign}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${fraction}`;
}

function display(metric?: Amount | Metric, suffix = '', showObserved = false) {
  if (!metric || metric.state === 'unknown') return '未入力';
  const status = metric.state === 'estimated' ? '（推定）' : showObserved ? '（実績）' : '';
  return `${grouped(metric.decimal)}${suffix}${status}`;
}

const sixty = decimal('60');
const hundred = decimal('100');
function personHours(minutes: Metric) {
  if (minutes.state === 'unknown') return '未入力';
  const hours = divide(decimal(minutes.decimal, false), sixty, 12, 'half-even');
  return display({ ...minutes, decimal: formatDecimal(hours) }, ' 人時', true);
}

export function BusinessProcessSurface({
  content,
  readOnly,
  inputs,
  prepareEdit,
  select,
}: BusinessProcessSurfaceProps) {
  const [comparisonId, setComparison] = useState('');
  const [variantId, setVariant] = useState('');
  const [selectedId, setSelected] = useState('');
  const [resourceId, setResource] = useState('');
  const [insertionEdgeId, setInsertionEdge] = useState('');
  const [insertionTitle, setInsertionTitle] = useState('');
  const [sourceRouteId, setSourceRoute] = useState('');
  const [branchTitle, setBranchTitle] = useState('');
  const [branchCases, setBranchCases] = useState('');
  const [parallelTitle, setParallelTitle] = useState('');
  const [destination, setDestination] = useState('');
  const [laneTitle, setLaneTitle] = useState('');
  const [variantTitle, setVariantTitle] = useState('');
  const [error, setError] = useState('');
  const fieldInputs = useMemo(() => inputs ?? new EditorInputs(), [inputs]);
  const comparison =
    content.comparisons.find((c) => c.id === comparisonId) ?? content.comparisons[0];
  const base = content.variants.find((v) => v.id === comparison?.baselineVariantId);
  const alternative = content.variants.find((v) => v.id === comparison?.candidateVariantId);
  const variant =
    content.variants.find((v) => v.id === variantId && (v === base || v === alternative)) ??
    base ??
    content.variants.find((v) => v.id === variantId) ??
    content.variants[0];
  const selected = variant?.nodes.find((node) => node.id === selectedId);
  const task = selected?.kind === 'task' ? selected : undefined;
  const activity = task?.activity;
  const people = activity?.resources.filter((resource) => resource.kind === 'human') ?? [];
  const person = people.find((resource) => resource.resourceId === resourceId);
  const minutes = person?.activeMinutes ?? activity?.elapsedMinutes;
  const normalEdges = variant?.edges.filter((edge) => edge.kind === 'normal') ?? [];
  const insertionEdge = normalEdges.find((edge) => edge.id === insertionEdgeId) ?? normalEdges[0];
  const workload =
    variant && comparison
      ? variant.id === comparison.baselineVariantId
        ? comparison.inputs.baseline
        : comparison.inputs.candidate
      : undefined;
  const sources =
    variant && workload && insertionEdge ? decisionRoutes(variant, workload, insertionEdge.id) : [];
  const source = sources.find((item) => item.routeId === sourceRouteId) ?? sources[0];
  const targets =
    variant?.nodes.filter(
      (node) =>
        node.kind !== 'start' && node.id !== insertionEdge?.from && node.id !== insertionEdge?.to,
    ) ?? [];
  const target = targets.find((node) => node.id === destination);
  const nodeTitles = new Map(variant?.nodes.map((node) => [node.id, node.title]));
  const routeTitles = useMemo(() => variant && routeLabels(variant), [variant]);
  const graph = useMemo(() => variant && projectProcessVariant(variant), [variant]);
  const overlay = useMemo(() => variant && processOverlay(variant), [variant]);
  // The frame grows with the lanes so three or more stay readable instead of shrinking to fit.
  // It takes the taller of the compared variants, so switching between them keeps the scale.
  const drawingHeight = useMemo(
    () =>
      Math.max(
        0,
        ...(comparison ? [base, alternative] : [variant]).map((shown) =>
          shown ? processDrawingHeight(projectProcessVariant(shown)) : 0,
        ),
      ),
    [comparison, base, alternative, variant],
  );
  const report = useMemo(() => {
    if (!comparison) return undefined;
    try {
      return { data: evaluateComparison(content, comparison.id) };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }, [comparison, content]);

  function leaveField(next: () => void) {
    try {
      fieldInputs.flush();
      next();
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  function changeStructure(edits: () => ProcessEdit[], selection: string) {
    if (readOnly) return false;
    try {
      fieldInputs.assertNoPendingInput();
      const apply = prepareEdit(edits());
      if (!apply()) throw new Error('構造の変更を反映できません。');
      setSelected(selection);
      setResource('');
      if (selection) select?.(selection);
      setError('');
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    }
  }
  function pick(id: string) {
    leaveField(() => {
      setSelected(id);
      setResource('');
      select?.(id);
    });
  }
  function updateCases(value: string) {
    if (!comparison || !/^(0|[1-9][0-9]{0,8})$/.test(value))
      throw new Error('件数を整数で入力してください。');
    const totalCases = Number(value);
    const change = (side: typeof comparison.inputs.baseline) => ({
      ...side,
      totalCases,
      counts: [{ routeId: side.counts[0].routeId, cases: totalCases }],
    });
    return prepareEdit([
      {
        type: 'putComparison',
        comparison: {
          ...comparison,
          inputs: {
            ...comparison.inputs,
            baseline: change(comparison.inputs.baseline),
            candidate: change(comparison.inputs.candidate),
          },
        },
      },
    ]);
  }
  function updateTime(value: string) {
    if (!variant || !task || !activity) throw new Error('作業を選択してください。');
    const amount: Amount = value ? { state: 'estimated', decimal: value } : { state: 'unknown' };
    const updated = person
      ? {
          ...activity,
          resources: activity.resources.map((resource) =>
            resource.resourceId === person.resourceId
              ? { ...resource, activeMinutes: amount }
              : resource,
          ),
        }
      : { ...activity, elapsedMinutes: amount };
    return prepareEdit([
      {
        type: 'putVariant',
        variant: {
          ...variant,
          nodes: variant.nodes.map((node) =>
            node.id === task.id ? { ...node, activity: updated } : node,
          ),
        },
      },
    ]);
  }
  const singleRoute =
    comparison?.mode === 'normalized' &&
    comparison.inputs.baseline.counts.length === 1 &&
    comparison.inputs.candidate.counts.length === 1;
  const result = report?.data;
  const metrics = result?.metrics;

  return (
    <section className="business-process-surface" aria-label="業務プロセスの編集">
      <div className="business-process-controls">
        <label>
          比較
          <select
            value={comparison?.id ?? ''}
            onChange={(e) => {
              const id = e.currentTarget.value;
              leaveField(() => {
                setComparison(id);
                setVariant('');
                setSelected('');
                setDestination('');
              });
            }}
          >
            {content.comparisons.map((c) => (
              <option key={c.id} value={c.id}>
                {content.variants.find((v) => v.id === c.baselineVariantId)?.title} →{' '}
                {content.variants.find((v) => v.id === c.candidateVariantId)?.title}
              </option>
            ))}
          </select>
        </label>
        <label>
          表示する案
          <select
            value={variant?.id ?? ''}
            onChange={(e) => {
              const id = e.currentTarget.value;
              leaveField(() => {
                setVariant(id);
                setSelected('');
                setDestination('');
              });
            }}
          >
            {(comparison ? [base, alternative] : content.variants).map(
              (v) =>
                v && (
                  <option value={v.id} key={v.id}>
                    {v.title}
                  </option>
                ),
            )}
          </select>
        </label>
      </div>
      {(error || report?.error) && <p role="alert">{error || report?.error}</p>}
      {graph && (
        <div
          className="business-process-graph"
          style={{ height: `clamp(320px, ${Math.ceil(drawingHeight) + 96}px, 85vh)` }}
        >
          <GraphSurface
            content={graph}
            profile={processGraphProfile}
            stamp={canonicalJson(graph)}
            select={pick}
            selectedId={selected?.id}
            onEdit={() => false}
            readOnly
            showInspector={false}
            initialView="fit"
            fitMinZoom={0.6}
            nodeSize={(node) => processNodeSize(node.type)}
            overlay={overlay}
            hiddenTypeCaptions={processHiddenTypeCaptions}
            sectionHeader="side"
          />
        </div>
      )}
      {variant && (
        <details className="business-process-structure">
          <summary>業務フローの構造を編集</summary>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const title = insertionTitle.trim();
              if (!insertionEdge || !title) return;
              const id = `task-${crypto.randomUUID()}`;
              if (
                changeStructure(
                  () => [
                    {
                      type: 'putVariant',
                      variant: insertTask(variant, insertionEdge.id, id, title),
                    },
                  ],
                  id,
                )
              )
                setInsertionTitle('');
            }}
          >
            <label>
              挿入先の接続
              <select
                value={insertionEdge?.id ?? ''}
                disabled={readOnly || !insertionEdge}
                onChange={(event) => {
                  setInsertionEdge(event.currentTarget.value);
                  setDestination('');
                }}
              >
                {normalEdges.map((edge) => (
                  <option key={edge.id} value={edge.id}>
                    {nodeTitles.get(edge.from)} → {nodeTitles.get(edge.to)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              挿入する作業名
              <input
                value={insertionTitle}
                onChange={(event) => setInsertionTitle(event.currentTarget.value)}
                disabled={readOnly}
              />
            </label>
            <button type="submit" disabled={readOnly || !insertionEdge || !insertionTitle.trim()}>
              作業を挿入
            </button>
            <button
              type="button"
              disabled={readOnly || !task || !taskLinks(variant, task)}
              onClick={() => {
                if (task)
                  changeStructure(
                    () => [
                      {
                        type: 'putVariant',
                        variant: removeTask(variant, task, `link-${crypto.randomUUID()}`),
                      },
                    ],
                    '',
                  );
              }}
            >
              選択した作業を削除
            </button>
          </form>
          <details className="business-process-decision">
            <summary>判断による分岐を追加</summary>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                const title = branchTitle.trim();
                if (!comparison || !insertionEdge || !source || !title) return;
                const id = `branch-${crypto.randomUUID()}`;
                if (
                  changeStructure(
                    () =>
                      decisionBranchEdits(content, comparison.id, variant.id, {
                        edgeId: insertionEdge.id,
                        routeId: source.routeId,
                        id,
                        title,
                        cases: /^(0|[1-9]\d{0,8})$/.test(branchCases) ? Number(branchCases) : NaN,
                      }),
                    id,
                  )
                ) {
                  setBranchTitle('');
                  setBranchCases('');
                }
              }}
            >
              <label>
                分岐元の経路
                <select
                  value={source?.routeId ?? ''}
                  disabled={readOnly || !source}
                  onChange={(event) => setSourceRoute(event.currentTarget.value)}
                >
                  {sources.map((item) => (
                    <option key={item.routeId} value={item.routeId}>
                      {routeTitles?.get(item.routeId)}（{item.cases}件）
                    </option>
                  ))}
                </select>
              </label>
              <label>
                追加経路の作業名
                <input
                  value={branchTitle}
                  disabled={readOnly || !source}
                  onChange={(event) => setBranchTitle(event.currentTarget.value)}
                />
              </label>
              <label>
                追加経路の件数
                <input
                  inputMode="numeric"
                  value={branchCases}
                  disabled={readOnly || !source}
                  onChange={(event) => setBranchCases(event.currentTarget.value)}
                />
              </label>
              <button
                type="submit"
                disabled={readOnly || !source || !branchTitle.trim() || !branchCases}
              >
                分岐を追加
              </button>
            </form>
            <small>
              挿入先の接続で対象を選びます。指定した件数を、元の経路から追加作業を通る経路へ移します。
            </small>
          </details>
          <details className="business-process-decision">
            <summary>並列作業を追加</summary>
            <p>
              図または作業一覧で作業を選びます。同じ案件で両方の作業を行い、両方が終わったら合流します。
            </p>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (!task || !parallelTitle.trim()) return;
                const id = `parallel-${crypto.randomUUID()}`;
                if (
                  changeStructure(
                    () =>
                      checkedStructure(
                        content,
                        addParallelTask(variant, task, id, parallelTitle.trim()),
                      ),
                    id,
                  )
                )
                  setParallelTitle('');
              }}
            >
              <label>
                並列で行う作業名
                <input
                  value={parallelTitle}
                  disabled={readOnly || !task || !taskLinks(variant, task)}
                  onChange={(event) => setParallelTitle(event.currentTarget.value)}
                />
              </label>
              <button
                type="submit"
                disabled={readOnly || !task || !taskLinks(variant, task) || !parallelTitle.trim()}
              >
                並列作業を追加
              </button>
            </form>
          </details>
          <details className="business-process-decision">
            <summary>接続先を変更</summary>
            <p>
              上の接続を選び、新しい行き先を指定します。既存経路の終点や並列の合流までつながる場合に確定できます。
            </p>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (!target || !insertionEdge) return;
                if (
                  changeStructure(
                    () =>
                      checkedStructure(
                        content,
                        reconnectEdge(
                          variant,
                          insertionEdge.id,
                          target.id,
                          `link-${crypto.randomUUID()}`,
                        ),
                      ),
                    target.id,
                  )
                )
                  setDestination('');
              }}
            >
              <label>
                新しい接続先
                <select
                  value={target?.id ?? ''}
                  disabled={readOnly || !insertionEdge}
                  onChange={(event) => setDestination(event.currentTarget.value)}
                >
                  <option value="">選択</option>
                  {targets.map((node) => (
                    <option key={node.id} value={node.id}>
                      {node.title}
                    </option>
                  ))}
                </select>
              </label>
              <button type="submit" disabled={readOnly || !insertionEdge || !target}>
                接続先を変更
              </button>
            </form>
          </details>
          <details className="business-process-decision">
            <summary>担当レーンを追加</summary>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                const title = laneTitle.trim();
                if (!title) return;
                const id = `lane-${crypto.randomUUID()}`;
                if (
                  changeStructure(
                    () => [
                      {
                        type: 'putVariant',
                        variant: { ...variant, lanes: [...variant.lanes, { id, title }] },
                      },
                    ],
                    selected?.id ?? '',
                  )
                )
                  setLaneTitle('');
              }}
            >
              <label>
                担当レーン名
                <input
                  value={laneTitle}
                  disabled={readOnly}
                  onChange={(event) => setLaneTitle(event.currentTarget.value)}
                />
              </label>
              <button type="submit" disabled={readOnly || !laneTitle.trim()}>
                レーンを追加
              </button>
            </form>
          </details>
          {comparison && (
            <details className="business-process-decision">
              <summary>新しい改善案を作成</summary>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  const title = variantTitle.trim();
                  if (!title) return;
                  const id = `variant-${crypto.randomUUID()}`;
                  if (
                    changeStructure(() => forkProcessVariant(variant, comparison, id, title), '')
                  ) {
                    setComparison(`${id}-comparison`);
                    setVariant(id);
                    setVariantTitle('');
                  }
                }}
              >
                <label>
                  改善案の名前
                  <input
                    value={variantTitle}
                    disabled={readOnly}
                    onChange={(event) => setVariantTitle(event.currentTarget.value)}
                  />
                </label>
                <button type="submit" disabled={readOnly || !variantTitle.trim()}>
                  表示中の案を複製
                </button>
              </form>
            </details>
          )}
        </details>
      )}
      {variant && comparison && workload && variant.routes.length > 1 && (
        <RouteAllocation
          key={canonicalJson([variant.id, comparison.id, workload])}
          variant={variant}
          comparison={comparison}
          side={variant.id === comparison.baselineVariantId ? 'baseline' : 'candidate'}
          inputs={fieldInputs}
          readOnly={readOnly}
          onCancel={() => setError('')}
          apply={(edit) =>
            changeStructure(() => {
              const edits = [edit()];
              evaluateComparison(prepareProcessEdit(content, edits).apply(content), comparison.id);
              return edits;
            }, selected?.id ?? '')
          }
        />
      )}
      <div className="business-process-work">
        <label>
          作業を選択
          <select value={task?.id ?? ''} onChange={(e) => pick(e.currentTarget.value)}>
            <option value="">比較条件を編集</option>
            {variant?.nodes
              .filter((node) => node.kind === 'task')
              .map((node) => (
                <option key={node.id} value={node.id}>
                  {node.title}
                </option>
              ))}
          </select>
        </label>
        {variant && selected && (
          <label>
            選択した要素の担当レーン
            <select
              value={selected.laneId ?? ''}
              disabled={readOnly}
              onChange={(event) => {
                const laneId = event.currentTarget.value;
                const assign = { ...selected };
                if (laneId) assign.laneId = laneId;
                else delete assign.laneId;
                changeStructure(
                  () => [
                    {
                      type: 'putVariant',
                      variant: {
                        ...variant,
                        nodes: variant.nodes.map((node) => (node === selected ? assign : node)),
                      },
                    },
                  ],
                  selected.id,
                );
              }}
            >
              <option value="">未割当</option>
              {variant.lanes.map((lane) => (
                <option value={lane.id} key={lane.id}>
                  {lane.title}
                </option>
              ))}
            </select>
          </label>
        )}
        {variant && task && activity && (
          <label>
            担い手
            <select
              value={taskActor(activity)}
              disabled={readOnly}
              onChange={(event) => {
                const actor = event.currentTarget.value as TaskActor;
                changeStructure(
                  () => [
                    {
                      type: 'putVariant',
                      variant: {
                        ...variant,
                        nodes: variant.nodes.map((node) =>
                          node.id === task.id
                            ? { ...node, activity: withTaskActor(activity, actor) }
                            : node,
                        ),
                      },
                    },
                  ],
                  task.id,
                );
              }}
            >
              {taskActor(activity) === 'other' && <option value="other">設備のみ</option>}
              <option value="human">人</option>
              <option value="ai">AI</option>
              <option value="mixed">人＋AI</option>
            </select>
          </label>
        )}
        {task && activity && minutes ? (
          <>
            {people.length > 0 && (
              <label>
                編集する時間
                <select
                  value={person?.resourceId ?? ''}
                  onChange={(event) => {
                    const id = event.currentTarget.value;
                    leaveField(() => setResource(id));
                  }}
                >
                  <option value="">作業の経過時間</option>
                  {people.map((resource) => (
                    <option key={resource.resourceId} value={resource.resourceId}>
                      人の実作業時間（{resource.resourceId}・{resource.count}人）
                    </option>
                  ))}
                </select>
              </label>
            )}
            <BufferedNumber
              key={JSON.stringify([task.id, person?.resourceId])}
              label={person ? '人の実作業分' : '作業の経過分'}
              value={minutes.state === 'unknown' ? '' : minutes.decimal}
              basis={canonicalJson(person ?? minutes)}
              inputs={fieldInputs}
              readOnly={readOnly}
              onError={setError}
              prepare={updateTime}
            />
            <p className="business-process-time-note">
              {person
                ? '1件・1人あたりの分数です。削減工数の計算に使います。変更値は推定として保存します。'
                : '1件あたりの作業の経過分です。変更値は推定として保存します。'}
            </p>
          </>
        ) : (
          singleRoute &&
          comparison && (
            <BufferedNumber
              key={comparison.id}
              label="両案の対象件数"
              value={String(comparison.inputs.baseline.totalCases)}
              basis={canonicalJson(comparison.inputs)}
              inputs={fieldInputs}
              readOnly={readOnly}
              prepare={updateCases}
              onError={setError}
            />
          )
        )}
      </div>
      {result ? (
        <section aria-label="比較結果">
          <h2>比較結果</h2>
          <p>
            {result.baseline.periodKey} · {result.baseline.cases}件 → {result.candidate.periodKey} ·{' '}
            {result.candidate.cases}件
          </p>
          {metrics?.length ? (
            <dl className="business-process-metrics">
              <div>
                <dt>削減工数</dt>
                <dd data-testid="process-saved-hours">
                  {display(
                    metrics.find((m) => m.metricId === 'saved-labor-hours'),
                    ' 人時',
                  )}
                </dd>
              </div>
              <div>
                <dt>回避可能支出</dt>
                <dd data-testid="process-avoidable-cost">
                  {display(
                    metrics.find((m) => m.metricId === 'avoidable-labor-cost'),
                    ` ${content.money.currency}`,
                  )}
                </dd>
              </div>
            </dl>
          ) : null}
          <details>
            <summary>計算の根拠</summary>
            <p>
              実作業を人・AI・設備で分け、ケース経過は件数との積を合計します。回避可能支出は削減した人時、回避単価と回避率で評価します。
            </p>
            <p>
              人の実作業時間の合計。基準 {result.baseline.cases}件{' '}
              {personHours(result.baseline.humanMinutes)}、改善案 {result.candidate.cases}件{' '}
              {personHours(result.candidate.humanMinutes)}
            </p>
            <p>
              ケース経過時間の合計 {display(result.baseline.elapsedMinutes, ' 分')} →{' '}
              {display(result.candidate.elapsedMinutes, ' 分')}
            </p>
            {comparison?.inputs.avoidance.state === 'confirmed' && (
              <>
                <p>
                  確認済みの回避単価 {comparison.inputs.avoidance.hourlyRate}{' '}
                  {content.money.currency}/人時、回避率{' '}
                  {formatDecimal(multiply(decimal(comparison.inputs.avoidance.share), hundred))}%
                </p>
                <p>
                  {comparison.inputs.avoidance.effectiveMonth}から適用。
                  {comparison.inputs.avoidance.condition} · {comparison.inputs.avoidance.evidence}
                </p>
              </>
            )}
            {comparison?.inputs.avoidance.state === 'unconfirmed' && <p>回避条件は未確認です。</p>}
            {comparison && (
              <p>
                追加運用費{' '}
                {display(
                  comparison.inputs.additionalOperatingCost,
                  ` ${content.money.currency}`,
                  true,
                )}
                、 初期投資{' '}
                {display(comparison.inputs.initialInvestment, ` ${content.money.currency}`, true)}
              </p>
            )}
          </details>
        </section>
      ) : (
        !report && <p>比較できる案がありません。</p>
      )}
    </section>
  );
}
