import { describe, expect, it } from 'vitest';
import {
  bracketDesignFixture,
  confirmDesignRequirement,
  stopDesignRun,
  updateDesignRequirement,
  isDesignRequirementConfirmed,
  requirementConditionsOpen,
} from '@editor-platform/simulation-core';
import {
  baseOf,
  designAnalysisVersion,
  designFaces,
  designVariableChoices,
  keepDesignRecord,
  sameDesignRequirement,
  saveDesignRecord,
  updateDesignRecord,
  recordWithRequirement,
  storedDesignRecord,
} from './design-requirement';

const { record, base } = bracketDesignFixture();
const { revision: _r, confirmation: _c, ...requirement } = record.requirement;

describe('the design record an analysis keeps (#304)', () => {
  it('takes the faces a requirement may name from the analysed study', () => {
    const faces = designFaces(base, 'static');
    expect(faces.map((f) => f.role)).toEqual(['mount-face', 'load-face']);
    expect(faces[0]!.ref).toEqual(record.protectedRefs[0]!.ref);
    expect(faces[1]!.ref).toEqual(record.protectedRefs[3]!.ref);
    // What a saved record protects besides (the holes, the mount face's area) is kept.
    const kept = designFaces(base, 'static', record.protectedRefs);
    expect(kept.map((f) => f.role)).toEqual(['mount-face', 'hole-1', 'hole-2', 'load-face']);
    expect(kept[0]!.expect).toEqual(record.protectedRefs[0]!.expect);
    expect(designFaces(base, 'no-such-study')).toEqual([]);
    // A load on two faces names no single face: the comparison with the analysis reports it.
    const two = structuredClone(base);
    const load = two.analysis.loads[0]!;
    if ('targets' in load) load.targets.push(load.targets[0]!);
    expect(designFaces(two, 'static').map((f) => f.role)).toEqual(['mount-face']);
  });

  it('offers the CAD’s lengths as variables and keeps saved ranges', () => {
    expect(designVariableChoices(base)).toEqual([
      { parameterId: 't', name: '板厚', unit: 'mm', min: 3, max: 10, initial: 4, enabled: true },
      {
        parameterId: 'rib',
        name: 'リブ厚',
        unit: 'mm',
        min: 2.25,
        max: 7.5,
        initial: 3,
        enabled: true,
      },
      { parameterId: 'r', name: '隅R', unit: 'mm', min: 1.5, max: 5, initial: 2, enabled: true },
    ]);
    const saved = designVariableChoices(base, [record.variables[1]!]);
    expect(saved.map((v) => [v.parameterId, v.enabled, v.max])).toEqual([
      ['rib', true, 10],
      ['t', false, 10],
      ['r', false, 5],
    ]);
  });

  it('keeps each save as an immutable version and refuses what is no design record', async () => {
    const first = recordWithRequirement(
      undefined,
      requirement,
      record.variables,
      designFaces(base, 'static'),
      baseOf(base, 'static'),
    );
    expect(first.base).toEqual(record.base);
    expect(requirementConditionsOpen(first, base)).toEqual([]);
    const analysis = { name: 'Bracket analysis' } as Parameters<typeof keepDesignRecord>[0];
    const one = await keepDesignRecord(
      analysis,
      confirmDesignRequirement(first, null, '2026-12-24T12:00:00Z'),
    );
    expect(one.designRecord).toMatchObject({
      kind: 'cad-design-record',
      name: 'Bracket analysis · 設計記録',
    });
    expect(isDesignRequirementConfirmed(storedDesignRecord(one)!)).toBe(true);
    const edited = recordWithRequirement(
      storedDesignRecord(one),
      {
        ...requirement,
        constraints: [{ ...requirement.constraints[0]!, value: 0.4 }, requirement.constraints[1]!],
      },
      record.variables,
      designFaces(base, 'static'),
      baseOf(base, 'static'),
    );
    expect(edited.requirement).toMatchObject({ revision: 2, confirmation: null });
    const two = await keepDesignRecord(one, edited);
    expect(two.designRecord!.versions).toHaveLength(2);
    expect(two.designRecord!.versions[0]).toBe(one.designRecord!.versions[0]);
    expect(isDesignRequirementConfirmed(storedDesignRecord(two)!)).toBe(false);

    const broken = structuredClone(edited);
    (broken.requirement.material as { yieldMPa: unknown }).yieldMPa = '275';
    await expect(keepDesignRecord(one, broken)).rejects.toThrow('design-record');
    const stored = structuredClone(two);
    (stored.designRecord!.versions[1]!.content as { units: string }).units = 'inch';
    // A kept version that no longer reads as a design record is not used.
    expect(storedDesignRecord(stored)).toBeUndefined();
  });

  it('reads the permission and the record again right before a save is written', async () => {
    const next = confirmDesignRequirement(
      recordWithRequirement(
        undefined,
        requirement,
        record.variables,
        designFaces(base, 'static'),
        baseOf(base, 'static'),
      ),
      null,
      '2026-12-24T12:00:00Z',
    );
    type Stored = Parameters<typeof keepDesignRecord>[0];
    const analysis = { name: 'Bracket analysis' } as Stored;
    const attempt = async (during: (state: { canEdit: boolean; record?: Stored }) => void) => {
      const state: { canEdit: boolean; record?: Stored } = { canEdit: true, record: analysis };
      const written: Stored[] = [];
      const saving = saveDesignRecord(
        {
          record: () => state.record,
          canEdit: () => state.canEdit,
          persist: (kept) => (written.push(kept), true),
        },
        next,
        undefined,
      );
      // The version is still being made: what changes now is seen before the write.
      during(state);
      return { ok: await saving, written };
    };
    const plain = await attempt(() => {});
    expect(plain.ok).toBe(true);
    expect(plain.written).toHaveLength(1);
    expect(plain.written[0]!.designRecord?.versions).toHaveLength(1);
    expect(await attempt((s) => (s.canEdit = false))).toEqual({ ok: false, written: [] });
    expect(await attempt((s) => (s.record = { ...analysis }))).toEqual({ ok: false, written: [] });
    expect(await attempt((s) => (s.record = undefined))).toEqual({ ok: false, written: [] });
  });

  it('keeps the saved order of the variables and of the protected faces', () => {
    const saved = [record.variables[2]!, record.variables[0]!];
    const choices = designVariableChoices(base, saved);
    expect(choices.filter((v) => v.enabled).map((v) => v.parameterId)).toEqual(
      saved.map((v) => v.parameterId),
    );
    expect(choices.slice(0, 2).map((v) => v.parameterId)).toEqual(saved.map((v) => v.parameterId));
    expect(choices.slice(2).every((v) => !v.enabled)).toBe(true);
    // mount-face, hole-1, hole-2, load-face: as saved, so the judging hash does not move.
    expect(designFaces(base, 'static', record.protectedRefs)).toEqual(record.protectedRefs);
    const reversed = [...record.protectedRefs].reverse();
    expect(designFaces(base, 'static', reversed)).toEqual(reversed);
    // A role the saved list does not have comes last.
    expect(designFaces(base, 'static', record.protectedRefs.slice(1)).map((p) => p.role)).toEqual([
      'hole-1',
      'hole-2',
      'load-face',
      'mount-face',
    ]);
  });
});

