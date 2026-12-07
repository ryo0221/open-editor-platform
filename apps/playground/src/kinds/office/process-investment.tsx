import { useRef, useState } from 'react';
import { assertProcessContent } from '@editor-platform/business-process-core';
import { processInvestmentForecast } from '../../app/process-investment';
import type { SurfaceHost } from '../surface-host';

const currencyLabel = (code: string) => (code === 'JPY' ? '円' : code);

export function ProcessInvestment({ host, currency }: { host: SurfaceHost; currency: string }) {
  const [sourceId, setSource] = useState('');
  const [versionId, setVersion] = useState('');
  const [comparisonId, setComparison] = useState('');
  const [effectStart, setEffectStart] = useState('');
  const [operatingStart, setOperatingStart] = useState('');
  const [allowEstimated, setAllowEstimated] = useState(false);
  const [result, setResult] = useState<Awaited<ReturnType<typeof processInvestmentForecast>>>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef(0);
  const sources = host.records.filter(
    (record) =>
      record.kind === 'business-process' &&
      host.savedRecords.current.get(record.id)?.versions.length,
  );
  const source = sources.find((record) => record.id === sourceId);
  const versions = (source && host.savedRecords.current.get(source.id)?.versions) || [];
  const version = versions.find((item) => item.versionId === versionId);
  const content = version?.content;
  const candidates = (() => {
    if (!content) return [];
    try {
      assertProcessContent(content);
      return content.comparisons
        .filter((item) => item.mode === 'normalized')
        .map((item) => ({
          id: item.id,
          period: item.inputs.baseline.periodKey,
          label: [item.baselineVariantId, item.candidateVariantId]
            .map((id) => content.variants.find((variant) => variant.id === id)?.title)
            .join(' → '),
        }));
    } catch {
      return [];
    }
  })();
  const comparison = candidates.find((item) => item.id === comparisonId);
  const pinned = result && host.savedRecords.current.get(result.pin.artifactId);
  const retained =
    result &&
    pinned?.versions.some(
      (item) =>
        item.versionId === result.pin.versionId && item.contentHash === result.pin.contentHash,
    );
  const newer = retained && pinned?.versions.at(-1)?.versionId !== result?.pin.versionId;

  async function run() {
    const counter = ++request.current;
    const record = source && host.savedRecords.current.get(source.id);
    if (!record || !version || !comparison) return;
    setBusy(true);
    setError('');
    try {
      const projected = await processInvestmentForecast(record, {
        artifactId: record.id,
        versionId,
        comparisonId,
        effectStart: effectStart || comparison.period,
        operatingStart: operatingStart || comparison.period,
        currency,
        allowEstimated,
      });
      if (counter !== request.current) return;
      const latest = host.savedRecords.current.get(record.id);
      if (
        !latest?.versions.some(
          (item) =>
            item.versionId === projected.pin.versionId &&
            item.contentHash === projected.pin.contentHash,
        )
      )
        throw new Error('試算中に引用元の保存版が見つからなくなりました。');
      setResult(projected);
    } catch (err) {
      if (counter === request.current) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (counter === request.current) setBusy(false);
    }
  }

  return (
    <details className="business-finance-comparison">
      <summary>業務改善の投資対効果を試算</summary>
      <p>
        業務プロセスの保存版を指定して、回避可能支出と運用費を12か月に展開します。初期投資は比較月に一度だけ計上します。
      </p>
      {!sources.length && <p>業務プロセスを作成し、比較条件を版として保存してください。</p>}
      {sources.length > 0 && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void run();
          }}
        >
          <label>
            業務プロセス
            <select
              value={sourceId}
              disabled={busy}
              onChange={(event) => {
                setSource(event.currentTarget.value);
                setVersion('');
                setComparison('');
                setResult(undefined);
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
            引用元の保存版
            <select
              value={versionId}
              disabled={busy || !source}
              onChange={(event) => {
                setVersion(event.currentTarget.value);
                setComparison('');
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
            引用する比較
            <select
              value={comparisonId}
              disabled={busy || !version}
              onChange={(event) => {
                setComparison(event.currentTarget.value);
                setEffectStart('');
                setOperatingStart('');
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
            効果の開始月
            <input
              type="month"
              value={effectStart || comparison?.period || ''}
              disabled={busy || !comparison}
              onChange={(event) => setEffectStart(event.currentTarget.value)}
            />
          </label>
          <label>
            運用費の開始月
            <input
              type="month"
              value={operatingStart || comparison?.period || ''}
              disabled={busy || !comparison}
              onChange={(event) => setOperatingStart(event.currentTarget.value)}
            />
          </label>
          <label>
            <input
              type="checkbox"
              checked={allowEstimated}
              disabled={busy}
              onChange={(event) => setAllowEstimated(event.currentTarget.checked)}
            />{' '}
            推定値の使用を許可
          </label>
          <button type="submit" disabled={busy || !comparison}>
            保存版から試算
          </button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      {result && retained && (
        <section aria-label="業務改善の投資試算結果">
          {newer && (
            <p role="status">
              引用元に新しい保存版があります。表示値は版 {result.sourceRevision}{' '}
              の試算です。新版を選ぶと再試算できます。
            </p>
          )}
          <p>
            引用元 版 {result.sourceRevision} · 比較 {result.pin.comparisonId} ·{' '}
            {result.estimated ? '推定値を含む' : '確認済みの前提'}
          </p>
          <p>試算に使った効果の開始月 {result.effectStart}</p>
          <p>
            12か月のROI {result.roiPercent === null ? '未算出' : `${result.roiPercent}%`} · 回収期間{' '}
            {result.paybackMonths === null ? '期間内の回収なし' : `${result.paybackMonths}か月`}{' '}
            {result.fallsBelowAfterRecovery && '（回収後に再び累積赤字）'}
          </p>
          <div
            className="business-finance-overflow"
            tabIndex={0}
            aria-label="改善効果と費用の月別内訳"
          >
            <table>
              <caption>改善効果と費用の月別内訳（{currencyLabel(currency)}）</caption>
              <thead>
                <tr>
                  <th scope="col">月</th>
                  <th scope="col">回避可能支出</th>
                  <th scope="col">追加運用費</th>
                  <th scope="col">初期投資</th>
                </tr>
              </thead>
              <tbody>
                {result.periods.map((period) => (
                  <tr key={period.month}>
                    <th scope="row">{period.month}</th>
                    <td>{period.savings}</td>
                    <td>{period.operatingCost}</td>
                    <td>{period.initialInvestment}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p>この試算は保存操作の対象外です。収支シナリオの入力を変更せずに比較できます。</p>
        </section>
      )}
      {result && !retained && (
        <p role="status">引用元の保存版を確認できないため、試算を表示できません。</p>
      )}
    </details>
  );
}
