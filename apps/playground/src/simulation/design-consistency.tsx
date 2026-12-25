import { useMemo } from 'react';
import type { CadDocument } from '@editor-platform/cad-core';
import {
  designRecordConsistency,
  type ConsistencyCheck,
  type DesignRecord,
  type ResolvedDesignInputs,
} from '@editor-platform/simulation-core';
import { consistencyWords as words } from '@editor-platform/simulation/design-words';

function holds(check: ConsistencyCheck): string {
  switch (check.id) {
    case 'evaluations':
      return words.holds.evaluations(check.count ?? 0, check.superseded ?? 0);
    case 'shapes':
    case 'adoptions':
      return words.holds[check.id](check.count ?? 0);
    case 'draft':
      return words.holds.draft(check.applied);
    default:
      return words.holds[check.id];
  }
}

/**
 * #377: what the saved record is checked against whenever it is read back (a reload, a reopened
 * analysis, a read-in file, a new saved version): the checks are the shared ones, and this only
 * shows their answers. Nothing is repaired here.
 */
export function DesignConsistency({
  record,
  resolved,
  analysisId,
  studyId,
  cadId,
  cadVersions,
  draft,
}: {
  record: DesignRecord;
  resolved: ResolvedDesignInputs;
  analysisId: string;
  studyId: string;
  cadId: string;
  /** The versions of the base CAD the storage confirmed. */
  cadVersions: readonly { versionId: string; contentHash: string }[];
  draft: CadDocument | undefined;
}) {
  const checks = useMemo(
    () =>
      designRecordConsistency(record, { analysisId, studyId, cadId, cadVersions, resolved, draft }),
    [record, resolved, analysisId, studyId, cadId, cadVersions, draft],
  );
  const failed = checks.filter((c) => !c.ok).length;
  return (
    <section
      className="simulation-design-consistency"
      aria-label={words.region}
      data-consistent={failed ? 'false' : 'true'}
    >
      <details open={failed > 0}>
        <summary>
          <strong>{words.region}</strong>
          <span className="simulation-note" data-consistency-summary>
            {failed ? words.someFail(failed, checks.length) : words.allHold(checks.length)}
          </span>
        </summary>
        <ul>
          {checks.map((check) => (
            <li
              key={check.id}
              data-check={check.id}
              data-ok={check.ok ? 'true' : 'false'}
              data-applied={check.applied}
            >
              <span className="simulation-design-consistency-mark">
                {check.ok ? words.marks.ok : words.marks.failed}
              </span>
              <span>{words.checks[check.id]}</span>
              {check.ok ? (
                <span className="simulation-note">{holds(check)}</span>
              ) : (
                <ul>
                  {check.issues.map((issue, i) => (
                    <li key={i} data-issue={issue.code} data-subject={issue.subject}>
                      {words.issue(issue.code, issue.subject)}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}