describe('the analysis version a design works from', () => {
  const hash = record.base.analysis.contentHash;
  const id = record.base.analysis.artifactId;
  const first = { versionId: record.base.analysis.versionId, contentHash: hash };
  const later = { versionId: 'later', contentHash: hash };
  const other = { versionId: 'other', contentHash: 'changed' };

  it('stays on the version the record names when the same content is saved again', () => {
    expect(designAnalysisVersion([first, later], hash, id, record)).toBe(first.versionId);
    expect(designAnalysisVersion([first, other, later], hash, id, record)).toBe(first.versionId);
  });

  it('is the newest version with the content when the record names none that holds it', () => {
    expect(designAnalysisVersion([first, later], hash, id, undefined)).toBe('later');
    expect(designAnalysisVersion([first, later], hash, 'another-analysis', record)).toBe('later');
    expect(designAnalysisVersion([later], hash, id, record)).toBe('later');
    // The named version exists but holds other content: the analysis changed since.
    expect(designAnalysisVersion([{ ...first, contentHash: 'old' }, later], hash, id, record)).toBe(
      'later',
    );
  });

  it('is empty while no saved version holds the content', () => {
    expect(designAnalysisVersion([other], hash, id, record)).toBe('');
    expect(designAnalysisVersion([], hash, id, record)).toBe('');
  });
});

