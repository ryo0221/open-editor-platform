/**
 * Whether a stored design record still fits the analysis, the CAD and the draft it is opened
 * beside (#377). It is a reading for the person: every check is one the shared record functions
 * already make where an operation needs it, gathered so that a restored record says at once what
 * holds and what does not. Nothing here repairs the record, and nothing is passed by default.
 */
import { cadContentHash, type CadDocument } from '@editor-platform/cad-core';
import {
  adoptionBasis,
  designConditionsIssue,
  evaluationHistory,
  type ResolvedDesignInputs,
} from './design-adoption';
import { appliedGeneration } from './design-decision';
import { generationCad } from './design-history';
import { isDesignRequirementConfirmed, type DesignRecord } from './design-record';
import { designRecordFileFits } from './design-record-file';

export type ConsistencyCheckId =
  /** The record is of this analysis, study and CAD, and its base CAD version is saved here. */
  | 'base'
  /** The analysis reads the CAD version, and holds the conditions, the record was made on. */
  | 'conditions'
  /** Every generation's shape is made again to the hash the record holds. */
  | 'shapes'
  /** Every generation that was evaluated has an evaluation that stands under the conditions now. */
  | 'evaluations'
  /** Every recorded adoption names a CAD version that is saved here. */
  | 'adoptions'
  /** The CAD draft is the base or a recorded adoption, so the record can tell what it holds. */
  | 'draft';
export interface ConsistencyIssue {
  code: string;
  /** The generation, or the version, the issue is about. */
  subject?: string;
}
export interface ConsistencyCheck {
  id: ConsistencyCheckId;
  ok: boolean;
  issues: ConsistencyIssue[];
  /** What was looked at: generations, evaluations that stand now, or adoptions. */
  count?: number;
  /** `evaluations`: finished ones kept as history that no longer stand, beside one that does. */
  superseded?: number;
  /** `draft`, when it fits: the generation whose shape the draft holds, if it is one. */
  applied?: string;
}
export interface DesignConsistencyInputs {
  analysisId: string;
  studyId: string;
  cadId: string;
  /** The saved versions of the base CAD here. */
  cadVersions: readonly { versionId: string; contentHash: string }[];
  resolved: ResolvedDesignInputs;
  /** The CAD draft as stored now; left out when it cannot be read. */
  draft?: CadDocument;
}

/** The checks, in the order they are shown. Each is made even when one before it fails. */
export function designRecordConsistency(
  record: DesignRecord,
  here: DesignConsistencyInputs,
): ConsistencyCheck[] {
  const { resolved } = here;
  const check = (
    id: ConsistencyCheckId,
    issues: ConsistencyIssue[],
    more: Partial<ConsistencyCheck> = {},
  ): ConsistencyCheck => ({ id, ok: !issues.length, issues, ...more });

  const misfit = designRecordFileFits(record, { ...here, stored: undefined });
  const base = check('base', misfit ? [{ code: misfit, subject: record.base.cad.versionId }] : []);

  const conditions: ConsistencyIssue[] = [];
  if (cadContentHash(resolved.base.cad) !== record.base.cad.contentHash)
    conditions.push({ code: 'base-changed', subject: record.base.cad.versionId });
  const differs = designConditionsIssue(record, resolved.base);
  if (differs) conditions.push({ code: `conditions-${differs}` });
  if (record.generations.length && !isDesignRequirementConfirmed(record))
    conditions.push({ code: 'unconfirmed' });

  const made = record.generations.filter((g) => g.cadContentHash);
  const shapes = made.flatMap((g): ConsistencyIssue[] => {
    const cad = generationCad(record, resolved.base.cad, g.id);
    return cad.ok ? [] : [{ code: cad.reason, subject: g.id }];
  });

  // Counted as standing: only the current evaluation of a generation. Finished ones made under
  // other conditions stay stale history; beside a current one they are told apart, not passed.
  let standing = 0;
  let superseded = 0;
  const evaluations = record.generations.flatMap((g): ConsistencyIssue[] => {
    const history = evaluationHistory(record, resolved, g.id);
    if (history.current) {
      standing += 1;
      superseded += history.completed.length;
    }
    // Finished, and none of it stands under the conditions the record holds now.
    return !history.current && history.completed.length
      ? [{ code: history.outOfRange ? 'out-of-range' : 'stale', subject: g.id }]
      : [];
  });

  const adopted = record.decisions.filter((d) => d.action === 'adopted');
  const adoptions = adopted.flatMap((d): ConsistencyIssue[] =>
    d.cadAfter.artifactId === here.cadId &&
    here.cadVersions.some(
      (v) => v.versionId === d.cadAfter.versionId && v.contentHash === d.cadAfter.contentHash,
    )
      ? []
      : [{ code: 'version-missing', subject: `${d.generationId} ${d.cadAfter.versionId}` }],
  );

  const draft = !here.draft
    ? check('draft', [{ code: 'no-draft' }])
    : adoptionBasis(record, resolved, here.draft)
      ? check('draft', [], { applied: appliedGeneration(record, resolved, here.draft) })
      : check('draft', [{ code: 'unrelated-edit' }]);

  return [
    base,
    check('conditions', conditions),
    check('shapes', shapes, { count: made.length }),
    check('evaluations', evaluations, { count: standing, superseded }),
    check('adoptions', adoptions, { count: adopted.length }),
    draft,
  ];
}
