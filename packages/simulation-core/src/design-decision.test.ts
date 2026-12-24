import { describe, expect, it } from 'vitest';
import { applyCadOperation, cadContentHash } from '@editor-platform/cad-core';
import {
  adoptionReview,
  appliedGeneration,
  confirmAdoption,
  confirmDesignRequirement,
  decisionGates,
  designEvaluation,
  designInputHash,
  designRecordFixtures,
  evaluationHistory,
  generationCad,
  recordAdoption,
  recordRejection,
  updateDesignRequirement,
  type DesignRecord,
  type ResolvedDesignInputs,
} from './index';

const at = '2026-12-24T03:00:00.000Z';
const generation = (record: DesignRecord, id: string) =>
  record.generations.find((g) => g.id === id)!;
/** The record and inputs after a generation was adopted and its CAD saved as `versionId`. */
function adopted(
  record: DesignRecord,
  resolved: ResolvedDesignInputs,
  id: string,
  versionId: string,
) {
  const made = generationCad(record, resolved.base.cad, id);
  if (!made.ok) throw Error(made.reason);
  const cadAfter = {
    artifactId: record.base.cad.artifactId,
    versionId,
    contentHash: made.contentHash,
  };
  const evaluationId = evaluationHistory(record, resolved, id).current!.id;
  return {
    cad: made.cad,
    record: recordAdoption(record, { generationId: id, evaluationId, cadAfter, actor: null, at }),
    resolved: {
      ...resolved,
      adopted: [...resolved.adopted, { generationId: id, cadAfter, contentHash: made.contentHash }],
    },
  };
}

describe('the entries of a generation', () => {
  it('opens adoption only for a solved, passing generation on a known draft', () => {
    const { record, resolved } = designRecordFixtures({ solved: true });
    const cad = resolved.base.cad;
    expect(decisionGates(record, resolved, 'G2', { cad })).toMatchObject({
      adopt: { ok: true, evaluationId: 'E-G2-1', basis: { kind: 'base' } },
      reevaluate: { ok: true },
      reject: { ok: true, evaluationId: 'E-G2-1' },
      applied: false,
    });
    // Unmet and held: looked at and evaluated again, never adopted.
    for (const id of ['G0', 'G3'])
      expect(decisionGates(record, resolved, id, { cad })).toMatchObject({
        adopt: { ok: false, reason: 'not-passing' },
        reevaluate: { ok: true },
      });
    expect(decisionGates(record, resolved, 'G2').adopt).toEqual({ ok: false, reason: 'no-draft' });
    const synthetic = designRecordFixtures();
    expect(decisionGates(synthetic.record, synthetic.resolved, 'G2', { cad }).adopt).toEqual({
      ok: false,
      reason: 'synthetic',
    });
  });

  it('closes every entry in a read-only session and while a re-evaluation runs', () => {
    const { record, resolved } = designRecordFixtures({ solved: true });
    const cad = resolved.base.cad;
    for (const [context, reason] of [
      [{ cad, readOnly: true }, 'read-only'],
      [{ cad, running: 'G1' }, 'running'],
    ] as const) {
      const gates = decisionGates(record, resolved, 'G2', context);
      expect(gates.adopt).toEqual({ ok: false, reason });
      expect(gates.reevaluate).toEqual({ ok: false, reason });
      expect(gates.reject).toEqual({ ok: false, reason });
    }
  });

  it('neither adopts nor evaluates again outside the ranges, and rejects nothing unevaluated', () => {
    const { record, resolved } = designRecordFixtures({ solved: true });
    const cad = resolved.base.cad;
    const variables = structuredClone(record.variables);
    variables[0].min = 78;
    const narrow = confirmDesignRequirement(
      updateDesignRequirement(record, { variables }),
      null,
      at,
    );
    expect(decisionGates(narrow, resolved, 'G2', { cad })).toMatchObject({
      adopt: { ok: false, reason: 'out-of-range' },
      reevaluate: { ok: false, reason: 'out-of-range' },
      reject: { ok: false, reason: 'no-current-evaluation' },
    });
    // An edited requirement that was not confirmed again runs nothing.
    const open = updateDesignRequirement(record, { variables });
    expect(decisionGates(open, resolved, 'G1', { cad })).toMatchObject({
      adopt: { ok: false, reason: 'unconfirmed' },
      reevaluate: { ok: false, reason: 'unconfirmed' },
    });
  });

  it('follows the draft: an unrelated edit closes adoption and Undo opens it again', () => {
    const { record, resolved } = designRecordFixtures({ solved: true });
    const base = resolved.base.cad;
    const edited = applyCadOperation(base, { type: 'setParameter', parameterId: 'W', value: 83 });
    expect(decisionGates(record, resolved, 'G2', { cad: edited }).adopt).toEqual({
      ok: false,
      reason: 'stale',
    });
    expect(decisionGates(record, resolved, 'G2', { cad: base }).adopt.ok).toBe(true);
    // Applied and not saved: nothing else is adopted until it is saved or undone.
    expect(decisionGates(record, resolved, 'G1', { cad: base, pending: 'G2' }).adopt).toEqual({
      ok: false,
      reason: 'pending',
    });
  });
});

