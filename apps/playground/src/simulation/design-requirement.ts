import { commitVersion, updateDraft, type Artifact } from '@editor-platform/artifact-core';
import {
  createDesignRecordArtifact,
  parseDesignRecord,
  simulationContentHash,
  updateDesignRequirement,
  type DesignRecord,
  type DesignRequirement,
  type DesignVariable,
  type OptimizationBase,
  type ProtectedRef,
} from '@editor-platform/simulation-core';
import type { StoredArtifact } from '../model';

declare module '../model' {
  interface StoredArtifact {
    /**
     * #304: the design record of a structural analysis (its requirement, later its generations),
     * kept with the analysis as an immutable `cad-design-record` version per save.
     */
    designRecord?: Artifact<DesignRecord>;
  }
}

/**
 * #304: what the Host knows about a requirement besides its text. The faces a load or a fixture
 * may name are the faces the analysed study loads and fixes: one face each, or the requirement
 * cannot be compared with the analysis at all.
 */
export function designFaces(
  base: OptimizationBase,
  studyId: string,
  previous: ProtectedRef[] = [],
): ProtectedRef[] {
  const { analysis } = base;
  const study = analysis.studies.find((s) => s.id === studyId);
  if (study?.kind !== 'linear-static') return [];
  const face = (targets: { kind: string; ref?: ProtectedRef['ref'] }[]) =>
    targets.length === 1 && targets[0]!.kind === 'face' ? targets[0]!.ref : undefined;
  const named = (prefix: string, refs: (ProtectedRef['ref'] | undefined)[]): ProtectedRef[] =>
    refs.flatMap((ref, i) => {
      if (!ref) return [];
      const role = i ? `${prefix}-${i + 1}` : prefix;
      // What an earlier version protects on the same face (its area) stays.
      const before = previous.find(
        (p) => p.role === role && JSON.stringify(p.ref) === JSON.stringify(ref),
      );
      return [before ?? { role, kind: 'face' as const, ref }];
    });
  const out = [
    ...named(
      'mount-face',
      analysis.constraints
        .filter((c) => study.constraintIds.includes(c.id) && c.kind === 'fixed')
        .map((c) => face(c.targets)),
    ),
    ...named(
      'load-face',
      analysis.loads
        .filter((l) => study.loadIds.includes(l.id) && l.kind === 'force')
        .map((l) => ('targets' in l ? face(l.targets) : undefined)),
    ),
  ];
  // The saved order is kept (the judging hash reads the list in order): a face of today's
  // analysis takes the place of its role, faces protected for another reason (the bolt holes)
  // stay as they are, and only new roles are added at the end.
  return [
    ...previous.map((p) => out.find((o) => o.role === p.role) ?? p),
    ...out.filter((o) => !previous.some((p) => p.role === o.role)),
  ];
}

export const faceLabel = (role: string) =>
  role
    .replace(/^mount-face/, '取付面')
    .replace(/^load-face/, '荷重面')
    .replace(/^hole-/, '穴');

/** The base CAD's length dimensions as variables, with a first range around today's value. */
export function designVariableChoices(
  base: OptimizationBase,
  previous: DesignVariable[] = [],
): (DesignVariable & { enabled: boolean })[] {
  const round = (v: number) => Number(v.toPrecision(3));
  const lengths = base.cad.parameters.filter(
    (p) => p.type === 'length' && p.value !== undefined && p.value > 0,
  );
  // The saved variables first, in their saved order: a record with generations is compared by
  // it. The CAD's other lengths follow as choices that are not taken yet.
  return [
    ...previous
      .filter((v) => lengths.some((p) => p.id === v.parameterId))
      .map((v) => ({ ...v, enabled: true })),
    ...lengths
      .filter((p) => !previous.some((v) => v.parameterId === p.id))
      .map((p, i) => ({
        parameterId: p.id,
        name: p.name,
        unit: 'mm' as const,
        min: round(p.value! * 0.75),
        max: round(p.value! * 2.5),
        initial: p.value!,
        enabled: !previous.length && i < 8,
      })),
  ];
}

export const baseOf = (base: OptimizationBase, studyId: string): DesignRecord['base'] => ({
  cad: {
    artifactId: base.analysis.source.artifactId,
    versionId: base.analysis.source.versionId,
    contentHash: base.analysis.source.contentHash,
  },
  analysis: {
    artifactId: base.analysisId,
    versionId: base.analysisVersion,
    contentHash: simulationContentHash(base.analysis),
  },
  studyId,
});

/**
 * The record with this requirement, not confirmed: a new one, or the stored one changed through
 * `updateDesignRequirement`. A record with generations keeps its base (they were judged on it).
 */
export function recordWithRequirement(
  stored: DesignRecord | undefined,
  requirement: Omit<DesignRequirement, 'revision' | 'confirmation'>,
  variables: DesignVariable[],
  protectedRefs: ProtectedRef[],
  base: DesignRecord['base'],
): DesignRecord {
  if (!stored)
    return {
      format: 'cad-design-record',
      schemaVersion: 1,
      units: 'mm-N-MPa-t-s',
      requirement: { ...structuredClone(requirement), revision: 1, confirmation: null },
      base,
      variables: structuredClone(variables),
      protectedRefs: structuredClone(protectedRefs),
      generations: [],
      decisions: [],
      rejectedProposals: [],
    };
  const next = updateDesignRequirement(stored, { requirement, variables, protectedRefs });
  if (!stored.generations.length) next.base = structuredClone(base);
  return next;
}

