import { useEffect, useMemo, type ReactNode } from 'react';
import {
  DesignCompare,
  type DesignDecisionPorts,
} from '@editor-platform/simulation/design-compare';
import type { DesignFieldStore } from './design-fields';
import { useStandInDecisions } from './design-stand-in';
import { designViewSource } from './design-view-source';
import {
  designRecordFixtures,
  type DesignRecord,
  type ResolvedDesignInputs,
  type ConvergenceJudgement,
} from '@editor-platform/simulation-core';

/**
 * The shared hand-made example, shown until the design run (#306) keeps a real record here. Its
 * values are not solved: the panel says so and offers nothing but reading.
 */
export const designExample = (() => {
  const { record, resolved } = designRecordFixtures();
  // The example is not a stored Artifact, so it has no Artifact id or version of its own. It is
  // addressed by a name no stored record can have and by what it holds. A stored record passes
  // its Artifact id and version id instead (the design run, #306).
  const last = record.generations.at(-1);
  return {
    record,
    resolved,
    recordId: 'design-record-example',
    recordVersion: [
      record.requirement.confirmation?.requirementHash ?? 'unconfirmed',
      record.generations.length,
      last?.evaluations.at(-1)?.id ?? '',
    ].join('/'),
  };
})();

/**
 * The generations of a design record in the analysis panel (docs/autonomous-design/
 * comparison-history-design.md). The record is the caller's: this panel only shows it.
 */
export function DesignHistoryPanel({
  record: given,
  resolved,
  recordId,
  recordVersion,
  synthetic,
  shown,
  assets,
  fields,
  restore,
  decisions,
  judgement,
  records,
}: {
  record: DesignRecord;
  resolved: ResolvedDesignInputs;
  /** The record's Artifact and the version shown: what its 3D material is addressed by. */
  recordId: string;
  recordVersion: string;
  /** A hand-made example record: said on screen. */
  synthetic?: boolean;
  /** Whether its tab is the one shown: the comparison is drawn only then. */
  shown: boolean;
  /** The bytes of the base CAD version's imported shapes, as the analysis Host holds them. */
  assets?(sha256: string): Uint8Array | undefined;
  /** The fields the Host kept from the runs it solved, by evaluation. */
  fields?: DesignFieldStore['get'];
  /** #373: the stored fields of an evaluation, read back without solving. */
  restore?: DesignFieldStore['restore'];
  /**
   * The Host's ports for re-evaluating, adopting and rejecting. Left out, a stored record is only
   * read, and the example answers by a stand-in kept in this view.
   */
  decisions?: DesignDecisionPorts;
  /** #395: the version of the convergence judgement of the record's analysis. */
  judgement?: ConvergenceJudgement;
  /** The record's file and checks: shown in the comparison's last part. */
  records?: ReactNode;
}) {
  const standIn = useStandInDecisions(given, resolved);
  const example = !!synthetic && !decisions;
  const record = example ? standIn.record : given;
  const ports = example ? standIn.ports : decisions;
  // The 3D material is this Host's: shapes made again by its kernel, fields kept in memory. One
  // source per version of the record: a record read again gets a new one, and the view shows
  // nothing an older source answered.
  const source = useMemo(
    () => designViewSource(record, resolved, { synthetic, assets, fields, restore }),
    [record, resolved, recordId, recordVersion, synthetic, assets, fields, restore],
  );
  useEffect(() => () => source.dispose(), [source]);
  const view3d = useMemo(
    () => ({ recordId, recordVersion, source }),
    [recordId, recordVersion, source],
  );
  // Away, the panel adds nothing to the page.
  return shown ? (
    <DesignCompare
      record={record}
      resolved={resolved}
      synthetic={synthetic}
      view3d={view3d}
      decisions={ports}
      judgement={judgement}
      records={records}
    />
  ) : null;
}
