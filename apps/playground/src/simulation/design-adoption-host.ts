import { applyCadOperation, cadContentHash, type CadDocument } from '@editor-platform/cad-core';
import {
  adoptableGeneration,
  adoptionBasis,
  confirmAdoption,
  optimizationProposal,
  type DecisionContext,
  type DecisionGate,
  type DesignRecord,
  type DesignVersion,
  type OpenedAdoption,
  type ResolvedDesignInputs,
} from '@editor-platform/simulation-core';
import type { StudyProposal } from '../cad/study-proposal';
import type { StoredArtifact } from '../model';

/**
 * A generation applied to the CAD draft through a confirmed adoption and not recorded yet (#309,
 * 保存とUndo). Held in memory like the proposals: the record gets the adoption only once the CAD
 * with exactly that content is saved as a new version; an Undo or another edit before that ends
 * it with nothing recorded.
 */
export interface PendingAdoption {
  cadId: string;
  generationId: string;
  evaluationId: string;
  /** The content of the draft after the apply: the generation's own shape. */
  resultHash: string;
  /** The saved versions that were there at the apply: the adoption's version is a later one. */
  known: string[];
}
/** By the id of the analysis that keeps the record. */
export const pendingAdoptions = new Map<string, PendingAdoption>();

type Inputs = { record: DesignRecord; resolved: ResolvedDesignInputs };

/**
 * The proposal the CAD reviews for a confirmed adoption, or why there is none. The operation is
 * made from the record (never read from stored JSON), on the version the draft is recognised as,
 * and its result is the very content the generation was evaluated on. `check` is the Host's own
 * look right before apply, on the record and the draft as they are then.
 */
export function designAdoptionProposal(
  now: Inputs,
  opened: OpenedAdoption,
  context: DecisionContext & { cad: CadDocument },
  hooks: {
    /** The record and its inputs at the moment of the apply. */
    read(): Inputs | undefined;
    reasonText(reason: string): string;
    applied(pending: PendingAdoption): void;
    /** The saved version ids of the CAD Artifact at the moment of the apply. */
    versions(): string[];
  },
): { ok: true; proposal: StudyProposal } | { ok: false; reason: string } {
  const gate = confirmAdoption(now.record, now.resolved, opened, context);
  if (!gate.ok) return gate;
  const { record, resolved } = now;
  const adoptable = adoptableGeneration(record, resolved, opened.generationId);
  if (!adoptable.ok) return adoptable;
  const basis = adoptionBasis(record, resolved, context.cad);
  if (!basis) return { ok: false, reason: 'stale' };
  // The saved version the draft is: the base, or the version an earlier adoption was saved as.
  const from: DesignVersion | undefined =
    basis.kind === 'base'
      ? record.base.cad
      : resolved.adopted.find(
          (a) => a.generationId === basis.generationId && a.contentHash === opened.draftHash,
        )?.cadAfter;
  if (!from || from.contentHash !== opened.draftHash) return { ok: false, reason: 'stale' };
  const generation = record.generations.find((g) => g.id === opened.generationId)!;
  let operation: StudyProposal['operation'];
  try {
    operation = optimizationProposal(adoptable.study, adoptable.index, resolved.base).op;
    if (cadContentHash(applyCadOperation(context.cad, operation)) !== generation.cadContentHash)
      return { ok: false, reason: 'candidate' };
  } catch {
    return { ok: false, reason: 'candidate' };
  }
  const cadId = record.base.cad.artifactId;
  return {
    ok: true,
    proposal: {
      cadId,
      versionId: from.versionId,
      baseHash: from.contentHash,
      resultHash: generation.cadContentHash,
      analysisId: record.base.analysis.artifactId,
      analysisVersion: record.base.analysis.versionId,
      analysisHash: record.base.analysis.contentHash,
      label: `設計記録の世代 ${opened.generationId}（評価 ${opened.evaluationId}）`,
      operation,
      design: {
        check(draft) {
          const latest = hooks.read();
          const still: DecisionGate = latest
            ? confirmAdoption(latest.record, latest.resolved, opened, { cad: draft })
            : { ok: false, reason: 'read-only' };
          return still.ok ? undefined : hooks.reasonText(still.reason);
        },
        applied: () =>
          hooks.applied({
            cadId,
            generationId: opened.generationId,
            evaluationId: opened.evaluationId,
            resultHash: generation.cadContentHash,
            known: hooks.versions(),
          }),
      },
    },
  };
}

/**
 * Where an applied adoption stands against the stored CAD: still the draft and unsaved
 * (`pending`), saved as a new version with that content (`saved`, to be recorded with that
 * version), or no longer the draft before any save (`gone`: undone or edited, nothing recorded).
 */
export function settleAdoption(
  pending: PendingAdoption | undefined,
  cad: Pick<StoredArtifact, 'id' | 'versions' | 'draft'> | undefined,
):
  | { state: 'none' }
  | { state: 'pending' }
  | { state: 'gone' }
  | { state: 'saved'; cadAfter: DesignVersion } {
  if (!pending) return { state: 'none' };
  if (!cad || cad.id !== pending.cadId) return { state: 'gone' };
  const saved = [...cad.versions]
    .reverse()
    .find((v) => v.contentHash === pending.resultHash && !pending.known.includes(v.versionId));
  if (saved)
    return {
      state: 'saved',
      cadAfter: { artifactId: cad.id, versionId: saved.versionId, contentHash: saved.contentHash },
    };
  return cadContentHash(cad.draft.content as CadDocument) === pending.resultHash
    ? { state: 'pending' }
    : { state: 'gone' };
}