describe('the confirmation', () => {
  it('shows what changes, from the draft as it is', () => {
    const { record, resolved } = designRecordFixtures({ solved: true });
    const first = adoptionReview(record, resolved, resolved.base.cad, 'G2');
    expect(first).toMatchObject({
      ok: true,
      review: {
        evaluationId: 'E-G2-1',
        provenance: 'solved',
        verdict: 'pass',
        dimensions: [
          { parameterId: 'W', from: 80, to: 74, unit: 'mm' },
          { parameterId: 'T', from: 5, to: 6.5, unit: 'mm' },
        ],
      },
    });
    // After G2 was adopted and saved, G1 is reviewed from G2.
    const next = adopted(record, resolved, 'G2', 'cad-v2');
    expect(adoptionReview(next.record, next.resolved, next.cad, 'G1')).toMatchObject({
      ok: true,
      review: {
        dimensions: [
          { from: 74, to: 80 },
          { from: 6.5, to: 7 },
        ],
      },
    });
    expect(adoptionReview(record, resolved, resolved.base.cad, 'G3')).toEqual({
      ok: false,
      reason: 'not-passing',
    });
  });

  it('refuses when the generation was evaluated again while it was open', () => {
    const { record, resolved } = designRecordFixtures({ solved: true });
    const cad = resolved.base.cad;
    const opened = { generationId: 'G2', evaluationId: 'E-G2-1' };
    expect(confirmAdoption(record, resolved, cad, opened)).toEqual({ ok: true });
    // The re-evaluation came back held: the stress did not converge.
    const held = structuredClone(record);
    const g = generation(held, 'G2');
    g.evaluations.push(
      designEvaluation(held, g, {
        id: 'E-G2-2',
        requestId: 'again',
        at,
        provenance: 'solved',
        inputHash: designInputHash(held, resolved.base, 'G2')!,
        status: 'held',
        displacement: 0.42,
        vonMises: 61,
        reasons: ['stress-not-converged'],
      }),
    );
    expect(confirmAdoption(held, resolved, cad, opened)).toEqual({
      ok: false,
      reason: 'not-passing',
    });
    // Passing again under another evaluation is still not what was confirmed.
    const again = structuredClone(record);
    const e = structuredClone(generation(again, 'G2').evaluations[0]);
    generation(again, 'G2').evaluations.push({ ...e, id: 'E-G2-2', requestId: 'again' });
    expect(confirmAdoption(again, resolved, cad, opened)).toEqual({
      ok: false,
      reason: 'evaluation-changed',
    });
    const edited = applyCadOperation(cad, { type: 'setParameter', parameterId: 'W', value: 83 });
    expect(confirmAdoption(record, resolved, edited, opened)).toEqual({
      ok: false,
      reason: 'stale',
    });
  });
});

describe('writing a decision', () => {
  it('adds an adoption only with the saved version of that generation', () => {
    const { record, resolved } = designRecordFixtures({ solved: true });
    const next = adopted(record, resolved, 'G2', 'cad-v2');
    expect(next.record.decisions).toEqual([
      expect.objectContaining({ action: 'adopted', generationId: 'G2', evaluationId: 'E-G2-1' }),
    ]);
    expect(record.decisions).toEqual([]);
    const wrong = {
      generationId: 'G2',
      evaluationId: 'E-G2-1',
      cadAfter: { ...next.record.base.cad, versionId: 'cad-v2' },
      actor: null,
      at,
    };
    // The base's content is not G2's shape.
    expect(() => recordAdoption(record, wrong)).toThrow('design-decision-cad-after');
    expect(() =>
      recordAdoption(record, { ...wrong, generationId: 'G3', evaluationId: 'E-G3-1' }),
    ).toThrow('design-decision-');
    expect(() => recordAdoption(record, { ...wrong, evaluationId: 'E-G1-1' })).toThrow(
      'design-decision-unknown-evaluation',
    );
  });

  it('tells which generation the draft holds across saved adoptions, Undo and Redo', () => {
    const { record, resolved } = designRecordFixtures({ solved: true });
    const base = resolved.base.cad;
    const a = adopted(record, resolved, 'G1', 'cad-v2');
    const b = adopted(a.record, a.resolved, 'G2', 'cad-v3');
    // base → A → B, then Undo to A: A is applied and B can be adopted again.
    expect(appliedGeneration(b.record, b.resolved, b.cad)).toBe('G2');
    expect(appliedGeneration(b.record, b.resolved, a.cad)).toBe('G1');
    expect(decisionGates(b.record, b.resolved, 'G2', { cad: b.cad })).toMatchObject({
      adopt: { ok: false, reason: 'applied' },
      applied: true,
    });
    expect(decisionGates(b.record, b.resolved, 'G2', { cad: a.cad }).adopt).toMatchObject({
      ok: true,
      basis: { kind: 'adopted', generationId: 'G1' },
    });
    expect(appliedGeneration(b.record, b.resolved, base)).toBe(
      b.record.generations.find((g) => g.cadContentHash === cadContentHash(base))?.id,
    );
    // The history of decisions is kept whatever the draft does afterwards.
    expect(b.record.decisions.map((d) => d.generationId)).toEqual(['G1', 'G2']);
    // An adoption whose version was never saved gives no basis.
    expect(appliedGeneration(b.record, a.resolved, b.cad)).toBeUndefined();
  });

  it('adds a rejection without a CAD version and offers it once per evaluation', () => {
    const { record, resolved } = designRecordFixtures({ solved: true });
    const cad = resolved.base.cad;
    const next = recordRejection(record, {
      generationId: 'G1',
      evaluationId: 'E-G1-1',
      actor: 'ryo',
      at,
    });
    expect(next.decisions).toEqual([
      { action: 'rejected', generationId: 'G1', evaluationId: 'E-G1-1', actor: 'ryo', at },
    ]);
    expect(decisionGates(next, resolved, 'G1', { cad }).reject).toEqual({
      ok: false,
      reason: 'rejected',
    });
    // A rejected generation can still be adopted: the decisions are a history, not a lock.
    expect(decisionGates(next, resolved, 'G1', { cad }).adopt.ok).toBe(true);
    expect(() =>
      recordRejection(record, { generationId: 'G1', evaluationId: 'none', actor: null, at }),
    ).toThrow('design-decision-unknown-evaluation');
  });
});