/** The design record the analysis keeps: its latest version, when it still reads as one. */
export function storedDesignRecord(
  record: Pick<StoredArtifact, 'designRecord'> | undefined,
): DesignRecord | undefined {
  const version = record?.designRecord?.versions.at(-1);
  return version ? parseStoredDesignRecord(version.content) : undefined;
}
/** A saved version's content as a design record; nothing when it no longer reads as one. */
export const parseStoredDesignRecord = (content: unknown): DesignRecord | undefined =>
  parseDesignRecord(structuredClone(content)).record;

/** The analysis record with `design` kept as the next immutable version of its design record. */
export async function keepDesignRecord<T extends Pick<StoredArtifact, 'designRecord' | 'name'>>(
  record: T,
  design: DesignRecord,
): Promise<T> {
  if (parseDesignRecord(structuredClone(design)).issues.length) throw Error('design-record');
  const designRecord: Artifact<DesignRecord> = record.designRecord
    ? await commitVersion(updateDraft(record.designRecord, design), null, null)
    : await createDesignRecordArtifact(`${record.name} · 設計記録`, null, design);
  return { ...record, designRecord };
}

/** The same record, or both none. Records are compared as saved content, not as objects. */
export const sameDesignRecord = (
  now: DesignRecord | undefined,
  then: DesignRecord | undefined,
): boolean =>
  now === undefined || then === undefined
    ? now === then
    : JSON.stringify(now) === JSON.stringify(then);

/**
 * The same thing asked for: the requirement with its revision and confirmation, the variables
 * and the protected faces. Generations, evaluations and decisions added meanwhile do not count.
 * An answer that was asked for one requirement is not taken into another (an edit, an import).
 */
export const sameDesignRequirement = (
  now: DesignRecord | undefined,
  then: DesignRecord | undefined,
): boolean => {
  const asked = (r: DesignRecord) => JSON.stringify([r.requirement, r.variables, r.protectedRefs]);
  return now === undefined || then === undefined ? now === then : asked(now) === asked(then);
};

export interface DesignRecordPorts<T> {
  /** The analysis record as it is now. */
  record: () => T | undefined;
  canEdit: () => boolean;
  persist: (record: T) => boolean | Promise<boolean>;
}

/**
 * The one way the Host saves a design record, whichever panel asks. `from` is the record `next`
 * was made from (none when there was none): a save whose ground is no longer the stored record
 * writes nothing, so an answer that comes late, a second writer or an import in between cannot
 * put an older record over a newer one. Making the version takes time, and a permission or the
 * record can change meanwhile: both are read again after the preparation, right before the write.
 */
export async function saveDesignRecord<T extends Pick<StoredArtifact, 'designRecord' | 'name'>>(
  ports: DesignRecordPorts<T>,
  next: DesignRecord,
  from: DesignRecord | undefined,
): Promise<boolean> {
  const latest = ports.record();
  if (!latest || !ports.canEdit()) return false;
  if (!sameDesignRecord(storedDesignRecord(latest), from)) return false;
  const kept = await keepDesignRecord(latest, next);
  if (!ports.canEdit() || ports.record() !== latest) return false;
  return ports.persist(kept);
}

export type DesignRecordUpdate = 'saved' | 'unchanged' | 'declined' | 'not-saved';
/**
 * A change made to the record as it is at the moment of the write: `change` is given the stored
 * record and answers the next one, or nothing to decline. When the record moves while the version
 * is prepared, the change is made again on the record it moved to. For everything that only adds
 * to the record (a decision, a stop reason, a confirmation taken off).
 */
export async function updateDesignRecord<T extends Pick<StoredArtifact, 'designRecord' | 'name'>>(
  ports: DesignRecordPorts<T>,
  change: (latest: DesignRecord | undefined) => DesignRecord | undefined,
): Promise<DesignRecordUpdate> {
  for (let tries = 0; tries < 3; tries++) {
    const latest = ports.record();
    if (!latest || !ports.canEdit()) return 'not-saved';
    const from = storedDesignRecord(latest);
    const next = change(from);
    if (!next) return 'declined';
    if (sameDesignRecord(next, from)) return 'unchanged';
    const kept = await keepDesignRecord(latest, next);
    if (!ports.canEdit()) return 'not-saved';
    if (ports.record() !== latest) continue;
    return (await ports.persist(kept)) ? 'saved' : 'not-saved';
  }
  return 'not-saved';
}

/**
 * The saved analysis version a design works from: the one its record names while that version
 * still holds the present content, else the newest version with that content. A later save of
 * the unchanged analysis therefore leaves the record's evaluations current.
 */
export function designAnalysisVersion(
  versions: readonly { versionId: string; contentHash: string }[],
  contentHash: string,
  analysisId: string,
  record: DesignRecord | undefined,
): string {
  const named = record?.base.analysis;
  const pinned =
    named?.artifactId === analysisId
      ? versions.find((v) => v.versionId === named.versionId && v.contentHash === contentHash)
      : undefined;
  const newest = [...versions].reverse().find((v) => v.contentHash === contentHash);
  return (pinned ?? newest)?.versionId ?? '';
}
