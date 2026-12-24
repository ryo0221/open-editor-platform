import { describe, expect, it } from 'vitest';
import { applyCadOperation, cadContentHash } from '@editor-platform/cad-core';
import {
  designRecordFixtures,
  generationCad,
  openAdoption,
  recordAdoption,
  type OpenedAdoption,
} from '@editor-platform/simulation-core';
import {
  designAdoptionProposal,
  settleAdoption,
  type PendingAdoption,
} from './design-adoption-host';
import { savedAdoptions } from './design-decisions-host';

const fixture = () => designRecordFixtures({ solved: true });
const opened = (now: ReturnType<typeof fixture>, id: string, cad = now.resolved.base.cad) => {
  const made = openAdoption(now.record, now.resolved, id, { cad });
  if (!made.ok) throw Error(made.reason);
  return made.opened;
};
const hooks = (now: ReturnType<typeof fixture> | undefined, applied: PendingAdoption[] = []) => ({
  read: () => now,
  reasonText: (reason: string) => reason,
  applied: (p: PendingAdoption) => void applied.push(p),
  versions: () => ['cad-v1'],
});
const shapeOf = (now: ReturnType<typeof fixture>, id: string) => {
  const made = generationCad(now.record, now.resolved.base.cad, id);
  if (!made.ok) throw Error(made.reason);
  return made;
};

describe('the proposal the CAD reviews for a confirmed adoption', () => {
  it('is made from the record, on the base version, and ends in the generation’s content', () => {
    const now = fixture();
    const cad = now.resolved.base.cad;
    const applied: PendingAdoption[] = [];
    const made = designAdoptionProposal(now, opened(now, 'G2'), { cad }, hooks(now, applied));
    if (!made.ok) throw Error(made.reason);
    const { proposal } = made;
    const g2 = now.record.generations.find((g) => g.id === 'G2')!;
    expect(proposal).toMatchObject({
      cadId: now.record.base.cad.artifactId,
      versionId: now.record.base.cad.versionId,
      baseHash: cadContentHash(cad),
      resultHash: g2.cadContentHash,
      analysisId: now.record.base.analysis.artifactId,
      analysisVersion: now.record.base.analysis.versionId,
    });
    expect(cadContentHash(applyCadOperation(cad, proposal.operation))).toBe(g2.cadContentHash);
    // Right before apply: the same draft is let through, and what was applied is noted.
    expect(proposal.design!.check(cad)).toBeUndefined();
    proposal.design!.applied();
    expect(applied).toEqual([
      {
        cadId: proposal.cadId,
        generationId: 'G2',
        evaluationId: 'E-G2-1',
        resultHash: g2.cadContentHash,
        known: ['cad-v1'],
      },
    ]);
  });

  it('is refused by the Host’s look when the draft or the record moved, or nothing can be read', () => {
    const now = fixture();
    const cad = now.resolved.base.cad;
    const made = designAdoptionProposal(now, opened(now, 'G2'), { cad }, hooks(now));
    if (!made.ok) throw Error(made.reason);
    // The draft is another generation's shape now: not the draft that was confirmed.
    expect(made.proposal.design!.check(shapeOf(now, 'G1').cad)).toBe('stale');
    const readOnly = designAdoptionProposal(now, opened(now, 'G2'), { cad }, hooks(undefined));
    if (!readOnly.ok) throw Error(readOnly.reason);
    expect(readOnly.proposal.design!.check(cad)).toBe('read-only');
    // The record changed under the open proposal: the requirement is no longer confirmed.
    const later = { ...now, record: structuredClone(now.record) };
    later.record.requirement.confirmation = null;
    const moved = designAdoptionProposal(now, opened(now, 'G2'), { cad }, hooks(later));
    if (!moved.ok) throw Error(moved.reason);
    expect(moved.proposal.design!.check(cad)).toBe('unconfirmed');
  });

  it('makes nothing for a generation that is not adopted, or a confirmation that no longer stands', () => {
    const now = fixture();
    const cad = now.resolved.base.cad;
    const forged = (generationId: string, evaluationId: string): OpenedAdoption => ({
      generationId,
      evaluationId,
      draftHash: cadContentHash(cad),
    });
    for (const [id, reason] of [
      ['G0', 'not-passing'],
      ['G3', 'not-passing'],
    ] as const)
      expect(
        designAdoptionProposal(now, forged(id, `E-${id}-1`), { cad }, hooks(now)),
      ).toMatchObject({ ok: false, reason });
    expect(designAdoptionProposal(now, forged('G2', 'E-other'), { cad }, hooks(now))).toEqual({
      ok: false,
      reason: 'evaluation-changed',
    });
    expect(
      designAdoptionProposal(now, opened(now, 'G2'), { cad, readOnly: true }, hooks(now)),
    ).toEqual({ ok: false, reason: 'read-only' });
    expect(
      designAdoptionProposal(designRecordFixtures(), forged('G2', 'E-G2-1'), { cad }, hooks(now)),
    ).toEqual({ ok: false, reason: 'synthetic' });
  });

  it('starts from the saved version of an earlier adoption when the draft is that version', () => {
    const base = fixture();
    const g1 = shapeOf(base, 'G1');
    const cadAfter = {
      artifactId: base.record.base.cad.artifactId,
      versionId: 'cad-v2',
      contentHash: g1.contentHash,
    };
    const record = recordAdoption(base.record, {
      generationId: 'G1',
      evaluationId: 'E-G1-1',
      cadAfter,
      actor: null,
      at: '2026-12-24T05:00:00.000Z',
    });
    const adopted = savedAdoptions(record, {
      id: cadAfter.artifactId,
      versions: [{ versionId: 'cad-v2', contentHash: g1.contentHash }],
    } as never);
    const now = { record, resolved: { ...base.resolved, adopted } };
    const made = designAdoptionProposal(
      now,
      opened(now, 'G2', g1.cad),
      { cad: g1.cad },
      hooks(now),
    );
    if (!made.ok) throw Error(made.reason);
    expect(made.proposal).toMatchObject({ versionId: 'cad-v2', baseHash: g1.contentHash });
    expect(cadContentHash(applyCadOperation(g1.cad, made.proposal.operation))).toBe(
      shapeOf(base, 'G2').contentHash,
    );
  });
});

