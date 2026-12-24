/**
 * What may be done with a generation of a design record, and how a decision is written
 * (docs/autonomous-design/comparison-history-design.md, 採用・却下 and 保存とUndo). Pure: the
 * Host starts re-evaluations, applies adoptions through the ordinary CAD review and saves; these
 * functions only say what is allowed and build the next record.
 */
import { cadContentHash, parameterValues, type CadDocument } from '@editor-platform/cad-core';
import {
  adoptionBasis,
  designCandidate,
  evaluationHistory,
  type ResolvedDesignInputs,
} from './design-adoption';
import { adoptionCheck, type AdoptionCheck } from './design-history';
import {
  isDesignRequirementConfirmed,
  parseDesignRecord,
  type DesignDecision,
  type DesignMeasures,
  type DesignRecord,
  type DesignVerdict,
  type DesignVersion,
} from './design-record';

export type DecisionGate = { ok: true } | { ok: false; reason: string };
export interface DecisionContext {
  /** The CAD draft an adoption would change. Without it nothing is adopted. */
  cad?: CadDocument;
  /** A read-only or shared session: every entry is closed, here and at the Host. */
  readOnly?: boolean;
  /** The generation being evaluated again, if any. One runs at a time. */
  running?: string;
  /** A generation applied to the draft and not saved yet. */
  pending?: string;
}
export interface DecisionGates {
  adopt: AdoptionCheck;
  reevaluate: DecisionGate;
  /** Open on the evaluation the rejection would name. */
  reject: { ok: true; evaluationId: string } | { ok: false; reason: string };
  /** The generation is the content of the draft now. */
  applied: boolean;
}

/** The generation whose shape the draft holds now, by the shared basis. */
export function appliedGeneration(
  record: DesignRecord,
  resolved: ResolvedDesignInputs,
  cad: CadDocument,
): string | undefined {
  const basis = adoptionBasis(record, resolved, cad);
  if (!basis) return undefined;
  if (basis.kind === 'adopted') return basis.generationId;
  return record.generations.find((g) => g.cadContentHash === record.base.cad.contentHash)?.id;
}

/**
 * The entries of one generation. Adoption is the shared check on the live draft; re-evaluation
 * needs a confirmed requirement and a candidate that can be made now; a rejection names the
 * current evaluation, so a generation without one has nothing to reject.
 */
export function decisionGates(
  record: DesignRecord,
  resolved: ResolvedDesignInputs,
  generationId: string,
  context: DecisionContext = {},
): DecisionGates {
  const no = (reason: string) => ({ ok: false as const, reason });
  const applied =
    !!context.cad && appliedGeneration(record, resolved, context.cad) === generationId;
  const closed = context.readOnly ? 'read-only' : context.running ? 'running' : undefined;
  const { current } = evaluationHistory(record, resolved, generationId);
  const candidate = designCandidate(record, resolved.base, generationId);
  const adopt = (): AdoptionCheck => {
    if (closed) return no(closed);
    if (!context.cad) return no('no-draft');
    if (context.pending) return no('pending');
    const check = adoptionCheck(record, resolved, context.cad, generationId);
    return check.ok && applied ? no('applied') : check;
  };
  return {
    adopt: adopt(),
    reevaluate: closed
      ? no(closed)
      : !isDesignRequirementConfirmed(record)
        ? no('unconfirmed')
        : candidate.ok
          ? { ok: true }
          : no(candidate.reason),
    reject: closed
      ? no(closed)
      : !current
        ? no('no-current-evaluation')
        : record.decisions.some((d) => d.action === 'rejected' && d.evaluationId === current.id)
          ? no('rejected')
          : { ok: true, evaluationId: current.id },
    applied,
  };
}

