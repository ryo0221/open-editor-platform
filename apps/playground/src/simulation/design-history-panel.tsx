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
  shown,
}: {
  record: DesignRecord;
  resolved: ResolvedDesignInputs;
  /** A hand-made example record: said on screen. */
  synthetic?: boolean;
  /** Whether its tab is the one shown: the comparison is drawn only then. */
  shown: boolean;
}) {
  // Away, the panel adds nothing to the page.
  return shown ? <DesignCompare record={record} resolved={resolved} synthetic={synthetic} /> : null;
}
