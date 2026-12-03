import { useRef, useState } from 'react';
import { canonicalJson, createArtifactIfAbsent } from '@editor-platform/artifact-core';
import {
  assertFinanceContent,
  shiftMonth,
  type FinanceContent,
  type FinancePublicationTarget,
} from '@editor-platform/business-finance-core';
import { CalculationError } from '@editor-platform/calculation-core';
import { browserFinanceLedger } from '../../app/finance-browser-publication';
import {
  financeMetricLabels,
  publishFinanceResult,
  type FinancePublicationReceipt,
} from '../../app/finance-publication';
import { storage } from '../../app/records';
import { createLocalSession, type StoredArtifact } from '../../model';
import type { SurfaceHost } from '../surface-host';

const metrics = ['operatingProfit', 'closingCash', 'revenue', 'netCash'] as const;
const messages: Record<string, string> = {
  'estimate-approval-required':
    '推定値を含む結果です。出版するには推定値の出版を許可してください。',
  'unpublishable-value': '未入力または計算できない値を含むため出版できません。',
  'publication-upstream-unavailable':
    '採用した業務プロセスの保存版を確認できないため出版できません。',
  'publication-source-unavailable': '収支の保存版を確認できません。',
  'publication-request-reused': '同じ出版先に別の内容があります。',
};
function describe(error: unknown) {
  if (error instanceof CalculationError && messages[error.code])
    return `${messages[error.code]}（${error.message}）`;
  return error instanceof Error ? error.message : String(error);
}

/** Publish fixed results of a saved finance version as Data that slides can cite. */
export function FinancePublicationPanel({ host }: { host: SurfaceHost }) {
  const [versionId, setVersion] = useState('');
  const [scenarioId, setScenario] = useState('');
  const [periodKey, setPeriod] = useState('');
  const [chosen, setChosen] = useState<string[]>(['operatingProfit', 'closingCash']);
  const [allowEstimated, setAllowEstimated] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [published, setPublished] = useState<FinancePublicationReceipt>();
  const request = useRef(0);
  // The Host's current access state, read again at the persistence boundary.
  const current = useRef(host);
  current.current = host;
  const blocked = () => current.current.readOnly || current.current.shared;
  const read = (id: string) => host.savedRecords.current.get(id);
  const versions = read(host.active.id)?.versions ?? [];
  const version = versions.find((item) => item.versionId === versionId);
  const content = (() => {
    try {
      assertFinanceContent(version?.content);
      return version!.content as FinanceContent;
    } catch {
      return undefined;
    }
  })();
  const months = content
    ? Array.from({ length: content.calendar.months }, (_, i) =>
        shiftMonth(content.calendar.startMonth, i),
      )
    : [];
  const month = periodKey || months[0];

  async function publish() {
    if (!version || !month || !chosen.length || blocked()) return;
    const counter = ++request.current;
    setBusy(true);
    setError('');
    setPublished(undefined);
    try {
      const targets = metrics
        .filter((id) => chosen.includes(id))
        .map((metricId): FinancePublicationTarget => ({ periodKey: month, metricId }));
      const result = await publishFinanceResult(
        {
          read,
          ledger: browserFinanceLedger,
          async createData(artifact) {
            if (blocked()) throw new Error('閲覧専用のため出版できません。');
            const stored = await createArtifactIfAbsent(
              storage,
              { ...(artifact as StoredArtifact), annotations: [] },
              canonicalJson(artifact.versions[0].content),
              (row) => canonicalJson(row.versions[0]?.content),
            );
            if (blocked()) throw new Error('閲覧専用のため出版できません。');
            if ((await host.persist(stored as StoredArtifact)) !== true)
              throw new Error('Dataの保存が未完了です。同じ条件で再試行してください。');
            if (!host.sessions.current.has(stored.id))
              host.sessions.current.set(stored.id, createLocalSession(stored.draft.content));
            return stored;
          },
        },
        {
          source: {
            artifactId: host.active.id,
            versionId: version.versionId,
            contentHash: version.contentHash,
          },
          scenarioId: scenarioId || null,
          targets,
          allowEstimated,
        },
      );
      if (counter === request.current) setPublished(result.receipt);
    } catch (err) {
      if (counter === request.current) setError(describe(err));
    } finally {
      if (counter === request.current) setBusy(false);
    }
  }

  return (
    <details className="business-finance-comparison" data-testid="finance-publication">
      <summary>固定結果を Data として出版</summary>
      <p>
        収支の保存版から選んだ月の結果を、変更できない Data
        の版として出版します。スライドや文書からは「参照を埋め込む」で固定引用できます。引用元の保存版・計算根拠・採用した業務プロセスの版を照合できない場合、引用は表示されません。
      </p>
      {!versions.length && <p>収支計画を版として保存してください。</p>}
      {blocked() && <p>閲覧専用のため出版できません。</p>}
      {versions.length > 0 && !blocked() && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void publish();
          }}
        >
          <label>
            出版する収支の保存版
            <select
              value={versionId}
              disabled={busy}
              onChange={(event) => {
                setVersion(event.currentTarget.value);
                setScenario('');
                setPeriod('');
                setPublished(undefined);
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
            出版するシナリオ
            <select
              value={scenarioId}
              disabled={busy || !content}
              onChange={(event) => setScenario(event.currentTarget.value)}
            >
              <option value="">基準</option>
              {content?.scenarios.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.id}
                </option>
              ))}
            </select>
          </label>
          <label>
            出版する月
            <select
              value={month ?? ''}
              disabled={busy || !content}
              onChange={(event) => setPeriod(event.currentTarget.value)}
            >
              {months.map((item) => (
                <option key={item}>{item}</option>
              ))}
            </select>
          </label>
          <fieldset disabled={busy}>
            <legend>出版する指標</legend>
            {metrics.map((id) => (
              <label key={id}>
                <input
                  type="checkbox"
                  checked={chosen.includes(id)}
                  onChange={(event) => {
                    const checked = event.currentTarget.checked;
                    setChosen((list) =>
                      checked ? [...list, id] : list.filter((item) => item !== id),
                    );
                  }}
                />{' '}
                {financeMetricLabels[id]}
              </label>
            ))}
          </fieldset>
          <label>
            <input
              type="checkbox"
              checked={allowEstimated}
              disabled={busy}
              onChange={(event) => setAllowEstimated(event.currentTarget.checked)}
            />{' '}
            推定値の出版を許可
          </label>
          <button type="submit" disabled={busy || !content || !chosen.length}>
            固定結果を出版
          </button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      {published && (
        <section aria-label="出版した固定結果" data-testid="finance-publication-result">
          <p role="status">
            {published.target.artifactId.slice(0, 24)}… に出版しました（収支 版{' '}
            {published.source.revision}・{published.rows.length}件）。
          </p>
          <p>
            採用した業務プロセスの版:{' '}
            {published.upstream.length
              ? published.upstream
                  .map(
                    (row) =>
                      `${row.periodKey} 版 ${row.pin.revision}（${row.selector.comparisonId}）`,
                  )
                  .join('、')
              : 'なし'}
          </p>
          <button type="button" onClick={() => host.activate(published.target.artifactId)}>
            出版した Data を開く
          </button>
        </section>
      )}
    </details>
  );
}
