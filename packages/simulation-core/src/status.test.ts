import { describe, expect, it } from 'vitest';
import { simulationFixture } from './fixtures';
import { convergenceJudgement } from './model';
import {
  convergenceLevelSettings,
  isUnrefinedPeakReason,
  isUnsupportedJudgementReason,
  unsupportedJudgement,
  peakNotes,
  peakStep,
  studyStatus,
  type PeakSample,
  type RunCheck,
} from './status';

const hole = () => {
  const load = simulationFixture().doc.loads.find((l) => l.kind !== 'gravity');
  if (load?.kind !== 'force' && load?.kind !== 'pressure')
    throw new Error('fixture has no targeted load');
  return load.targets[0]!;
};
const study = { convergence: { levels: 3, metrics: ['max-von-mises' as const], tolerance: 0.02 } };
const ok: RunCheck[] = (['mapping', 'load', 'quality', 'solver', 'equilibrium'] as const).map(
  (name) => ({ name, pass: true, detail: '' }),
);

describe('study status (R3d-2b)', () => {
  it('refines every size by 1/√2 per level', () => {
    const base = simulationFixture().doc.mesh;
    const mesh = {
      ...base,
      size: 8,
      minSize: 1,
      local: [{ target: base.local[0]?.target ?? hole(), size: 2 }],
    };
    const levels = convergenceLevelSettings(mesh, 3);
    expect(levels.map((l) => l.size)).toEqual([8, 8 * Math.SQRT1_2, 4.000000000000001]);
    expect(levels[2]!.minSize).toBeCloseTo(0.5, 12);
    expect(levels[2]!.local[0]!.size).toBeCloseTo(1, 12);
    expect(levels[0]).toEqual(mesh);
    for (const bad of [0, 1.5, 5, Number.NaN])
      expect(() => convergenceLevelSettings(mesh, bad)).toThrow(RangeError);
  });

  it('is verified when all checks pass and the metrics settle within the tolerance', () => {
    const r = studyStatus({
      study,
      checks: ok,
      levels: [{ 'max-von-mises': 300 }, { 'max-von-mises': 305 }, { 'max-von-mises': 306 }],
    });
    expect(r.status).toBe('verified');
    expect(r.changes['max-von-mises']).toBeCloseTo(1 / 306, 12);
  });

  it('is a reference result when a check fails, a level is missing or a metric still moves', () => {
    const moving = studyStatus({
      study,
      checks: ok,
      levels: [{ 'max-von-mises': 200 }, { 'max-von-mises': 250 }, { 'max-von-mises': 300 }],
    });
    expect(moving.status).toBe('reference');
    expect(moving.reasons[0]).toMatch(/max-von-mises changed 16\.67%/);
    const short = studyStatus({ study, checks: ok, levels: [{ 'max-von-mises': 1 }] });
    expect(short.status).toBe('reference');
    expect(short.reasons).toEqual([
      'convergence: 1 of 3 levels solved',
      'convergence: not confirmed with fewer than 2 levels',
    ]);
    // A one-level study is allowed, but cannot be verified.
    const single = studyStatus({
      study: { convergence: { ...study.convergence, levels: 1 } },
      checks: ok,
      levels: [{ 'max-von-mises': 1 }],
    });
    expect(single).toMatchObject({
      status: 'reference',
      reasons: ['convergence: not confirmed with fewer than 2 levels'],
    });
    // Every check must be there: none, or one left out, is not evidence.
    const settled = [{ 'max-von-mises': 1 }, { 'max-von-mises': 1 }, { 'max-von-mises': 1 }];
    expect(studyStatus({ study, checks: [], levels: settled }).reasons).toEqual(
      ['mapping', 'load', 'quality', 'solver', 'equilibrium'].map((n) => `${n}: not checked`),
    );
    expect(
      studyStatus({ study, checks: ok.filter((c) => c.name !== 'equilibrium'), levels: settled }),
    ).toMatchObject({ status: 'reference', reasons: ['equilibrium: not checked'] });
    const unsolved = studyStatus({
      study,
      checks: ok.map((c) =>
        c.name === 'solver' ? { ...c, pass: false, detail: 'not converged' } : c,
      ),
      levels: [{ 'max-von-mises': 1 }, { 'max-von-mises': 1 }, { 'max-von-mises': 1 }],
    });
    expect(unsolved).toMatchObject({ status: 'reference', reasons: ['solver: not converged'] });
    const unmeasured = studyStatus({ study, checks: ok, levels: [{}, {}, {}] });
    expect(unmeasured.reasons).toEqual([
      'convergence: max-von-mises not measured on the last two levels',
    ]);
  });

  it('fails without a result', () => {
    expect(
      studyStatus({ study, failure: 'mapping: load L1 is ambiguous', checks: [], levels: [] }),
    ).toEqual({
      status: 'failed',
      reasons: ['mapping: load L1 is ambiguous'],
      changes: {},
    });
  });
});

