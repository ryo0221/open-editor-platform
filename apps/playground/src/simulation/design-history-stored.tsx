import { useEffect, useMemo, useRef } from 'react';
import type { Artifact } from '@editor-platform/artifact-core';
import type { DesignRecord, OptimizationBase } from '@editor-platform/simulation-core';
import type { CadDocument } from '@editor-platform/cad-core';
import { DesignConsistency } from './design-consistency';
import { savedAdoptions, useDesignDecisions } from './design-decisions-host';
import type { DesignFieldStore } from './design-fields';
import { DesignHistoryPanel, designExample } from './design-history-panel';
import { DesignRecordFile } from './design-record-file';
import { parseStoredDesignRecord, storedDesignRecord } from './design-requirement';
import { designShapePort } from './design-run-panel';
import {
  reinspectDesignVolumes,
  resolvedDesignInputs,
  type DesignRunPorts,
  type DesignVolumes,
} from './design-runner';
import type { StoredArtifact } from '../model';

const noVersions: readonly never[] = [];

/**
 * The history tab on the record the analysis keeps (#306): once the design run has made a
 * generation, the saved record is what is shown; until then, the hand-made example, said to be
 * one. The record and its inputs are the same objects while the saved version and the analysed
 * content are the same, so the view's 3D material is not made again on every render.
 */
export function StoredDesignHistory({
  artifact,
  base,
  baseKey,
  assets,
  volumes,
  shown,
  cad,
  load,
  save,
  solve,
  lock,
  analysisId,
  studyId,
  canWrite,
  onImported,
  openCad,
  written,
  fields,
  kernel,
  shapeAssets,
  onVolumes,
}: {
  artifact: Artifact<DesignRecord> | undefined;
  base: OptimizationBase;
  /** What `base` is made of: it changes when, and only when, the base does. */
  baseKey: string;
  assets(sha256: string): Uint8Array | undefined;
  /** The volumes the Host's kernel measured (see `resolvedDesignInputs`). */
  volumes: DesignVolumes;
  shown: boolean;
  /** The base CAD Artifact as stored now: its draft and its saved versions. */
  cad: StoredArtifact | undefined;
  /** The saved record as it is now (not the one of this render); nothing once read only. */
  load(): DesignRecord | undefined;
  save(record: DesignRecord, from: DesignRecord | undefined): Promise<boolean>;
  /** Solves a candidate for a re-evaluation; left out while the analysis cannot run. */
  solve?: DesignRunPorts['solve'];
  lock: { current: boolean };
  analysisId: string;
  /** The analysed study: a record read from a file must be one of this study. */
  studyId: string;
  /** Whether the record may be written now (not read only), read at the moment of asking. */
  canWrite(): boolean;
  /** A record file was read in and saved. */
  onImported(): void;
  openCad(id: string): void;
  /** An Artifact as the storage last confirmed it written. */
  written(id: string): StoredArtifact | undefined;
  /** The fields the Host kept from the runs this page solved. */
  fields: DesignFieldStore;
  /** #373: the kernel build the shapes are measured with; none while it cannot be used. */
  kernel?: Parameters<typeof designShapePort>[0];
  /** The bytes of the base version's imported shapes, as the design run is given them. */
  shapeAssets?: Parameters<typeof designShapePort>[1];
  /** Told when a volume was measured, so what is judged with it is drawn again. */
  onVolumes?(): void;
}) {
  const version = artifact?.versions.at(-1);
  const record = useMemo(
    () => (version ? parseStoredDesignRecord(version.content) : undefined),
    [version],
  );
  const latest = useRef(base);
  latest.current = base;
  // The adoptions whose CAD version is saved: the only ones the draft can be recognised by.
  const cadVersions = cad?.versions;
  const adopted = useMemo(
    () => (record ? savedAdoptions(record, cad) : []),
    // The stored CAD is read when its versions or the record change.
    [record, cadVersions],
  );
  const resolved = useMemo(
    () => (record ? resolvedDesignInputs(record, latest.current, volumes, adopted) : undefined),
    [record, baseKey, volumes, adopted],
  );
  const stored = useRef({ cad, volumes });
  stored.current = { cad, volumes };
  // #373: after the analysis is opened again the Host holds no volume, and no generation can be
  // adopted until its shape is measured again. The history asks for that itself while it is
  // shown, by the shared `reinspectDesignVolumes` the run tab uses; what is already measured is
  // not measured twice.
  const shapes = record?.generations
    .filter((g) => g.geometry.status === 'ok')
    .map((g) => g.cadContentHash)
    .join('\n');
  const measuring = useRef({ shapeAssets, onVolumes });
  measuring.current = { shapeAssets, onVolumes };
  useEffect(() => {
    const now = load();
    if (!shown || !now || !kernel || !shapes || !measuring.current.shapeAssets) return;
    const stop = new AbortController();
    void reinspectDesignVolumes(
      now,
      latest.current,
      designShapePort(kernel, measuring.current.shapeAssets, latest.current.analysis.source.bodyId),
      volumes,
      stop.signal,
    ).then(
      (measured) => {
        if (measured && !stop.signal.aborted) measuring.current.onVolumes?.();
      },
      () => undefined,
    );
    return () => stop.abort();
    // `load` is the Host's own and read when the work starts.
  }, [shown, shapes, kernel, volumes]);
  const decisions = useDesignDecisions({
    read: () => {
      const now = load();
      return now
        ? {
            record: now,
            resolved: resolvedDesignInputs(
              now,
              latest.current,
              stored.current.volumes,
              savedAdoptions(now, stored.current.cad),
            ),
          }
        : undefined;
    },
    save,
    solve,
    solved: fields.keep,
    cad: cad && record && cad.id === record.base.cad.artifactId ? cad : undefined,
    analysisId,
    openCad,
    written,
    lock,
  });
  const cadId = base.analysis.source.artifactId;
  // #310: the record as a file. A read file is checked against the versions the storage holds.
  const file = (
    <DesignRecordFile
      artifact={artifact}
      record={record}
      analysisId={analysisId}
      studyId={studyId}
      cadId={cadId}
      cadVersions={written(cadId)?.versions ?? []}
      load={() => (canWrite() ? { record: load() } : undefined)}
      confirmed={() => storedDesignRecord(written(analysisId))}
      onImported={onImported}
      save={save}
      lock={lock}
    />
  );
  if (!artifact || !version || !record?.generations.length || !resolved)
    return <DesignHistoryPanel {...designExample} synthetic shown={shown} records={file} />;
  // #377: read against the versions the storage confirmed, like a record file is.
  const cadWritten = written(cadId);
  // #395: the judgement's version is the analysis study's; one written before the versions is 1.
  const study = base.analysis.studies.find((s) => s.id === record.base.studyId);
  const judgement =
    (study?.convergence as { judgement?: number } | undefined)?.judgement === 2 ? 2 : 1;
  return (
    <DesignHistoryPanel
      record={record}
      resolved={resolved}
      recordId={artifact.id}
      recordVersion={version.versionId}
      assets={assets}
      fields={fields.get}
      restore={fields.restore}
      shown={shown}
      decisions={decisions}
      judgement={study ? judgement : undefined}
      records={
        <>
          {file}
          <DesignConsistency
            record={record}
            resolved={resolved}
            analysisId={analysisId}
            studyId={studyId}
            cadId={cadId}
            cadVersions={cadWritten?.versions ?? noVersions}
            draft={cad?.id === cadId ? (cad.draft.content as CadDocument) : undefined}
          />
        </>
      }
    />
  );
}
