import { useMemo, useRef } from 'react';
import type { Artifact } from '@editor-platform/artifact-core';
import type { DesignRecord, OptimizationBase } from '@editor-platform/simulation-core';
import { DesignHistoryPanel, designExample } from './design-history-panel';
import { parseStoredDesignRecord } from './design-requirement';
import { resolvedDesignInputs, type DesignVolumes } from './design-runner';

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
}: {
  artifact: Artifact<DesignRecord> | undefined;
  base: OptimizationBase;
  /** What `base` is made of: it changes when, and only when, the base does. */
  baseKey: string;
  assets(sha256: string): Uint8Array | undefined;
  /** The volumes the Host's kernel measured (see `resolvedDesignInputs`). */
  volumes: DesignVolumes;
  shown: boolean;
}) {
  const version = artifact?.versions.at(-1);
  const record = useMemo(
    () => (version ? parseStoredDesignRecord(version.content) : undefined),
    [version],
  );
  const latest = useRef(base);
  latest.current = base;
  const resolved = useMemo(
    () => (record ? resolvedDesignInputs(record, latest.current, volumes) : undefined),
    [record, baseKey, volumes],
  );
  if (!artifact || !version || !record?.generations.length || !resolved)
    return <DesignHistoryPanel {...designExample} synthetic shown={shown} />;
  return (
    <DesignHistoryPanel
      record={record}
      resolved={resolved}
      recordId={artifact.id}
      recordVersion={version.versionId}
      assets={assets}
      shown={shown}
    />
  );
}