// The shared way every panel writes the design record: a save names the record it was made
// from, an update is made on the record as it is at the write.
describe('writing the design record over the one it was made from', () => {
  type Stored = Parameters<typeof keepDesignRecord>[0];
  const first = confirmDesignRequirement(
    recordWithRequirement(
      undefined,
      requirement,
      record.variables,
      designFaces(base, 'static'),
      baseOf(base, 'static'),
    ),
    null,
    '2026-12-24T12:00:00Z',
  );
  const stopped = (r: typeof first, at: string) => stopDesignRun(r, 'cancelled', at);
  const store = async (design?: typeof first) => {
    const state: { record: Stored; canEdit: boolean; writes: number; failing: boolean } = {
      record: { name: 'Bracket analysis' } as Stored,
      canEdit: true,
      writes: 0,
      failing: false,
    };
    if (design) state.record = await keepDesignRecord(state.record, design);
    const ports = {
      record: () => state.record,
      canEdit: () => state.canEdit,
      persist: (kept: Stored) => {
        if (state.failing) return false;
        state.record = kept;
        state.writes++;
        return true;
      },
    };
    return { state, ports, now: () => storedDesignRecord(state.record) };
  };

  it('saves over the record it names and over none when there is none', async () => {
    const empty = await store();
    expect(await saveDesignRecord(empty.ports, first, undefined)).toBe(true);
    expect(empty.now()).toEqual(first);
    // A copy read back is the same record: what counts is the content, not the object.
    const next = stopped(first, '2026-12-24T12:01:00Z');
    expect(await saveDesignRecord(empty.ports, next, structuredClone(empty.now()))).toBe(true);
    expect(empty.now()).toEqual(next);
  });

  it('writes nothing when the stored record is not the one the save was made from', async () => {
    const held = await store(first);
    const mine = stopped(first, '2026-12-24T12:01:00Z');
    const theirs = stopped(first, '2026-12-24T12:02:00Z');
    expect(await saveDesignRecord(held.ports, theirs, first)).toBe(true);
    // Made from the record before theirs: an older answer does not go over the newer record.
    expect(await saveDesignRecord(held.ports, mine, first)).toBe(false);
    expect(held.now()).toEqual(theirs);
    expect(held.state.writes).toBe(1);
    // Nor a first record over one that came meanwhile (an import), nor a later one over none.
    expect(await saveDesignRecord(held.ports, first, undefined)).toBe(false);
    const empty = await store();
    expect(await saveDesignRecord(empty.ports, mine, first)).toBe(false);
    expect(empty.now()).toBeUndefined();
  });

  it('lets one of two saves from the same record through', async () => {
    const held = await store(first);
    const done = await Promise.all([
      saveDesignRecord(held.ports, stopped(first, '2026-12-24T12:01:00Z'), first),
      saveDesignRecord(held.ports, stopped(first, '2026-12-24T12:02:00Z'), first),
    ]);
    expect(done).toEqual([true, false]);
    expect(held.state.writes).toBe(1);
    expect(held.now()?.stop?.at).toBe('2026-12-24T12:01:00Z');
  });

  it('makes an update on the record as it is, again when it moved meanwhile', async () => {
    const held = await store(first);
    // Another writer's stop, stored while this update's version is still being prepared.
    const moved = await keepDesignRecord(held.state.record, stopped(first, '2026-12-24T12:03:00Z'));
    const seen: (string | undefined)[] = [];
    const updating = updateDesignRecord(held.ports, (latest) => {
      if (!seen.length) queueMicrotask(() => (held.state.record = moved));
      seen.push(latest?.stop?.at);
      return latest && updateDesignRequirement(latest, {});
    });
    expect(await updating).toBe('saved');
    expect(seen).toEqual([undefined, '2026-12-24T12:03:00Z']);
    // Both are in the record: the other writer's stop, and the confirmation taken off.
    expect(held.now()?.stop?.at).toBe('2026-12-24T12:03:00Z');
    expect(isDesignRequirementConfirmed(held.now()!)).toBe(false);
    expect(held.state.writes).toBe(1);
  });

  it('writes nothing for an update that declines, changes nothing or may not write', async () => {
    const held = await store(first);
    expect(await updateDesignRecord(held.ports, () => undefined)).toBe('declined');
    expect(await updateDesignRecord(held.ports, (latest) => latest)).toBe('unchanged');
    held.state.canEdit = false;
    expect(await updateDesignRecord(held.ports, (l) => l && stopped(l, 'x'))).toBe('not-saved');
    held.state.canEdit = true;
    held.state.failing = true;
    expect(
      await updateDesignRecord(held.ports, (l) => l && stopped(l, '2026-12-24T12:04:00Z')),
    ).toBe('not-saved');
    expect(held.state.writes).toBe(0);
    expect(held.now()).toEqual(first);
    // A change that throws is the caller's to hear of, and nothing is written.
    await expect(
      updateDesignRecord(held.ports, () => {
        throw Error('design-run-unconfirmed');
      }),
    ).rejects.toThrow('design-run-unconfirmed');
  });

  it('tells an answer for the same requirement from one for another', () => {
    const more = stopped(first, '2026-12-24T12:05:00Z');
    // What was added beside the requirement does not make it another one.
    expect(sameDesignRequirement(more, first)).toBe(true);
    expect(sameDesignRequirement(updateDesignRequirement(first, {}), first)).toBe(false);
    expect(sameDesignRequirement(undefined, first)).toBe(false);
    expect(sameDesignRequirement(first, undefined)).toBe(false);
    expect(sameDesignRequirement(undefined, undefined)).toBe(true);
  });
});
