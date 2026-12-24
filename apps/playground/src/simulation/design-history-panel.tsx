import { useState } from 'react';
import { DesignCompare } from '@editor-platform/simulation/design-compare';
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
}: {
  record: DesignRecord;
  resolved: ResolvedDesignInputs;
  /** A hand-made example record: said on screen. */
  synthetic?: boolean;
}) {
  // Closed, the panel adds nothing to the analysis page but its heading.
  const [open, setOpen] = useState(false);
  return (
    <details
      className="simulation-optimization design-history"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>設計履歴{synthetic ? '（合成例）' : ''}</summary>
      {open && <DesignCompare record={record} resolved={resolved} synthetic={synthetic} />}
    </details>
  );
}
