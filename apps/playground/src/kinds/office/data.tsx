import { inspectLedger } from '../../app/film-ledger';
import { memo, lazy, Suspense, useState } from 'react';
import { canonicalJson } from '@editor-platform/artifact-core';
import type { EditorSession } from '@editor-platform/editor-core';
import {
  DataSurface,
  isStructuredData,
  defaultView,
  type DataView,
  type StructuredData,
} from '@editor-platform/structured-data';
import { inspectFmeaData, isFmeaData } from '../../app/fmea-templates';
import { DataGraphSurface } from '@editor-platform/structured-data-graph';
import type { Content } from '../../model';
import { hostKind } from '../host-kind';
import { dataDefinition } from '../office';
import type { SurfaceHost } from '../surface-host';

const Animatic = lazy(() => import('./animatic'));
const MemoDataSurface = memo(DataSurface);

/** Restores a saved view preference only while it still validates against the data. */
function retainedDataView(data: StructuredData, view: DataView | undefined) {
  if (!view || !isStructuredData({ ...data, views: [view] })) return undefined;
  return {
    ...view,
    widgets:
      data.views?.find((saved) => saved.id === view.id)?.widgets ?? defaultView(data).widgets,
  };
}

function DataHost({ host, content }: { host: SurfaceHost; content: StructuredData }) {
  const { session } = host;
  const [open, setOpen] = useState(false);
  const ledger = inspectLedger(content);
  const inspection = isFmeaData(content) ? inspectFmeaData(content) : undefined;
  return (
    <>
      {ledger && (
        <section role="status" className="analysis-banner" aria-label="映像台帳">
          {ledger.problem ?? (ledger.shot ? 'ショット' : 'テイク') + ' ' + ledger.count + ' 件'}
          {!host.shared &&
            ledger.shot !== undefined &&
            (ledger.shot || content.columns.some((c) => c.id === 'animationPin')) && (
              <>
                <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
                  {ledger.shot ? 'Animatic 確認' : 'Animation 固定版'}
                </button>
                {open && (
                  <Suspense fallback="読込中">
                    <Animatic
                      key={host.active.id}
                      host={host}
                      content={content}
                      shot={ledger.shot}
                    />
                  </Suspense>
                )}
              </>
            )}
          {ledger.assign && (
            <button
              type="button"
              disabled={host.readOnly}
              onClick={() => host.execute(ledger.assign!)}
            >
              {ledger.expected} を割り当てる
            </button>
          )}
        </section>
      )}
      {inspection && (
        <section aria-label="FMEA inspection (prototype)" role="status" className="analysis-banner">
          <strong>FMEA試作 / {inspection.rowCount}件</strong>
          {' · '}RPN = S × O × D（参考値） / AP未評価 {inspection.apPending}件{' · '}
          {inspection.issues.length
            ? `入力要確認 ${inspection.issues.length}件: ${inspection.issues.slice(0, 2).join(' / ')}`
            : 'S/O/D: 1～10を確認'}
          <div className="analysis-banner-note">
            APは自動判定しません。尺度・評価根拠・対策後の再評価は担当者による確認が必要です。
          </div>
        </section>
      )}
      <MemoDataSurface
        content={content}
        initialView={retainedDataView(content, host.dataViews[host.active.id])}
        onViewChange={host.dataViewChanged}
        renderGraph={
          host.shared
            ? undefined
            : (props) => (
                <DataGraphSurface
                  {...props}
                  sourceRevision={canonicalJson((session as EditorSession<Content>).revision)}
                />
              )
        }
        readOnly={host.readOnly}
        execute={host.execute}
        select={host.select}
        focusRowId={
          host.revealAddress?.artifactId === host.active.id
            ? host.revealAddress.elementId
            : undefined
        }
        itemReferences={host.itemReferences}
      />
    </>
  );
}

export const dataSurface = hostKind(dataDefinition, {
  Surface: DataHost,
  // Older readable schemas are listed and exported; the Surface opens only the current one.
  accepts: isStructuredData,
  hooks: { exports: { csv: true } },
});
