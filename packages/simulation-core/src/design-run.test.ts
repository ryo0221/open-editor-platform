import { describe, expect, it } from 'vitest';
import {
  addDesignGeneration,
  beginDesignAttempt,
  bracketDesignFixture,
  confirmDesignRequirement,
  convergenceLevelSettings,
  currentEvaluation,
  designCandidate,
  evaluationHistory,
  evaluationsUsed,
  finishDesignAttempt,
  nextDesignWork,
  isUnrefinedPeakReason,
  parseDesignRecord,
  runCheckNames,
  simulationInputHash,
  updateDesignRequirement,
  type DesignGeneration,
  type DesignRecord,
  type DesignRunRequest,
  type ResolvedDesignInputs,
  type SimulationRunRecord,
} from './index';

const fixture = bracketDesignFixture();
const { base } = fixture;
const at = '2026-12-24T12:00:00Z';
const resolved: ResolvedDesignInputs = { base, volumeOf: () => 17_621, adopted: [] };
const builds = { kernelBuild: 'kernel', mesherBuild: 'mesher', solverBuild: 'solver' };
const shape = (record: DesignRecord, ok = true): DesignGeneration['geometry'] => ({
  status: ok ? 'ok' : 'rejected',
  reasons: ok ? [] : ['hole-moved'],
  volumeMm3: ok ? 17_621 : null,
  kernelBuild: ok ? 'kernel' : null,
  faces: record.protectedRefs.map(({ role }) => ({ role, resolved: ok })),
});
const confirmed = (record = fixture.record) => confirmDesignRequirement(record, 'user', at);
/** A confirmed record with generations of these values, each with a made shape. */
const started = (...values: number[][]) =>
  values.reduce(
    (record, v, i) =>
      addDesignGeneration(record, base, {
        id: `G${i}`,
        parent: i ? `G${i - 1}` : null,
        origin: i ? 'manual' : 'initial',
        values: v,
        geometry: shape(record),
      }),
    confirmed(),
  );
/** A made-up run of a generation's candidate: three levels, the last two apart by `drift`. */
function run(record: DesignRecord, id: string, displacement: number, stress: number, drift = 0) {
  const candidate = designCandidate(record, base, id);
  if (!candidate.ok) throw Error(candidate.reason);
  const levels = convergenceLevelSettings(candidate.request.analysis.mesh, 3);
  return {
    id: `run-${id}`,
    studyId: record.base.studyId,
    inputs: {
      simulationHash: simulationInputHash(candidate.request.analysis),
      cadContentHash: candidate.request.contentHash,
      ...builds,
    },
    levels: levels.map(({ size }, i) => ({
      size,
      nodes: 1000 * (i + 1),
      elements: 4000 * (i + 1),
      metrics: {
        'max-displacement': displacement,
        'max-von-mises': stress * (1 - drift * (levels.length - 1 - i)),
        'reaction-force': 500,
      },
    })),
    checks: runCheckNames.map((name) => ({ name, pass: true, detail: 'made up' })),
    status: drift ? 'reference' : 'verified',
    reasons: drift ? ['not-converged'] : [],
  } satisfies SimulationRunRecord;
}
const resume = (requestId: string): DesignRunRequest => ({ requestId, mode: 'resume' });
const work = (record: DesignRecord, request: DesignRunRequest) => {
  const next = nextDesignWork(record, resolved, request);
  return next.ok ? next.generationIds : next.reason;
};
let serial = 0;
const begin = (record: DesignRecord, id: string, requestId = 'R1') => {
  const evaluationId = `E${++serial}`;
  const next = beginDesignAttempt(record, base, id, { requestId, evaluationId, at });
  return { ...next, evaluationId };
};
/** One generation solved to a verified result. */
const solve = (record: DesignRecord, id: string, requestId = 'R1', d = 0.3, s = 60) => {
  const a = begin(record, id, requestId);
  expect(a.started).toBe(true);
  return finishDesignAttempt(a.record, base, a.evaluationId, {
    status: 'evaluated',
    run: run(a.record, id, d, s),
  });
};
const valid = (record: DesignRecord) =>
  expect(parseDesignRecord(JSON.parse(JSON.stringify(record))).issues).toEqual([]);
const rows = (record: DesignRecord, id: string) =>
  record.generations.find((g) => g.id === id)!.evaluations.map((e) => e.status);

