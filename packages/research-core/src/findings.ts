import { canonicalEqual } from '@editor-platform/artifact-core';
import { aggregate } from './analysis';
import type { Aggregate } from './analysis';
import { contentHash } from './identity';
import type { Evidence, Finding, FindingBasis, NamedView, ResearchContent } from './model';

// Design §5.6. The hashed values are part of schema 1: sets are sorted, and labels and display
// order are left out, so only a change of meaning asks for another confirmation.

/** The observation itself. Only `rebind` keeps it across transcript versions. */
export const observationKey = (evidence: Evidence) => evidence.anchor ?? evidence.id;

const tallies = (rows: readonly { key: string; count: number }[]) =>
  Object.fromEntries(rows.map((row) => [row.key, row.count]));
function resultMeaning(result: Aggregate) {
  if (result.status !== 'ok') {
    const { status, ...reason } = result;
    return { status, ...reason };
  }
  return {
    status: result.status,
    counts: result.counts,
    denominator: result.denominator,
    rows: tallies(result.rows),
    statistics: result.statistics,
    cross:
      result.cross &&
      result.cross.rows
        .map((row) => ({
          kind: row.kind,
          key: row.key,
          target: row.target,
          denominator: row.denominator,
          excluded: row.excluded,
          missing: row.missing,
          cells: tallies(row.cells),
        }))
        // Rows are shown in the order of the choices, which may differ between versions.
        .sort((a, b) => (`${a.kind} ${a.key}` < `${b.kind} ${b.key}` ? -1 : 1)),
  };
}
const viewMeaning = (content: ResearchContent, view: NamedView) => ({
  lineageId: view.lineageId,
  questionSetIds: [...view.questionSetIds].sort(),
  filters: view.filters
    .map((f) => ({ attribute: f.attribute, values: [...f.values].sort() }))
    .sort((a, b) => (a.attribute < b.attribute ? -1 : 1)),
  crossBy: view.crossBy,
  base: view.base,
  result: resultMeaning(aggregate(content, view)),
});

/** Compute the basis of many findings of one content. Shared views are aggregated once. */
export function findingReader(content: ResearchContent) {
  const evidence = new Map(content.evidence.map((e) => [e.id, e]));
  const views = new Map(content.namedViews.map((v) => [v.id, v]));
  const meanings = new Map<string, unknown>();
  const meaning = (id: string) => {
    if (!meanings.has(id)) meanings.set(id, viewMeaning(content, views.get(id)!));
    return meanings.get(id);
  };
  const observed = (ids: readonly string[]) =>
    contentHash(ids.map((id) => observationKey(evidence.get(id)!)).sort());
  const basis = (finding: Finding): FindingBasis => ({
    statement: contentHash(finding.statement),
    qualification: contentHash(finding.qualification),
    claim: contentHash(finding.claim),
    support: observed(finding.supportIds),
    counter: observed(finding.counterIds),
    quantitative: contentHash(finding.viewIds.map(meaning)),
  });
  return {
    basis,
    status(finding: Finding): FindingStatus {
      const now = basis(finding);
      const { confirmed } = finding;
      const changed = confirmed
        ? findingBasisKeys.filter((key) => now[key] !== confirmed[key])
        : [];
      const current = !!confirmed && canonicalEqual(confirmed, now);
      const counterCount = finding.counterIds.length;
      return {
        state:
          finding.claim === 'hypothesis'
            ? 'hypothesis'
            : current && finding.supportIds.length
              ? 'supported'
              : 'recheck',
        confirmed: !!confirmed,
        changed,
        counter: !current ? 'unchecked' : counterCount ? 'checked' : 'checked-none',
        supportCount: finding.supportIds.length,
        counterCount,
      };
    },
  };
}
export const findingBasisKeys = [
  'statement',
  'qualification',
  'claim',
  'support',
  'counter',
  'quantitative',
] as const satisfies readonly (keyof FindingBasis)[];
/** The state in words, the same on screen and in a reference. */
export const findingStates = {
  hypothesis: '仮説',
  supported: '根拠で支持（確認済み）',
  recheck: '要再確認',
} as const satisfies Record<FindingStatus['state'], string>;
export interface FindingStatus {
  /** `supported` only while the confirmed meaning still holds and support exists. */
  state: 'hypothesis' | 'supported' | 'recheck';
  confirmed: boolean;
  /** What differs from the last confirmation. */
  changed: (keyof FindingBasis)[];
  counter: 'unchecked' | 'checked' | 'checked-none';
  supportCount: number;
  counterCount: number;
}
export const findingBasis = (content: ResearchContent, finding: Finding): FindingBasis =>
  findingReader(content).basis(finding);
export const findingStatus = (content: ResearchContent, finding: Finding): FindingStatus =>
  findingReader(content).status(finding);
