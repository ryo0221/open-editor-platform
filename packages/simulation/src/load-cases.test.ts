import { describe, expect, it } from 'vitest';
import { appliedAsAsked, caseRows, casesAction, stepLoadCases, type LoadCase } from './load-cases';

// The loaded face of the 79.60% bar.
const face = [60, 10, 10, 400];
// What study-step.py answered on the 2.5 mm mesh (Gmsh 4.15.1, NGSolve 6.2.2608).
const solved = {
  tension: [
    [620, 0, 0],
    [0, 6200, -6200],
  ],
  'bend-y': [
    [0, 0, 0],
    [0, 6200, 0],
  ],
  'bend-z': [
    [0, 0, 0],
    [0, 0, 6200],
  ],
  'shear-y': [
    [0, 620, 0],
    [-6200, 0, 37200],
  ],
  'shear-z': [
    [0, 0, 620],
    [6200, -37200, 0],
  ],
} as const;
const answer = (id: keyof typeof solved) => ({
  id,
  applied: solved[id][0],
  appliedMoment: solved[id][1],
});

describe('load cases', () => {
  it('recognises each load the solver applied, and only that one', () => {
    for (const load of stepLoadCases)
      for (const other of stepLoadCases)
        expect(appliedAsAsked(load, answer(other.id), face.slice(0, 3))).toBe(load === other);
  });

  it('is as strict far from the origin as at it', () => {
    const at = [1e6, -3e5, 2e5];
    // The resultants of a load at `at`, each off by a share of its own size.
    const applied = (load: LoadCase, force = 0, moment = 0) => {
      const f = load.force.map((v) => v * (1 + force));
      const arm = [0, 1, 2].map(
        (i) => at[(i + 1) % 3]! * f[(i + 2) % 3]! - at[(i + 2) % 3]! * f[(i + 1) % 3]!,
      );
      return { applied: f, appliedMoment: load.moment.map((v, i) => v * (1 + moment) + arm[i]!) };
    };
    for (const load of stepLoadCases) {
      expect(appliedAsAsked(load, applied(load), at)).toBe(true);
      expect(appliedAsAsked(load, applied(load, -1, -1), at)).toBe(false);
      expect(appliedAsAsked(load, applied(load, 1e-5, 1e-5), at)).toBe(false);
      // The numbers of no load at all, which a scale that grows with the place would let pass.
      expect(appliedAsAsked(load, { applied: [0, 0, 0], appliedMoment: [0, 0, 0] }, at)).toBe(
        false,
      );
    }
  });

  it('does not take a missing or non-finite resultant for a load', () => {
    const [tension] = stepLoadCases;
    expect(
      appliedAsAsked(tension, { applied: [620, 0, 0], appliedMoment: [0, NaN, 0] }, face),
    ).toBe(false);
    expect(appliedAsAsked(tension, { applied: [620], appliedMoment: [0, 0, 0] }, face)).toBe(false);
  });

  it('asks for every case on one face, without the labels of the screen', () => {
    const action = casesAction('load', face, stepLoadCases);
    expect(action.faces).toEqual([face]);
    expect(action.cases[1]).toEqual({ id: 'bend-y', force: [0, 0, 0], moment: [0, 6200, 0] });
  });

  it('gives each case the mesh they share, and refuses an answer to other cases', () => {
    const row = { mesh: 'm', cases: stepLoadCases.map((c) => answer(c.id)) };
    expect(caseRows(row, stepLoadCases)[2]).toEqual({ mesh: 'm', ...answer('bend-z') });
    expect(() => caseRows({ ...row, cases: row.cases.slice(1) }, stepLoadCases)).toThrow();
    expect(() => caseRows({ ...row, cases: [...row.cases].reverse() }, stepLoadCases)).toThrow();
  });
});