describe('the transitions of a design run (#306)', () => {
  it('has no work and reserves nothing before the requirement is confirmed', () => {
    expect(work(fixture.record, resume('R1'))).toBe('unconfirmed');
    expect(() =>
      addDesignGeneration(fixture.record, base, {
        id: 'G0',
        parent: null,
        origin: 'initial',
        values: [4, 3, 2],
        geometry: shape(fixture.record),
      }),
    ).toThrow('design-run-unconfirmed');
    const record = started([4, 3, 2]);
    const open = updateDesignRequirement(record, {});
    expect(work(open, resume('R1'))).toBe('unconfirmed');
    expect(() => begin(open, 'G0')).toThrow('design-run-unconfirmed');
    // The analysis no longer carries the requirement's load.
    const other = { ...resolved, base: structuredClone(base) };
    const load = other.base.analysis.loads[0]!;
    if (load.kind === 'force') load.force = [600, 0, 0];
    expect(nextDesignWork(record, other, resume('R1'))).toEqual({
      ok: false,
      reason: 'conditions',
    });
  });

  it('adds generations inside the ranges, with the dimensions they change', () => {
    const record = started([4, 3, 2], [6, 3, 2.5]);
    valid(record);
    expect(
      record.generations.map((g) => [g.id, g.parent, g.changes.map((c) => c.parameterId)]),
    ).toEqual([
      ['G0', null, []],
      ['G1', 'G0', ['t', 'r']],
    ]);
    expect(record.generations[1]!.changes[0]).toEqual({
      parameterId: 't',
      from: 4,
      to: 6,
      unit: 'mm',
      reason: '',
    });
    expect(record.generations[1]!.cadContentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(record.generations[1]!.cadContentHash).not.toBe(record.generations[0]!.cadContentHash);
    const add = (input: Partial<DesignGeneration>) =>
      addDesignGeneration(record, base, {
        id: 'G2',
        parent: 'G1',
        origin: 'manual',
        values: [5, 3, 2],
        geometry: shape(record),
        ...input,
      });
    expect(() => add({ values: [11, 3, 2] })).toThrow('design-generation-range');
    expect(() => add({ values: [5, 3] })).toThrow('design-generation-range');
    expect(() => add({ id: 'G1' })).toThrow('design-generation-id');
    expect(() => add({ parent: 'G9' })).toThrow('design-unknown-parent');
    // A proposed generation carries its proposal, and only a proposed one does.
    expect(() => add({ origin: 'rule-proposal' })).toThrow('design-generation-proposal');
    const few = structuredClone(record);
    few.requirement.limits.generations = 2;
    expect(() =>
      addDesignGeneration(confirmed(few), base, {
        id: 'G2',
        parent: 'G1',
        origin: 'manual',
        values: [5, 3, 2],
        geometry: shape(record),
      }),
    ).toThrow('design-generation-limit');
  });

  it('reserves an attempt before solving and ends it once', () => {
    const record = started([4, 3, 2]);
    expect(work(record, resume('R1'))).toEqual(['G0']);
    const a = begin(record, 'G0');
    expect(rows(a.record, 'G0')).toEqual(['started']);
    valid(a.record);
    // The reservation is in the record: a reload counts the same.
    expect(evaluationsUsed(JSON.parse(JSON.stringify(a.record)) as DesignRecord)).toBe(1);
    expect(() =>
      beginDesignAttempt(a.record, base, 'G0', {
        requestId: 'R1',
        evaluationId: a.evaluationId,
        at,
      }),
    ).toThrow('design-evaluation-id');
    const done = finishDesignAttempt(a.record, base, a.evaluationId, {
      status: 'evaluated',
      run: run(a.record, 'G0', 0.82, 96),
    });
    valid(done);
    const e = currentEvaluation(done, resolved, 'G0')!;
    expect(e).toMatchObject({
      id: a.evaluationId,
      status: 'evaluated',
      verdict: 'fail',
      environment: builds,
    });
    expect(e.measures['max-displacement'].value).toBe(0.82);
    expect(e.measures['yield-safety-factor'].value).toBeCloseTo(275 / 96, 12);
    expect(e.measures.mass.value).toBeCloseTo(17_621 * 2.7e-6, 12);
    expect(e.checks.map((c) => c.verdict)).toEqual(['fail', 'fail']);
    expect(e.convergence).toEqual([
      { metric: 'max-displacement', change: 0, tolerance: 0.02 },
      { metric: 'max-von-mises', change: 0, tolerance: 0.02 },
    ]);
    expect(evaluationsUsed(done)).toBe(1);
    expect(() =>
      finishDesignAttempt(done, base, a.evaluationId, { status: 'cancelled', reasons: [] }),
    ).toThrow('design-attempt-finished');
    expect(() =>
      finishDesignAttempt(done, base, 'E-none', { status: 'cancelled', reasons: [] }),
    ).toThrow('design-unknown-evaluation');
    // Nothing left to do, and the request sent again does nothing.
    expect(work(done, resume('R1'))).toEqual([]);
    expect(work(done, resume('R2'))).toEqual([]);
  });

  it('tells a held result, a failed solve and a rejected shape apart', () => {
    let record = started([4, 3, 2], [6, 3, 2], [7, 3, 2]);
    record = addDesignGeneration(record, base, {
      id: 'G3',
      parent: 'G2',
      origin: 'manual',
      values: [8, 3, 2],
      geometry: shape(record, false),
    });
    const held = begin(record, 'G0');
    record = finishDesignAttempt(held.record, base, held.evaluationId, {
      status: 'held',
      run: run(held.record, 'G0', 0.3, 60, 0.1),
    });
    const failed = begin(record, 'G1');
    record = finishDesignAttempt(failed.record, base, failed.evaluationId, {
      status: 'solve-failed',
      reasons: ['mesh'],
      environment: builds,
    });
    const shaped = begin(record, 'G3');
    record = finishDesignAttempt(shaped.record, base, shaped.evaluationId, {
      status: 'geometry-rejected',
      reasons: ['hole-moved'],
    });
    valid(record);
    const of = (id: string) => currentEvaluation(record, resolved, id)!;
    // The reference values stay, as a hold: no safety factor from a stress still moving.
    expect(of('G0')).toMatchObject({ status: 'held', verdict: 'hold', reasons: ['not-converged'] });
    expect(of('G0').measures['max-displacement'].value).toBe(0.3);
    expect(of('G0').measures['max-von-mises'].value).toBe(60);
    expect(of('G0').measures['yield-safety-factor'].value).toBeNull();
    expect(of('G0').convergence[1]!.change).toBeCloseTo(0.1, 12);
    expect(of('G1')).toMatchObject({ status: 'solve-failed', verdict: 'error', reasons: ['mesh'] });
    expect(of('G1').measures['max-displacement'].value).toBeNull();
    expect(of('G3')).toMatchObject({ status: 'geometry-rejected', verdict: 'error' });
    // Each of them is a result: a resume runs only what has none.
    expect(work(record, resume('R2'))).toEqual(['G2']);
  });

  it('counts lost, failed and cancelled attempts and never passes the evaluation limit', () => {
    let record = started([4, 3, 2], [6, 3, 2], [7, 3, 2]);
    record.requirement.limits.evaluations = 3;
    record = confirmed(record);
    // The Host fell over while G0 ran, failed once on G1, and the user cancelled G1's retry.
    record = begin(record, 'G0').record;
    const b = begin(record, 'G1');
    record = finishDesignAttempt(b.record, base, b.evaluationId, {
      status: 'host-failed',
      reasons: ['host'],
    });
    const c = begin(record, 'G1', 'R2');
    record = finishDesignAttempt(c.record, base, c.evaluationId, {
      status: 'cancelled',
      reasons: ['user'],
    });
    valid(record);
    expect(evaluationsUsed(record)).toBe(3);
    expect(rows(record, 'G0')).toEqual(['started']);
    expect(rows(record, 'G1')).toEqual(['host-failed', 'cancelled']);
    expect(evaluationHistory(record, resolved, 'G1').lastAttempt?.status).toBe('cancelled');
    // Every resume lists them again, and every attempt is refused without being counted.
    for (const request of ['R3', 'R4', 'R5']) {
      expect(work(record, resume(request))).toEqual(['G0', 'G1', 'G2']);
      for (const id of ['G0', 'G1', 'G2']) {
        const next = begin(record, id, request);
        expect(next.started).toBe(false);
        record = next.record;
      }
      expect(evaluationsUsed(record)).toBe(3);
    }
    expect(rows(record, 'G0')).toEqual(['started', 'budget-exceeded']);
    expect(rows(record, 'G2')).toEqual(['budget-exceeded']);
    valid(record);
    // A higher limit is no new revision: the count stands and the rest runs.
    const more = structuredClone(record.requirement);
    more.limits.evaluations = 6;
    record = confirmed(updateDesignRequirement(record, { requirement: more }));
    expect(record.requirement.revision).toBe(1);
    expect(evaluationsUsed(record)).toBe(3);
    for (const id of ['G0', 'G1', 'G2']) record = solve(record, id, 'R6');
    expect(evaluationsUsed(record)).toBe(6);
    expect(work(record, resume('R7'))).toEqual([]);
    expect(begin(record, 'G0', 'R7').started).toBe(false);
    valid(record);
  });

  it('continues a request sent again and re-evaluates only when asked', () => {
    let record = started([4, 3, 2], [6, 3, 2]);
    record = solve(record, 'G0', 'R1');
    // R1 sent again: G0 is done under it, G1 is still to do.
    expect(work(record, resume('R1'))).toEqual(['G1']);
    record = solve(record, 'G1', 'R1');
    const first = currentEvaluation(record, resolved, 'G0')!.id;
    const again: DesignRunRequest = { requestId: 'R2', mode: 'reevaluate', generationIds: ['G0'] };
    expect(work(record, again)).toEqual(['G0']);
    // A cancelled re-evaluation leaves the earlier evaluation current.
    const cancelled = begin(record, 'G0', 'R2');
    record = finishDesignAttempt(cancelled.record, base, cancelled.evaluationId, {
      status: 'cancelled',
      reasons: ['user'],
    });
    expect(currentEvaluation(record, resolved, 'G0')!.id).toBe(first);
    expect(evaluationHistory(record, resolved, 'G0').lastAttempt?.status).toBe('cancelled');
    expect(work(record, again)).toEqual(['G0']);
    record = solve(record, 'G0', 'R2', 0.31, 61);
    const second = currentEvaluation(record, resolved, 'G0')!;
    expect(second.id).not.toBe(first);
    expect(second.measures['max-displacement'].value).toBe(0.31);
    expect(rows(record, 'G0')).toEqual(['evaluated', 'cancelled', 'evaluated']);
    // The same request again adds nothing.
    expect(work(record, again)).toEqual([]);
    valid(record);
    expect(work(record, { requestId: 'R3', mode: 'reevaluate' })).toBe('generations');
    expect(work(record, { requestId: 'R3', mode: 'reevaluate', generationIds: ['G9'] })).toBe(
      'unknown-generation',
    );
    expect(work(record, { requestId: 'R3', mode: 'resume', generationIds: ['G0'] })).toBe(
      'generations',
    );
  });

  it('does not use results of other conditions, nor generations outside the ranges', () => {
    let record = started([4, 3, 2], [9, 3, 2]);
    record = solve(record, 'G0');
    record = solve(record, 'G1');
    // A stricter limit: every evaluation is stale history and has to be made again.
    const stricter = structuredClone(record.requirement);
    stricter.constraints[0]!.value = 0.4;
    const edited = confirmed(updateDesignRequirement(record, { requirement: stricter }));
    expect(edited.requirement.revision).toBe(2);
    expect(currentEvaluation(edited, resolved, 'G0')).toBeUndefined();
    expect(evaluationHistory(edited, resolved, 'G0').completed).toHaveLength(1);
    expect(evaluationsUsed(edited)).toBe(0);
    expect(work(edited, resume('R2'))).toEqual(['G0', 'G1']);
    // A narrower range leaves G1 as history: not run, not re-evaluated.
    const narrow = confirmed(
      updateDesignRequirement(record, {
        variables: record.variables.map((v, i) => (i ? v : { ...v, max: 8 })),
      }),
    );
    expect(work(narrow, resume('R2'))).toEqual(['G0']);
    expect(work(narrow, { requestId: 'R2', mode: 'reevaluate', generationIds: ['G1'] })).toBe(
      'out-of-range',
    );
    expect(() => begin(narrow, 'G1')).toThrow('design-run-no-candidate');
    // The requirement changed while a candidate was being solved: its result is not judged.
    const running = begin(started([4, 3, 2]), 'G0');
    const meanwhile = confirmed(updateDesignRequirement(running.record, { requirement: stricter }));
    const late = finishDesignAttempt(meanwhile, base, running.evaluationId, {
      status: 'evaluated',
      run: run(running.record, 'G0', 0.3, 60),
    });
    expect(late.generations[0]!.evaluations[0]).toMatchObject({
      status: 'cancelled',
      reasons: ['requirement-changed'],
      verdict: null,
    });
    expect(late.generations[0]!.evaluations[0]!.run).toBeUndefined();
    valid(late);
    expect(work(late, resume('R2'))).toEqual(['G0']);
  });

  it('reads convergence as the run does, also when a value falls between the levels', () => {
    // 100 → 98.02 MPa: 1.98% by the run's calculation (of the larger value), within 2%.
    const record = started([4, 3, 2]);
    const a = begin(record, 'G0');
    const falling = run(a.record, 'G0', 0.3, 98.02, -(1.98 / 98.02));
    expect(falling.levels.at(-2)!.metrics['max-von-mises']).toBeCloseTo(100, 9);
    const done = finishDesignAttempt(a.record, base, a.evaluationId, {
      status: 'held',
      reasons: ['mapping'],
      run: falling,
    });
    valid(done);
    const e = done.generations[0]!.evaluations.at(-1)!;
    expect(e.convergence[1]!.change).toBeCloseTo(0.0198, 12);
    // Held for another reason, with the stress converged: the safety factor is kept.
    expect(e.measures['yield-safety-factor'].value).toBeCloseTo(275 / 98.02, 9);
  });

  it('keeps the limit of a result beside it, and holds one whose peak was not refined (#395)', () => {
    const note = 'peak-not-refined: element size at the stress peak 2.12 → 2.12 mm';
    const edge = 'peak-at-sharp-edge: 0.00 mm from a 270° re-entrant edge (element size 1.08 mm)';
    expect([note, 'peak-moved', edge, 'not-converged'].map(isUnrefinedPeakReason)).toEqual([
      true,
      true,
      false,
      false,
    ]);
    // The older judgement: verified, with the note kept as the result's limit.
    const a = begin(started([4, 3, 2]), 'G0');
    const plain = finishDesignAttempt(a.record, base, a.evaluationId, {
      status: 'evaluated',
      reasons: [note, edge],
      run: run(a.record, 'G0', 0.3, 60),
    });
    valid(plain);
    const kept = plain.generations[0]!.evaluations.at(-1)!;
    expect([kept.status, kept.reasons, kept.verdict]).toEqual(['evaluated', [note, edge], 'pass']);
    expect(kept.measures['yield-safety-factor'].value).toBeCloseTo(275 / 60, 9);
    // Judgement 2: the run itself is a reference one for that reason, and no safety factor is
    // read from a stress the levels agree on without having refined the mesh at its peak.
    const b = begin(started([4, 3, 2]), 'G0');
    const unrefined = {
      ...run(b.record, 'G0', 0.3, 60),
      status: 'reference' as const,
      reasons: [note],
    };
    const held = finishDesignAttempt(b.record, base, b.evaluationId, {
      status: 'held',
      run: unrefined,
    });
    valid(held);
    const row = held.generations[0]!.evaluations.at(-1)!;
    expect([row.status, row.verdict, row.reasons]).toEqual(['held', 'hold', [note]]);
    expect(row.measures['yield-safety-factor'].value).toBeNull();
    expect(row.measures['max-von-mises'].value).toBe(60);
    // Nor from a study missing a level it asked for, however well the solved ones agree.
    const c = begin(started([4, 3, 2]), 'G0');
    const short = finishDesignAttempt(c.record, base, c.evaluationId, {
      status: 'held',
      run: {
        ...run(c.record, 'G0', 0.3, 60),
        status: 'reference' as const,
        reasons: ['mesh-too-large: level 3 has 40000 nodes, 20000 elements'],
      },
    });
    valid(short);
    const cut = short.generations[0]!.evaluations.at(-1)!;
    expect([cut.status, cut.verdict]).toEqual(['held', 'hold']);
    expect(cut.measures['yield-safety-factor'].value).toBeNull();
    expect(cut.measures['max-von-mises'].value).toBe(60);
  });
});