// #395: the judgement's versions, and what the mesh at the stress peak did between two levels.
describe('the convergence judgement and the stress peak (#395)', () => {
  const peak = (x: number, sizeMm: number, edge?: PeakSample['edge']): PeakSample => ({
    at: [x, 0, 0],
    sizeMm,
    ...(edge ? { edge } : {}),
  });
  const settled = [{ 'max-von-mises': 100 }, { 'max-von-mises': 101 }];
  const two = { convergence: { ...study.convergence, levels: 2 } };
  const strict = { convergence: { ...two.convergence, judgement: 2 as const } };
  const stalled = 'peak-not-refined: element size at the stress peak 2.12 → 2.12 mm';

  it('reads a document without a version as version 1', () => {
    expect([convergenceJudgement(two), convergenceJudgement(strict)]).toEqual([1, 2]);
  });

  it('tells a refined peak, an unrefined one, a moved one and one at a sharp edge apart', () => {
    expect(peakStep(peak(0, 2), peak(0.5, 1))).toBe('refined');
    expect(peakStep(peak(0, 2), peak(0.5, 2))).toBe('stalled');
    expect(peakStep(peak(0, 2), peak(3, 1))).toBe('moved');
    expect(peakNotes([peak(0, 2)])).toEqual([]);
    expect(peakNotes([peak(0, 2), peak(0.5, 1)])).toEqual([]);
    expect(peakNotes([peak(0, 2.118), peak(0, 2.118)])).toEqual([stalled]);
    expect(peakNotes([peak(0, 2), peak(3, 1)])).toEqual([
      'peak-moved: the stress peak moved 3.00 mm (element size 2.00 mm)',
    ]);
    // Refined, and within its element size of an edge folded in by 90°: a note, not a hold.
    const sharp = peakNotes([peak(0, 2), peak(0.5, 1, { angleDeg: 270, distanceMm: 0.25 })]);
    expect(sharp).toEqual([
      'peak-at-sharp-edge: 0.25 mm from a 270° re-entrant edge (element size 1.00 mm)',
    ]);
    expect(peakNotes([peak(0, 2), peak(0.5, 1, { angleDeg: 270, distanceMm: 5 })])).toEqual([]);
    // Only the last step is read; a level whose peak was not located cannot show refinement.
    expect(peakNotes([peak(0, 2), peak(0, 2), peak(0.5, 1)])).toEqual([]);
    expect(peakNotes([peak(0, 2), undefined]).map(isUnrefinedPeakReason)).toEqual([true]);
    expect([stalled, 'peak-moved', sharp[0]!, 'not-converged'].map(isUnrefinedPeakReason)).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });

  it('keeps version 1 verified with the notes beside it, and holds version 2', () => {
    const peaks = [peak(0, 2.118), peak(0, 2.118)];
    const old = studyStatus({ study: two, checks: ok, levels: settled, peaks });
    expect([old.status, old.reasons, old.notes]).toEqual(['verified', [], [stalled]]);
    const held = studyStatus({ study: strict, checks: ok, levels: settled, peaks });
    expect([held.status, held.reasons, held.notes]).toEqual(['reference', [stalled], [stalled]]);
    // Refined in place: verified under both.
    const fine = [peak(0, 2), peak(0.5, 1)];
    for (const s of [two, strict]) {
      const r = studyStatus({ study: s, checks: ok, levels: settled, peaks: fine });
      expect([r.status, r.notes]).toEqual(['verified', undefined]);
    }
    // Version 2 without the peaks cannot confirm the refinement; version 1 never asked.
    expect(studyStatus({ study: strict, checks: ok, levels: settled }).status).toBe('reference');
    expect(studyStatus({ study: two, checks: ok, levels: settled })).toEqual({
      status: 'verified',
      reasons: [],
      changes: { 'max-von-mises': 1 / 101 },
    });
    // A study that reads no stress is not held on the stress peak.
    const stiff = {
      convergence: { ...strict.convergence, metrics: ['max-displacement' as const] },
    };
    const moved = [{ 'max-displacement': 1 }, { 'max-displacement': 1.001 }];
    expect(studyStatus({ study: stiff, checks: ok, levels: moved, peaks }).status).toBe('verified');
  });

  it('holds version 2 for a level the size limit left unsolved', () => {
    const unsolved = 'mesh-too-large: level 2 has 40000 nodes, 25000 elements';
    const r = studyStatus({ study: strict, checks: ok, levels: settled.slice(0, 1), unsolved });
    expect(r.status).toBe('reference');
    expect(r.reasons).toContain(unsolved);
    expect(r.reasons).toContain('convergence: 1 of 2 levels solved');
  });

  it('holds version 2 for an analysis method it cannot check, apart from an unsettled stress (#447)', () => {
    const way = (unsupported: 'shell' | 'bonded', s: typeof strict | typeof two = strict) =>
      studyStatus({ study: s, checks: ok, levels: settled, unsupported });
    for (const kind of ['shell', 'bonded'] as const) {
      const r = way(kind);
      expect(r.status).toBe('reference');
      expect(r.reasons).toHaveLength(1);
      expect(isUnsupportedJudgementReason(r.reasons[0]!)).toBe(true);
      // Not the reasons of a stress whose refinement failed or is unknown.
      expect(r.reasons.some(isUnrefinedPeakReason)).toBe(false);
      expect(r.reasons.some((x) => x.startsWith('convergence:'))).toBe(false);
    }
    // A stress that really did not settle is said beside it, under its own reason.
    const moving = studyStatus({
      study: strict,
      checks: ok,
      levels: [{ 'max-von-mises': 100 }, { 'max-von-mises': 110 }],
      unsupported: 'shell',
    });
    expect(moving.reasons.filter((x) => x.startsWith('convergence:'))).toHaveLength(1);
    expect(moving.reasons.filter(isUnsupportedJudgementReason)).toHaveLength(1);
    // Version 1, chosen by name, is judged as before: never switched to, never switched from.
    expect(way('shell', two)).toMatchObject({ status: 'verified', reasons: [] });
    // Which analyses these are.
    const solid = {};
    expect(unsupportedJudgement(solid, strict, false)).toBeUndefined();
    expect(unsupportedJudgement(solid, strict, true)).toBe('shell');
    expect(unsupportedJudgement({ bonds: [{}] as never }, strict, false)).toBe('bonded');
    expect(unsupportedJudgement({ bonds: [{}] as never }, two, true)).toBeUndefined();
    expect(unsupportedJudgement(solid, { ...strict, kind: 'modal' }, true)).toBeUndefined();
  });
});
