import { useEffect, useRef, useState } from 'react';
import {
  assertProcessContent,
  type ProcessBindingMetricId,
  type ProcessBoundValue,
} from '@editor-platform/business-process-core';
import { shiftMonth, type FinanceContent } from '@editor-platform/business-finance-core';
import {
  describeAdoptionError,
  inspectProcessAdoptions,
  prepareProcessAdoption,
} from '../../app/process-investment';
import type { SurfaceHost } from '../surface-host';

const metricLabels: Record<ProcessBindingMetricId, string> = {
  'avoidable-labor-cost': '回避可能人件費（総額）',
  'incremental-operating-cost': '追加運用費',
};

type Adoptions = Awaited<ReturnType<typeof inspectProcessAdoptions>>;

/** Explicitly adopt one saved process value into the same month of the finance plan. */
const currencyLabel = (code: string) => (code === 'JPY' ? '円' : code);

export function ProcessAdoption({ host, content }: { host: SurfaceHost; content: FinanceContent }) {
  const [sourceId, setSource] = useState('');
  const [versionId, setVersion] = useState('');
  const [comparisonId, setComparison] = useState('');
  const [metricId, setMetric] = useState<ProcessBindingMetricId>('avoidable-labor-cost');
  const [eventText, setEventText] = useState('');
  const [allowEstimated, setAllowEstimated] = useState(false);
  const [preview, setPreview] = useState<ProcessBoundValue>();
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [adoptions, setAdoptions] = useState<Adoptions>([]);
  const request = useRef(0);
  const read = (id: string) => host.savedRecords.current.get(id);
  const sources = host.records.filter(
    (record) => record.kind === 'business-process' && read(record.id)?.versions.length,
  );
  const source = sources.find((record) => record.id === sourceId);
  const versions = (source && read(source.id)?.versions) || [];
  const version = versions.find((item) => item.versionId === versionId);
  const candidates = (() => {
    const value = version?.content;
    if (!value) return [];
    try {
      assertProcessContent(value);
      return value.comparisons
        .filter((item) => item.mode === 'normalized')
        .map((item) => ({
          id: item.id,
          period: item.inputs.baseline.periodKey,
          label: [item.baselineVariantId, item.candidateVariantId]
            .map((id) => value.variants.find((variant) => variant.id === id)?.title)
            .join(' → '),
        }));
    } catch {
      return [];
    }
  })();
  const comparison = candidates.find((item) => item.id === comparisonId);
  const eventIds = [...new Set(eventText.split(/[\s,、]+/).filter(Boolean))];
  const contentKey = JSON.stringify(content.drivers);
  const savedKey = JSON.stringify(
    sources.map((record) => [record.id, read(record.id)?.versions.length]),
  );

  useEffect(
    () => () => {
      // Leaving this finance artifact cancels a pending check so it cannot apply elsewhere.
      request.current++;
    },
    [],
  );

  useEffect(() => {
    let live = true;
    void inspectProcessAdoptions(content, read).then((rows) => {
      if (live) setAdoptions(rows);
    });
    return () => {
      live = false;
    };
    // The saved records live in a ref; the key changes when a version is saved.
  }, [contentKey, savedKey]);

  function requestFor() {
    if (!source || !version || !comparison) return undefined;
    return {
      pin: {
        artifactId: source.id,
        versionId: version.versionId,
        contentHash: version.contentHash,
      },
      selector: { comparisonId: comparison.id, metricId, periodKey: comparison.period },
      allowEstimated,
      ...(metricId === 'incremental-operating-cost' ? { economicEventIds: eventIds } : {}),
    };
  }

  function reset() {
    request.current++;
    setPreview(undefined);
    setError('');
    setStatus('');
  }

  async function check(apply: boolean) {
    const input = requestFor();
    if (!input) return;
    const counter = ++request.current;
    setBusy(true);
    setError('');
    setStatus('');
    try {
      if (apply && !host.flushInputs())
        throw new Error('入力中の値を反映してから採用してください。');
      const prepared = await prepareProcessAdoption(read, host.session?.content, input);
      if (counter !== request.current) return;
      setPreview(prepared.value);
      if (apply) {
        if (!host.execute(prepared.command)) throw new Error('採用を反映できませんでした。');
        setStatus(
          `${input.selector.periodKey} の前提に採用しました。保存版を作成すると採用元とともに残ります。`,
        );
      }
    } catch (err) {
      if (counter === request.current) setError(describeAdoptionError(err));
    } finally {
      if (counter === request.current) setBusy(false);
    }
  }

  const months = new Set(
    Array.from({ length: content.calendar.months }, (_, i) =>
      shiftMonth(content.calendar.startMonth, i),
    ),
  );
  const outOfRange = comparison && !months.has(comparison.period);

  return (
    <details className="business-finance-comparison" data-testid="process-adoption">
      <summary>業務プロセスの値を前提に採用</summary>
      <p>
        保存版の比較から、同じ月の値を収支の前提に採用します。採用した値は引用元の版・比較・指標・対象月・単位・計算根拠とともに保存され、引用元に新しい版ができても自動では変わりません。
      </p>
      {adoptions.length > 0 && (
        <div className="business-finance-overflow" tabIndex={0} aria-label="採用済みの値">
          <table>
            <caption>採用済みの値（{currencyLabel(content.money.currency)}）</caption>
            <thead>
              <tr>
                <th scope="col">対象月</th>
                <th scope="col">指標</th>
                <th scope="col">値</th>
                <th scope="col">引用元</th>
                <th scope="col">確認</th>
              </tr>
            </thead>
            <tbody>
              {adoptions.map((row) => (
                <tr key={`${row.driverId}/${row.periodKey}`}>
                  <th scope="row">{row.periodKey}</th>
                  <td>{metricLabels[row.value.processBinding.selector.metricId]}</td>
                  <td>
                    {row.value.decimal}
                    {row.value.state === 'estimated' ? '（推定）' : ''}
                  </td>
                  <td>
                    版 {row.value.processBinding.pin.revision} ·{' '}
                    {row.value.processBinding.selector.comparisonId}
                  </td>
                  <td>
                    {row.status.state === 'current' && '引用元と一致'}
                    {row.status.state === 'newer-version' &&
                      `引用元に新しい版（版 ${row.status.latestRevision}）があります。採用値は版 ${row.status.revision} のままです。`}
                    {row.status.state === 'unavailable' && row.status.message}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!sources.length && <p>業務プロセスを作成し、比較条件を版として保存してください。</p>}
      {sources.length > 0 && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void check(true);
          }}
        >
          <label>
            採用元の業務プロセス
            <select
              value={sourceId}
              disabled={busy || host.readOnly}
              onChange={(event) => {
                setSource(event.currentTarget.value);
                setVersion('');
                setComparison('');
                reset();
              }}
            >
              <option value="">選択</option>
              {sources.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            採用元の保存版
            <select
              value={versionId}
              disabled={busy || !source || host.readOnly}
              onChange={(event) => {
                setVersion(event.currentTarget.value);
                setComparison('');
                reset();
              }}
            >
              <option value="">選択</option>
              {versions.map((item, index) => (
                <option key={item.versionId} value={item.versionId}>
                  {index + 1} · {item.reason || item.versionId}
                </option>
              ))}
            </select>
          </label>
          <label>
            採用する比較
            <select
              value={comparisonId}
              disabled={busy || !version || host.readOnly}
              onChange={(event) => {
                setComparison(event.currentTarget.value);
                reset();
              }}
            >
              <option value="">選択</option>
              {candidates.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label} · {item.period}
                </option>
              ))}
            </select>
          </label>
          <label>
            採用する指標
            <select
              value={metricId}
              disabled={busy || host.readOnly}
              onChange={(event) => {
                setMetric(event.currentTarget.value as ProcessBindingMetricId);
                reset();
              }}
            >
              {Object.entries(metricLabels).map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {metricId === 'incremental-operating-cost' && (
            <label>
              内訳の費目ID
              <input
                value={eventText}
                disabled={busy || host.readOnly}
                placeholder="ai-subscription, equipment-operation"
                onChange={(event) => {
                  setEventText(event.currentTarget.value);
                  reset();
                }}
              />
            </label>
          )}
          <label>
            <input
              type="checkbox"
              checked={allowEstimated}
              disabled={busy || host.readOnly}
              onChange={(event) => {
                setAllowEstimated(event.currentTarget.checked);
                reset();
              }}
            />{' '}
            推定値の採用を許可
          </label>
          {comparison && <small>採用先の月 {comparison.period}（比較の対象月と同じ月だけ）</small>}
          {outOfRange && <p role="alert">比較の対象月が収支計画の期間外です。</p>}
          <button
            type="button"
            disabled={busy || !comparison || host.readOnly}
            onClick={() => void check(false)}
          >
            値を確認
          </button>
          <button
            type="submit"
            disabled={busy || !comparison || outOfRange || host.readOnly || !preview}
          >
            この値を前提に採用
          </button>
        </form>
      )}
      {preview && (
        <p role="status" data-testid="process-adoption-preview">
          {metricLabels[preview.processBinding.selector.metricId]} {preview.decimal}{' '}
          {currencyLabel(content.money.currency)}
          {preview.state === 'estimated' ? '（推定）' : ''} · 版{' '}
          {preview.processBinding.pin.revision} · {preview.processBinding.selector.periodKey}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {status && <p role="status">{status}</p>}
    </details>
  );
}
