import { useMemo, useState } from 'react';
import { canonicalJson } from '@editor-platform/artifact-core';
import {
  evaluateComparison,
  type ProcessContent,
  type ProcessEdit,
  type Metric,
} from '@editor-platform/business-process-core';
import type { EditorInputs } from '@editor-platform/editor-core';
import { BufferedNumber } from '@editor-platform/editor-ui/buffered-number';
import { GraphSurface } from '@editor-platform/structured-graph';
import { processGraphProfile, projectProcessVariant } from './projection';
import './styles.css';

export interface BusinessProcessSurfaceProps {
  content: ProcessContent;
  readOnly?: boolean;
  inputs?: EditorInputs;
  prepareEdit(edits: ProcessEdit[]): () => boolean;
  select?(id: string): void;
}

function display(metric?: Metric, suffix = '') {
  if (!metric || metric.state === 'unknown') return '未入力';
  return `${metric.decimal}${suffix}${metric.state === 'estimated' ? '（推定）' : ''}`;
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
  const [error, setError] = useState('');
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
  const graph = useMemo(() => variant && projectProcessVariant(variant), [variant]);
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
      inputs?.flush();
      next();
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  function pick(id: string) {
    leaveField(() => {
      setSelected(id);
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
        <div className="business-process-graph">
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
          />
        </div>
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
        {task?.activity && variant ? (
          <BufferedNumber
            key={task.id}
            label="作業の経過分"
            value={
              task.activity.elapsedMinutes.state === 'unknown'
                ? ''
                : task.activity.elapsedMinutes.decimal
            }
            inputs={inputs}
            readOnly={readOnly}
            onError={setError}
            prepare={(value) =>
              prepareEdit([
                {
                  type: 'putVariant',
                  variant: {
                    ...variant,
                    nodes: variant.nodes.map((node) =>
                      node.id === task.id && node.activity
                        ? {
                            ...node,
                            activity: {
                              ...node.activity,
                              elapsedMinutes: value
                                ? { state: 'estimated', decimal: value }
                                : { state: 'unknown' },
                            },
                          }
                        : node,
                    ),
                  },
                },
              ])
            }
          />
        ) : (
          singleRoute &&
          comparison && (
            <BufferedNumber
              key={comparison.id}
              label="両案の対象件数"
              value={String(comparison.inputs.baseline.totalCases)}
              inputs={inputs}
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
              基準の人の作業 {display(result.baseline.humanMinutes, ' 人分')}、改善案{' '}
              {display(result.candidate.humanMinutes, ' 人分')}
            </p>
            <p>
              ケース経過時間の合計 {display(result.baseline.elapsedMinutes, ' 分')} →{' '}
              {display(result.candidate.elapsedMinutes, ' 分')}
            </p>
            {comparison?.inputs.avoidance.state === 'confirmed' && (
              <p>
                {comparison.inputs.avoidance.condition} · {comparison.inputs.avoidance.evidence}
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
