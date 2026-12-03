import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { canonicalJson } from '@editor-platform/artifact-core';
import type { KpiPublicationSelection } from '@editor-platform/kpi-tree';
import type { KpiRunSelection, KpiRunSource } from '@editor-platform/kpi-tree-core';
import { browserKpiPublication, kpiBrowserRequest } from '../../app/kpi-browser-publication';
import { kpiPublicationStorageKey } from '../../app/kpi-publication';
import { storage } from '../../app/records';
import type { SurfaceHost } from '../surface-host';

type Published = NonNullable<Awaited<ReturnType<ReturnType<typeof browserKpiPublication>['read']>>>;
const seriesOptions = ['actual', 'target', 'forecast', 'scenario'] as const;
type Series = (typeof seriesOptions)[number];

export function KpiPublicationPanel({
  selection,
  host,
}: {
  selection: KpiPublicationSelection;
  host: SurfaceHost;
}) {
  const [versionId, setVersion] = useState('');
  const [series, setSeries] = useState<Series>('actual');
  const [allowEstimated, setAllowEstimated] = useState(false);
  const [outcome, setOutcome] = useState<{
    key: string;
    result?: Published;
    message: string;
    error?: boolean;
  }>();
  const [working, setWorking] = useState(false);
  const pending = useRef(false);
  const access = useRef({ generation: 0, read: false, write: false });

  const artifactId = host.active.id;
  const versions = host.savedRecords.current.get(artifactId)?.versions ?? [];
  const version = versionId
    ? versions.find((entry) => entry.versionId === versionId)
    : versions.at(-1);
  const source: KpiRunSource | undefined = version && {
    kind: 'kpi-tree',
    artifactId,
    versionId: version.versionId,
    contentHash: version.contentHash,
  };
  const { scenarioId, ...fields } = selection;
  const effectiveSeries = series === 'scenario' && !scenarioId ? 'forecast' : series;
  const target: KpiRunSelection = {
    ...fields,
    series: effectiveSeries === 'scenario' ? 'forecast' : effectiveSeries,
    ...(effectiveSeries === 'scenario' && scenarioId && { scenarioId }),
  };
  const isForecast = target.series === 'forecast';
  const estimates = isForecast && allowEstimated;
  const viewKey = canonicalJson([source ?? null, target, estimates]);
  const canRead = !!source && !host.shared && !host.previewBlocked;
  const canWrite = canRead && !host.readOnly && !host.busy;
  const useLocks = typeof navigator.locks?.request === 'function';

  useLayoutEffect(() => {
    const generation = access.current.generation + 1;
    access.current = { generation, read: canRead, write: canWrite };
    setOutcome(undefined);
    return () => {
      access.current = { generation: generation + 1, read: false, write: false };
    };
  }, [canRead, canWrite, viewKey]);

  async function act(mode: 'publish' | 'read') {
    if (!source || pending.current || !access.current.read) return;
    if (mode === 'publish' && (!useLocks || !access.current.write)) return;
    const generation = access.current.generation;
    const current = () => generation === access.current.generation;
    pending.current = true;
    setWorking(true);
    setOutcome(undefined);
    try {
      const request = await kpiBrowserRequest(source, target, estimates);
      if (!current()) return;
      const publication = browserKpiPublication(
        (id) => storage.get(id),
        (scope, operation) =>
          current() &&
          scope.source.artifactId === artifactId &&
          scope.source.versionId === source.versionId &&
          scope.source.contentHash === source.contentHash &&
          host.recordsRef.current.some(({ id }) => id === artifactId) &&
          (operation === 'read' ? access.current.read : access.current.write)
            ? generation
            : null,
      );
      let result =
        mode === 'publish' ? await publication.publish(request) : await publication.read(request);
      if (mode === 'read' && !result && isForecast && !estimates && current()) {
        result = await publication.read(await kpiBrowserRequest(source, target, true));
      }
      if (current())
        setOutcome({
          key: viewKey,
          result,
          message: result
            ? mode === 'publish'
              ? '固定結果を出版しました。'
              : '固定結果を開きました。'
            : 'この条件の固定結果はありません。',
        });
    } catch (error) {
      if (current())
        setOutcome({
          key: viewKey,
          message: error instanceof Error ? error.message : String(error),
          error: true,
        });
    } finally {
      pending.current = false;
      setWorking(false);
    }
  }

  const visible = canRead && outcome?.key === viewKey ? outcome : undefined;
  const receipt = visible?.result?.receipt;
  const publishedRow = visible?.result?.artifact.versions[0].content.rows[0];
  useEffect(() => {
    if (!receipt) return;
    const key = kpiPublicationStorageKey(receipt.requestId);
    const invalidate = (event: StorageEvent) => {
      if (
        event.storageArea === localStorage &&
        (event.key === null || (event.key === key && event.oldValue !== null))
      )
        setOutcome((current) => (current?.result?.receipt === receipt ? undefined : current));
    };
    window.addEventListener('storage', invalidate);
    return () => window.removeEventListener('storage', invalidate);
  }, [receipt]);
  return (
    <details>
      <summary>固定結果</summary>
      {!versions.length ? (
        <p>版を保存してから出版できます。</p>
      ) : (
        <>
          <label className="kpi-scope-control">
            出版元の保存版
            <select value={versionId} onChange={(event) => setVersion(event.currentTarget.value)}>
              <option value="">最新の保存版（第{versions.length}版）</option>
              {versions.map((entry, i) => (
                <option key={entry.versionId} value={entry.versionId}>
                  第{i + 1}版
                </option>
              ))}
            </select>
          </label>
          <label className="kpi-scope-control">
            固定する系列
            <select
              value={effectiveSeries}
              onChange={(event) => {
                const value = event.currentTarget.value;
                if (seriesOptions.some((option) => option === value)) setSeries(value as Series);
                setAllowEstimated(false);
              }}
            >
              <option value="actual">実績</option>
              <option value="target">目標</option>
              <option value="forecast">基準予測</option>
              {scenarioId && <option value="scenario">改善案の予測</option>}
            </select>
          </label>
          {isForecast && (
            <label className="kpi-scope-control">
              <input
                type="checkbox"
                checked={allowEstimated}
                onChange={(event) => setAllowEstimated(event.currentTarget.checked)}
              />
              推定値の出版を許可
            </label>
          )}
          <p>
            {target.periodKey}・{target.coverageKey}
          </p>
          {!useLocks && <p>このブラウザーでは排他保存を利用できません。</p>}
          <div className="kpi-actions">
            <button
              disabled={working || !useLocks || !canWrite}
              onClick={() => void act('publish')}
              type="button"
            >
              Dataに出版
            </button>
            <button disabled={working || !canRead} onClick={() => void act('read')} type="button">
              固定結果を開く
            </button>
          </div>
          {visible && <p role={visible.error ? 'alert' : 'status'}>{visible.message}</p>}
          {receipt && publishedRow && (
            <dl className="kpi-inspector-values">
              <div>
                <dt>固定した十進値</dt>
                <dd>
                  {publishedRow.values.decimal} {publishedRow.values.unit}
                </dd>
              </div>
              <div>
                <dt>品質</dt>
                <dd>{publishedRow.values.quality}</dd>
              </div>
              <div>
                <dt>固定Dataの版ID</dt>
                <dd>
                  <code>{receipt.target.versionId}</code>
                </dd>
              </div>
              <div>
                <dt>計算根拠</dt>
                <dd>
                  <code>{receipt.basis.basisHash}</code>
                </dd>
              </div>
            </dl>
          )}
        </>
      )}
    </details>
  );
}
