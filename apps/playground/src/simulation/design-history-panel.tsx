import { useEffect, useMemo, useState } from 'react';
import { DesignCompare } from '@editor-platform/simulation/design-compare';
import { designViewSource } from './design-view-source';
import {
  designRecordFixtures,
  type DesignRecord,
  type ResolvedDesignInputs,
} from '@editor-platform/simulation-core';

/**
 * The shared hand-made example, shown until the design run (#306) keeps a real record here. Its
 * values are not solved: the panel says so and offers nothing but reading.
 */
export const designExample = designRecordFixtures();

/**
 * The generations of a design record in the analysis panel (docs/autonomous-design/
 * comparison-history-design.md). The record is the caller's: this panel only shows it.
 */
export function DesignHistoryPanel({
  record,
  resolved,
  synthetic,
  assets,
}: {
  record: DesignRecord;
  resolved: ResolvedDesignInputs;
  /** A hand-made example record: said on screen. */
  synthetic?: boolean;
  /** The bytes of the base CAD version's imported shapes, as the analysis Host holds them. */
  assets?(sha256: string): Uint8Array | undefined;
}) {
  // Closed, the panel adds nothing to the analysis page but its heading.
  const [open, setOpen] = useState(false);
  // The 3D material is this Host's: shapes made again by its kernel, fields kept in memory.
  const source = useMemo(
    () => designViewSource(record, resolved, { synthetic, assets }),
    [record, resolved, synthetic, assets],
  );
  useEffect(() => () => source.dispose(), [source]);
  const view3d = useMemo(
    () => ({ recordId: record.requirement.id, recordVersion: 'example', source }),
    [record, source],
  );
  return (
    <details className="simulation-design-history" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>設計履歴{synthetic ? '（合成例）' : ''}</summary>
      {open && (
        <DesignCompare record={record} resolved={resolved} synthetic={synthetic} view3d={view3d} />
      )}
    </details>
  );
}