describe('where an applied adoption stands against the stored CAD', () => {
  const now = fixture();
  const g2 = shapeOf(now, 'G2');
  const pending: PendingAdoption = {
    cadId: 'cad',
    generationId: 'G2',
    evaluationId: 'E-G2-1',
    resultHash: g2.contentHash,
    known: ['v1'],
  };
  const stored = (content: unknown, versions: { versionId: string; contentHash: string }[]) =>
    ({ id: 'cad', draft: { content }, versions }) as never;
  const v1 = { versionId: 'v1', contentHash: cadContentHash(now.resolved.base.cad) };

  it('is pending while that content is the unsaved draft, and gone once it is not', () => {
    expect(settleAdoption(undefined, stored(g2.cad, [v1]))).toEqual({ state: 'none' });
    expect(settleAdoption(pending, stored(g2.cad, [v1]))).toEqual({ state: 'pending' });
    // Undone, or edited on top: nothing to record.
    expect(settleAdoption(pending, stored(now.resolved.base.cad, [v1]))).toEqual({ state: 'gone' });
    expect(settleAdoption(pending, undefined)).toEqual({ state: 'gone' });
    expect(settleAdoption({ ...pending, cadId: 'other' }, stored(g2.cad, [v1]))).toEqual({
      state: 'gone',
    });
  });

  it('is saved only by a version made after the apply with exactly that content', () => {
    const v2 = { versionId: 'v2', contentHash: g2.contentHash };
    expect(settleAdoption(pending, stored(g2.cad, [v1, v2]))).toEqual({
      state: 'saved',
      cadAfter: { artifactId: 'cad', versionId: 'v2', contentHash: g2.contentHash },
    });
    // A later version with other content does not record it; the draft decides.
    const other = { versionId: 'v2', contentHash: 'other' };
    expect(settleAdoption(pending, stored(g2.cad, [v1, other]))).toEqual({ state: 'pending' });
    // A version that was already there at the apply (the same shape, adopted before) is not it.
    expect(settleAdoption({ ...pending, known: ['v1', 'v2'] }, stored(g2.cad, [v1, v2]))).toEqual({
      state: 'pending',
    });
  });
});