export interface AdoptionReview {
  generationId: string;
  evaluationId: string;
  provenance: 'solved' | 'synthetic';
  verdict: DesignVerdict;
  measures: DesignMeasures;
  /** Every design variable, from the value the draft holds now to the generation's. */
  dimensions: { parameterId: string; name: string; unit: 'mm'; from: number; to: number }[];
}
/** What a confirmation was opened on: the evaluation and the very draft it was shown against. */
export interface OpenedAdoption {
  generationId: string;
  evaluationId: string;
  draftHash: string;
}
/**
 * Opens the confirmation before 「CADに採用」, or says why there is nothing to confirm. It goes
 * through the same gate as the entry (read-only, a running re-evaluation, an unsaved adoption,
 * the shared adoption check). The dimensions' present values are read from the draft itself, by
 * parameter id: a draft they cannot be read from is not confirmed.
 */
export function openAdoption(
  record: DesignRecord,
  resolved: ResolvedDesignInputs,
  generationId: string,
  context: DecisionContext,
): { ok: true; opened: OpenedAdoption; review: AdoptionReview } | { ok: false; reason: string } {
  const gate = decisionGates(record, resolved, generationId, context).adopt;
  if (!gate.ok) return gate;
  const cad = context.cad!;
  const g = record.generations.find((x) => x.id === generationId)!;
  const e = g.evaluations.find((x) => x.id === gate.evaluationId)!;
  const held = parameterValues(cad);
  const dimensions: AdoptionReview['dimensions'] = [];
  for (const [i, v] of record.variables.entries()) {
    const now = held.get(v.parameterId);
    if (!now || now.type !== 'length' || !Number.isFinite(now.value))
      return { ok: false, reason: 'dimension' };
    dimensions.push({
      parameterId: v.parameterId,
      name: v.name,
      unit: v.unit,
      from: now.value,
      to: g.values[i],
    });
  }
  return {
    ok: true,
    opened: { generationId, evaluationId: e.id, draftHash: cadContentHash(cad) },
    review: {
      generationId,
      evaluationId: e.id,
      provenance: e.provenance,
      verdict: e.verdict,
      measures: structuredClone(e.measures),
      dimensions,
    },
  };
}

/**
 * Whether an opened confirmation still stands: shown while it is open, checked at the press and
 * checked again by the Host right before apply. Everything that closes the entry closes it too,
 * and it holds only for the evaluation and the draft it was opened on: a generation evaluated
 * again since, or a draft that moved (even to another known version), applies nothing.
 */
export function confirmAdoption(
  record: DesignRecord,
  resolved: ResolvedDesignInputs,
  opened: OpenedAdoption,
  context: DecisionContext,
): DecisionGate {
  const now = openAdoption(record, resolved, opened.generationId, context);
  if (!now.ok) return now;
  if (now.opened.evaluationId !== opened.evaluationId)
    return { ok: false, reason: 'evaluation-changed' };
  if (now.opened.draftHash !== opened.draftHash) return { ok: false, reason: 'draft-changed' };
  return { ok: true };
}

function withDecision(record: DesignRecord, decision: DesignDecision): DesignRecord {
  const next = { ...structuredClone(record), decisions: [...record.decisions, decision] };
  const { record: read, issues } = parseDesignRecord(next);
  if (!read) throw Error(`design-decision-${issues[0]?.code ?? 'invalid'}`);
  return read;
}
/**
 * The record with an adoption added. Called only after the adopted CAD was saved: `cadAfter` is
 * that saved version, holding exactly the generation's shape. Earlier decisions stay as they are.
 */
export const recordAdoption = (
  record: DesignRecord,
  adopted: {
    generationId: string;
    evaluationId: string;
    cadAfter: DesignVersion;
    actor: string | null;
    at: string;
  },
) =>
  withDecision(record, {
    action: 'adopted',
    generationId: adopted.generationId,
    evaluationId: adopted.evaluationId,
    cadAfter: { ...adopted.cadAfter },
    actor: adopted.actor,
    at: adopted.at,
  });
/** The record with a rejection added. The CAD is not touched. */
export const recordRejection = (
  record: DesignRecord,
  rejected: { generationId: string; evaluationId: string; actor: string | null; at: string },
) =>
  withDecision(record, {
    action: 'rejected',
    generationId: rejected.generationId,
    evaluationId: rejected.evaluationId,
    actor: rejected.actor,
    at: rejected.at,
  });
