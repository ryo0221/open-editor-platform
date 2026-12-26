import { describe, expect, it } from 'vitest';
import {
  addDesignGeneration,
  beginDesignAttempt,
  bracketDesignFixture,
  confirmDesignRequirement,
  convergenceLevelSettings,
  currentEvaluation,
  designCandidate,
  designStopReason,
  evaluationHistory,
  finishDesignAttempt,
  parseDesignRecord,
  proposedGeneration,
  proposerInput,
  adoptableGeneration,
  recommendDesign,
  recordedDesignProposer,
  recordRejectedProposal,
  rejectedProposalStreak,
  ruleDesignProposer,
  runCheckNames,
  simulationInputHash,
  stopDesignRun,
  updateDesignRequirement,
  validateProposal,
  type DesignProposer,
  type DesignRecord,
  type ResolvedDesignInputs,
  type SimulationRunRecord,
} from './index';

const fixture = bracketDesignFixture();
const { base } = fixture;
const at = '2026-12-24T12:00:00Z';
const builds = { kernelBuild: 'kernel', mesherBuild: 'mesher', solverBuild: 'solver' };
// A made-up bracket: stiffer and stronger with the plate thickness, heavier with every dimension.
const volumeOf = ([t, rib, r]: number[]) => 3000 * t! + 300 * rib! + 100 * r!;
const physics = ([t]: number[]) => ({
  displacement: 0.326 * (4 / t!) ** 3,
  stress: 271.6 * (4 / t!) ** 2,
});
const volumes = new Map<string, number>();
const resolved: ResolvedDesignInputs = {
  base,
  volumeOf: (hash) => volumes.get(hash),
  adopted: [],
};
const valid = (record: DesignRecord) =>
  expect(parseDesignRecord(JSON.parse(JSON.stringify(record))).issues).toEqual([]);
let serial = 0;
/** The record with this generation added (its shape made) and, unless told not to, evaluated. */
const unsupported =
  'judgement-unsupported: judgement 2 cannot check the stress peak of a shell analysis yet; this is not a stress that failed to converge';
function grow(
  record: DesignRecord,
  input: Parameters<typeof addDesignGeneration>[2] extends infer I
    ? Omit<I & object, 'geometry' | 'id'>
    : never,
  outcome:
    | 'solve'
    | 'solve-noted'
    | 'fail'
    | 'none'
    | 'hold'
    | 'hold-mapping'
    | 'hold-unsupported' = 'solve',
): DesignRecord {
  const id = `G${record.generations.length}`;
  const values = (input as { values: number[] }).values;
  let next = addDesignGeneration(record, base, {
    ...(input as object),
    id,
    geometry: {
      status: 'ok',
      reasons: [],
      volumeMm3: volumeOf(values),
      kernelBuild: 'kernel',
      faces: record.protectedRefs.map(({ role }) => ({ role, resolved: true })),
    },
  } as unknown as Parameters<typeof addDesignGeneration>[2]);
  const candidate = designCandidate(next, base, id);
  if (!candidate.ok) throw Error(candidate.reason);
  volumes.set(candidate.request.contentHash, volumeOf(values));
  if (outcome === 'none') return next;
  const evaluationId = `E${++serial}`;
  next = beginDesignAttempt(next, base, id, { requestId: 'R1', evaluationId, at }).record;
  if (outcome === 'fail')
    return finishDesignAttempt(next, base, evaluationId, {
      status: 'solve-failed',
      reasons: ['mesh-quality'],
      environment: builds,
    });
  const { displacement, stress } = physics(values);
  const run: SimulationRunRecord = {
    id: `run-${id}`,
    studyId: next.base.studyId,
    inputs: {
      simulationHash: simulationInputHash(candidate.request.analysis),
      cadContentHash: candidate.request.contentHash,
      ...builds,
    },
    levels: convergenceLevelSettings(candidate.request.analysis.mesh, 2).map(({ size }, i) => ({
      size,
      nodes: 1000 * (i + 1),
      elements: 4000 * (i + 1),
      // The stress peak, refined in place from one level to the next (judgement 2 reads it).
      trace: [1, 2, 3, size / 4, stress, -stress, displacement],
      // Held: the stress of the coarser level is 3% under the finer one's.
      metrics: {
        'max-displacement': displacement,
        'max-von-mises': outcome === 'hold' && i === 0 ? stress * 0.97 : stress,
        'reaction-force': 500,
      },
    })),
    checks: runCheckNames.map((name) => ({ name, pass: true, detail: 'made up' })),
    status: outcome === 'solve' || outcome === 'solve-noted' ? 'verified' : 'reference',
    reasons:
      outcome === 'hold'
        ? ['convergence: max-von-mises changed 3.00% (limit 2%)']
        : outcome === 'hold-mapping'
          ? ['mapping']
          : outcome === 'hold-unsupported'
            ? [unsupported]
            : [],
  };
  return finishDesignAttempt(next, base, evaluationId, {
    status: outcome === 'solve' || outcome === 'solve-noted' ? 'evaluated' : 'held',
    run,
    ...(outcome === 'solve-noted' ? { reasons: [peakNote] } : {}),
  });
}
const peakNote = 'peak-not-refined: element size at the stress peak 2.12 → 2.12 mm';
const start = () =>
  grow(confirmDesignRequirement(structuredClone(fixture.record), 'user', at), {
    parent: null,
    origin: 'initial',
    values: [4, 3, 2],
  });
const reasons = (record: DesignRecord, raw: unknown) => {
  const check = validateProposal(record, resolved, raw);
  return check.ok ? [] : check.reasons;
};
const good = {
  parent: 'G0',
  changes: [{ parameterId: 't', to: 7, reason: '安全率が足りない' }],
  unmet: ['sf'],
  rationale: '板厚を増やす',
  predicted: { 'yield-safety-factor': 3.1 },
};

describe('checking a proposal (#307)', () => {
  const record = start();
  const unmet = currentEvaluation(record, resolved, 'G0')!
    .checks.filter((c) => c.verdict === 'fail')
    .map((c) => c.constraintId);
  const ok = { ...good, unmet };

  it('takes a change of dimensions inside their ranges, with its prediction apart from what is measured', () => {
    const check = validateProposal(record, resolved, ok);
    expect(check).toMatchObject({ ok: true, proposal: { parent: 'G0', values: [7, 3, 2] } });
    if (!check.ok) return;
    const next = grow(
      record,
      proposedGeneration(check.proposal, { origin: 'ai-proposal', name: 'recorded' }),
    );
    valid(next);
    const g1 = next.generations[1]!;
    expect(g1.origin).toBe('ai-proposal');
    expect(g1.changes).toEqual([
      { parameterId: 't', from: 4, to: 7, unit: 'mm', reason: '安全率が足りない' },
    ]);
    // The prediction stays a prediction: the measured value is the evaluation's.
    expect(g1.proposal).toMatchObject({
      predicted: { 'yield-safety-factor': 3.1 },
      proposer: 'recorded',
      unmet,
    });
    expect(currentEvaluation(next, resolved, 'G1')!.measures['yield-safety-factor'].value).not.toBe(
      3.1,
    );
  });

  it('takes a dimension named like an inherited property, with or without a reason (#408)', () => {
    for (const parameterId of ['toString', 'valueOf', '__proto__']) {
      const renamed = structuredClone(record);
      renamed.variables[0]!.parameterId = parameterId;
      const named = confirmDesignRequirement(renamed, 'user', at);
      const change = { parameterId, to: 7 };
      expect(reasons(named, { ...ok, changes: [change] })).not.toContain('malformed');
      // Twice in one proposal is still refused.
      expect(reasons(named, { ...ok, changes: [change, change] })).toContain('malformed');
      // A given reason stays with its dimension.
      const given = addDesignGeneration(named, base, {
        id: 'G1',
        parent: 'G0',
        origin: 'manual',
        values: [7, 3, 2],
        geometry: record.generations[0]!.geometry,
        reasons: { ...Object.fromEntries([[parameterId, '薄い']]) },
      });
      expect(given.generations[1]!.changes).toMatchObject([{ parameterId, reason: '薄い' }]);
      const added = addDesignGeneration(named, base, {
        id: 'G1',
        parent: 'G0',
        origin: 'manual',
        values: [7, 3, 2],
        geometry: record.generations[0]!.geometry,
        reasons: {},
      });
      expect(added.generations[1]!.changes).toMatchObject([{ parameterId, reason: '' }]);
    }
  });

  it('refuses what is no proposal of dimensions', () => {
    expect(reasons(record, null)).toEqual(['malformed']);
    expect(reasons(record, '{"parent":"G0"}')).toEqual(['malformed']);
    expect(reasons(record, { ...ok, changes: [] })).toEqual(['malformed']);
    // Nothing that would rewrite the requirement, a strength, a load, a range or a verdict.
    for (const key of ['requirement', 'material', 'yieldMPa', 'loads', 'variables', 'verdict'])
      expect(reasons(record, { ...ok, [key]: {} }), key).toEqual(['forbidden-key']);
    expect(reasons(record, { ...ok, changes: [{ parameterId: 't', to: 7, max: 50 }] })).toEqual([
      'forbidden-key',
    ]);
    expect(reasons(record, { ...ok, predicted: { verdict: 1 } })).toEqual(['forbidden-key']);
    expect(reasons(record, { ...ok, changes: [{ parameterId: 'holeX', to: 30 }] })).toEqual([
      'unknown-variable',
    ]);
    expect(reasons(record, { ...ok, changes: [{ parameterId: 't', to: 11 }] })).toEqual([
      'out-of-range',
    ]);
    expect(reasons(record, { ...ok, changes: [{ parameterId: 't', to: Infinity }] })).toEqual([
      'out-of-range',
    ]);
    expect(reasons(record, { ...ok, changes: [{ parameterId: 't', to: '7' }] })).toEqual([
      'malformed',
    ]);
    // The parent's own dimensions, or another generation's, are no new design.
    expect(reasons(record, { ...ok, changes: [{ parameterId: 't', to: 4 + 1e-7 }] })).toEqual([
      'duplicate',
    ]);
    expect(reasons(record, { ...ok, parent: 'G9' })).toEqual(['no-parent']);
    // A proposer cannot declare a constraint unmet that the parent meets as measured.
    expect(reasons(record, { ...ok, unmet: ['made-up'] })).toEqual(['malformed']);
  });

  it('takes no parent without a current evaluation, or outside today’s ranges', () => {
    const pending = grow(record, { parent: 'G0', origin: 'manual', values: [6, 3, 2] }, 'none');
    expect(reasons(pending, { ...ok, parent: 'G1', unmet: [] })).toEqual(['no-parent']);
    // The range of t narrowed to 5–10: G0 (t = 4) is outside it now.
    const narrowed = confirmDesignRequirement(
      updateDesignRequirement(record, {
        variables: record.variables.map((v) =>
          v.parameterId === 't' ? { ...v, min: 5, initial: 5 } : v,
        ),
      }),
      'user',
      at,
    );
    expect(reasons(narrowed, ok)).toContain('no-parent');
    expect(proposerInput(narrowed, resolved).generations[0]!.state).toBe('out-of-range');
  });

  it('tells a proposer verified values only', () => {
    const failed = grow(record, { parent: 'G0', origin: 'manual', values: [6, 3, 2] }, 'fail');
    const input = proposerInput(failed, resolved);
    expect(input.generations[0]).toMatchObject({ state: 'evaluated', verdict: 'fail', unmet });
    expect(input.generations[0]!.measures!['yield-safety-factor']).toBeCloseTo(275 / 271.6, 9);
    // A generation with no result says how it ended, and gives no numbers.
    expect(input.generations[1]).toEqual({
      id: 'G1',
      parent: 'G0',
      values: [6, 3, 2],
      state: 'failed',
      failure: {
        status: currentEvaluation(failed, resolved, 'G1')!.status,
        reasons: currentEvaluation(failed, resolved, 'G1')!.reasons,
      },
    });
    expect(input.generations[1]!.failure!.status).not.toBe('evaluated');
    // A held one says why: which measure did not settle between the mesh levels, by how much
    // and against what tolerance. The finest level's numbers are a reference, with no verdict
    // and no safety factor read from a stress that did not settle.
    const held = proposerInput(
      grow(record, { parent: 'G0', origin: 'manual', values: [6, 3, 2] }, 'hold'),
      resolved,
    ).generations[1]!;
    expect(held).toMatchObject({
      state: 'held',
      hold: { reasons: ['convergence: max-von-mises changed 3.00% (limit 2%)'] },
    });
    expect(held).not.toHaveProperty('verdict');
    expect(held).not.toHaveProperty('measures');
    const [displacement, stress] = held.hold!.convergence;
    expect(displacement).toEqual({ metric: 'max-displacement', change: 0, tolerance: 0.02 });
    expect(stress).toMatchObject({ metric: 'max-von-mises', tolerance: 0.02 });
    expect(stress!.change).toBeGreaterThan(0.02);
    const measured = ['mass', 'max-displacement', 'max-von-mises'];
    expect(Object.keys(held.hold!.reference).sort()).toEqual(measured);
    // Held for another reason, with a stress that did settle: the record keeps a safety factor
    // for it, and the proposer is still not given one.
    const mapped = grow(
      record,
      { parent: 'G0', origin: 'manual', values: [6, 3, 2] },
      'hold-mapping',
    );
    expect(
      currentEvaluation(mapped, resolved, 'G1')!.measures['yield-safety-factor'].value,
    ).not.toBeNull();
    const other = proposerInput(mapped, resolved).generations[1]!;
    expect(other).toMatchObject({ state: 'held', hold: { reasons: ['mapping'] } });
    expect(Object.keys(other.hold!.reference).sort()).toEqual(measured);
    expect(JSON.stringify(input)).not.toContain('sourceText');
    // #395: a verified result keeps the limit of its judgement beside its numbers.
    const noted = grow(
      record,
      { parent: 'G0', origin: 'manual', values: [6, 3, 2] },
      'solve-noted',
    );
    const told = proposerInput(noted, resolved).generations[1]!;
    expect([told.state, told.notes, typeof told.measures!['yield-safety-factor']]).toEqual([
      'evaluated',
      [peakNote],
      'number',
    ]);
    expect(proposerInput(noted, resolved).generations[0]).not.toHaveProperty('notes');
  });

  it('gives no numbers of a result the Host’s kernel has not measured the volume of', () => {
    // After a reload the Host holds no volume yet: the saved result is current, but not verified.
    const blind: ResolvedDesignInputs = { base, volumeOf: () => undefined, adopted: [] };
    expect(proposerInput(record, blind).generations[0]).toEqual({
      id: 'G0',
      parent: null,
      values: [4, 3, 2],
      state: 'unverified',
    });
    // It does not count as an improvement either, and the rule proposer has nothing to go by.
    const more = [5, 6].reduce(
      (r, t) => grow(r, { parent: 'G0', origin: 'manual', values: [t, 3, 2] }),
      record,
    );
    expect(designStopReason(more, resolved)).toBeUndefined();
    // Three generations with nothing verified: the loop stops for that, not for no improvement.
    expect(designStopReason(more, blind)).toBe('not-verified');
  });
});

/** The loop of §6.3 on the made-up bracket: propose, check, add, evaluate, until it stops. */
async function loop(record: DesignRecord, proposer: DesignProposer, name: string) {
  for (let guard = 0; guard < 40; guard++) {
    const stop = designStopReason(record, resolved);
    if (stop) return stopDesignRun(record, stop, at);
    const raw = await proposer(proposerInput(record, resolved));
    if (raw === null) return stopDesignRun(record, 'proposer-unavailable', at);
    const check = validateProposal(record, resolved, raw);
    record = check.ok
      ? grow(record, proposedGeneration(check.proposal, { origin: 'rule-proposal', name }))
      : recordRejectedProposal(record, {
          at,
          parent: check.parent,
          proposer: name,
          reasons: check.reasons,
        });
  }
  throw Error('the loop did not stop');
}

describe('the design loop (#307)', () => {
  it('goes from a bracket that fails to one that passes by the rule proposer, and recommends the lightest', async () => {
    const first = await ruleDesignProposer()(proposerInput(start(), resolved));
    // The first step: every dimension up by a quarter of its range.
    expect(first).toMatchObject({
      parent: 'G0',
      changes: [
        { parameterId: 't', to: 5.75 },
        { parameterId: 'rib', to: 5 },
        { parameterId: 'r', to: 3.75 },
      ],
    });
    const end = await loop(start(), ruleDesignProposer(), 'rule');
    valid(end);
    const verdicts = end.generations.map((g) => currentEvaluation(end, resolved, g.id)!.verdict);
    expect(verdicts[0]).toBe('fail');
    expect(verdicts).toContain('pass');
    expect(end.generations.slice(1).every((g) => g.origin === 'rule-proposal')).toBe(true);
    const best = recommendDesign(end, resolved);
    expect(best.generationId).not.toBeNull();
    const passing = end.generations.filter(
      (g) => currentEvaluation(end, resolved, g.id)!.verdict === 'pass',
    );
    const mass = (id: string) => currentEvaluation(end, resolved, id)!.measures.mass.value!;
    expect(mass(best.generationId!)).toBe(Math.min(...passing.map((g) => mass(g.id))));
    expect(['no-improvement', 'generation-limit', 'evaluation-limit', 'duplicate']).toContain(
      end.stop!.reason,
    );
    // The same record gives the same proposals.
    const again = await loop(start(), ruleDesignProposer(), 'rule');
    expect(again.generations.map((g) => g.values)).toEqual(end.generations.map((g) => g.values));
  });

  it('shortens the step of the rule proposer when it would repeat a generation that failed', async () => {
    const input = proposerInput(start(), resolved);
    const failed = (values: number[], n: number) => ({
      id: `G${n}`,
      parent: 'G0',
      values,
      state: 'failed' as const,
    });
    input.generations.push(failed([5.75, 5, 3.75], 1));
    expect(await ruleDesignProposer()(input)).toMatchObject({
      parent: 'G0',
      changes: [
        { parameterId: 't', to: 4.875 },
        { parameterId: 'rib', to: 4 },
        { parameterId: 'r', to: 2.875 },
      ],
    });
    // A second step from the same parent that gave no result: going on the same way has not
    // helped, so one dimension alone is moved, by the first step's amount (t: 4 + 25% of 3–10).
    input.generations.push(failed([4.875, 4, 2.875], 2));
    const aside = (await ruleDesignProposer()(input)) as {
      changes: { parameterId: string; to: number; reason: string }[];
      rationale: string;
    };
    expect(aside.changes).toHaveLength(1);
    expect(aside).toMatchObject({ parent: 'G0', rationale: expect.stringContaining('1つだけ') });
    // Each dimension alone, by the whole step and by half of it, and then the shorter steps of
    // every dimension together: when all of them are there, it has nothing left to propose.
    const only = (i: number, to: number) => [4, 3, 2].map((v, j) => (j === i ? to : v));
    const [t, rib, r] = input.variables.map(
      (v) => (share: number) =>
        Number(
          ([4, 3, 2][input.variables.indexOf(v)]! + share * 0.25 * (v.max - v.min)).toFixed(3),
        ),
    );
    let n = 3;
    for (const share of [1, 0.5])
      input.generations.push(
        failed(only(0, t!(share)), n++),
        failed(only(1, rib!(share)), n++),
        failed(only(2, r!(share)), n++),
      );
    input.generations.push(failed([4.438, 3.5, 2.438], n++), failed([4.219, 3.25, 2.219], n++));
    expect(await ruleDesignProposer()(input)).toBeNull();
  });

  it('keeps a rounded step of the rule proposer inside the range', async () => {
    const input = proposerInput(start(), resolved);
    // An end of the range with more decimals than a proposal is rounded to.
    input.variables[0]!.max = 4.0004;
    const proposal = (await ruleDesignProposer()(input)) as {
      changes: { parameterId: string; to: number }[];
    };
    expect(proposal.changes[0]).toMatchObject({ parameterId: 't', to: 4.0004 });
  });

  it('does not count history outside today’s ranges as generations without improvement', () => {
    // G1 and G2 pass; then t is limited to 3–4.5, which leaves only G0 inside.
    const three = [8, 9].reduce(
      (r, t) => grow(r, { parent: 'G0', origin: 'manual', values: [t, 3, 2] }),
      start(),
    );
    const narrowed = confirmDesignRequirement(
      updateDesignRequirement(three, {
        variables: three.variables.map((v) => (v.parameterId === 't' ? { ...v, max: 4.5 } : v)),
      }),
      'user',
      at,
    );
    const again = beginDesignAttempt(narrowed, base, 'G0', {
      requestId: 'R2',
      evaluationId: 'E-again',
      at,
    }).record;
    expect(proposerInput(again, resolved).generations.map((g) => g.state)).toEqual([
      'stale',
      'out-of-range',
      'out-of-range',
    ]);
    expect(designStopReason(again, resolved)).toBeUndefined();
  });

  it('stops after three refused proposals in a row, the same after a reload', async () => {
    const same = { parent: 'G0', changes: [{ parameterId: 't', to: 4 }], unmet: [] };
    const out = { parent: 'G0', changes: [{ parameterId: 't', to: 40 }], unmet: [] };
    const end = await loop(start(), recordedDesignProposer([same, out, same, good]), 'recorded');
    expect(end.stop).toEqual({ reason: 'duplicate', at });
    expect(end.generations).toHaveLength(1);
    expect(end.rejectedProposals.map((p) => [p.after, p.parent, p.reasons])).toEqual([
      ['G0', 'G0', ['duplicate']],
      ['G0', 'G0', ['out-of-range']],
      ['G0', 'G0', ['duplicate']],
    ]);
    // The text of a refused proposal is not kept.
    expect(JSON.stringify(end.rejectedProposals)).not.toContain('to');
    const reloaded = parseDesignRecord(JSON.parse(JSON.stringify(end))).record!;
    expect(rejectedProposalStreak(reloaded)).toBe(3);
    expect(designStopReason(reloaded, resolved)).toBe('duplicate');
    // A generation in between starts the count again.
    const two = await loop(start(), recordedDesignProposer([same, out]), 'recorded');
    expect(two.stop!.reason).toBe('proposer-unavailable');
    expect(
      rejectedProposalStreak(grow(two, { parent: 'G0', origin: 'manual', values: [5, 3, 2] })),
    ).toBe(0);
  });

  it('stops when two generations in a row bring nothing, and recommends nothing that does not pass', () => {
    let record = start();
    record = grow(record, { parent: 'G0', origin: 'manual', values: [4.5, 3, 2] });
    expect(designStopReason(record, resolved)).toBeUndefined();
    // Thinner again, then one that could not be solved: neither comes closer.
    record = grow(record, { parent: 'G1', origin: 'manual', values: [4.2, 3, 2] });
    expect(designStopReason(record, resolved)).toBeUndefined();
    // One with no result is not a verified step without improvement: the loop goes on.
    record = grow(record, { parent: 'G1', origin: 'manual', values: [4.4, 3, 2] }, 'fail');
    expect(designStopReason(record, resolved)).toBeUndefined();
    // A second verified one that comes no closer ends it.
    record = grow(record, { parent: 'G1', origin: 'manual', values: [4.3, 3, 2] });
    expect(designStopReason(record, resolved)).toBe('no-improvement');
    expect(recommendDesign(record, resolved)).toEqual({ generationId: null, reason: 'no-passing' });
    // Three in a row with no verified result end it under their own name; a verified one
    // between them starts the count again.
    let blind = grow(start(), { parent: 'G0', origin: 'manual', values: [4.5, 3, 2] });
    for (const t of [4.6, 4.7])
      blind = grow(blind, { parent: 'G1', origin: 'manual', values: [t, 3, 2] }, 'fail');
    expect(designStopReason(blind, resolved)).toBeUndefined();
    const again = grow(blind, { parent: 'G1', origin: 'manual', values: [4.8, 3, 2] });
    expect(designStopReason(again, resolved)).toBeUndefined();
    blind = grow(blind, { parent: 'G1', origin: 'manual', values: [4.9, 3, 2] }, 'fail');
    expect(designStopReason(blind, resolved)).toBe('not-verified');
    // Once one passes, only a lighter one that passes is an improvement.
    let passing = grow(start(), { parent: 'G0', origin: 'manual', values: [8, 3, 2] });
    passing = grow(passing, { parent: 'G1', origin: 'manual', values: [7.99, 3, 2] });
    passing = grow(passing, { parent: 'G1', origin: 'manual', values: [9, 3, 2] });
    expect(designStopReason(passing, resolved)).toBe('no-improvement');
    expect(recommendDesign(passing, resolved).generationId).toBe('G2');
  });

  it('stops at the limits of generations and of evaluations', () => {
    const limited = (limits: Partial<DesignRecord['requirement']['limits']>) => {
      const record = structuredClone(fixture.record);
      Object.assign(record.requirement.limits, limits);
      return grow(confirmDesignRequirement(record, 'user', at), {
        parent: null,
        origin: 'initial',
        values: [4, 3, 2],
      });
    };
    expect(designStopReason(limited({ generations: 1 }), resolved)).toBe('generation-limit');
    expect(designStopReason(limited({ evaluations: 1 }), resolved)).toBe('evaluation-limit');
    expect(designStopReason(limited({}), resolved)).toBeUndefined();
    expect(evaluationHistory(limited({}), resolved, 'G0').current).toBeDefined();
  });
});

// #395 (#419): the versions of the judgement in the design loop.
describe('the design loop under the versions of the judgement (#395)', () => {
  const initial = (outcome: 'solve' | 'hold') =>
    grow(
      confirmDesignRequirement(structuredClone(fixture.record), 'user', at),
      { parent: null, origin: 'initial', values: [4, 3, 2] },
      outcome,
    );

  it('keeps a result of one version out of the recommendation and the adoption of the other', () => {
    // The fixture is of the current version; the same bracket under version 1 is another
    // analysis, by its input hash.
    const old = bracketDesignFixture('strict', 1).base;
    expect(simulationInputHash(old.analysis)).not.toBe(simulationInputHash(base.analysis));
    let record = initial('solve');
    record = grow(record, { parent: 'G0', origin: 'manual', values: [8, 3, 2] });
    expect(recommendDesign(record, resolved)).toMatchObject({ generationId: 'G1' });
    expect(adoptableGeneration(record, resolved, 'G1')).toMatchObject({ ok: true });
    // Read with the other version's analysis, the kept results are not current: nothing of them
    // is recommended, adopted or told to a proposer as verified.
    const other: ResolvedDesignInputs = { ...resolved, base: old };
    expect(evaluationHistory(record, other, 'G1').current).toBeUndefined();
    expect(recommendDesign(record, other)).toEqual({ generationId: null, reason: 'no-passing' });
    expect(adoptableGeneration(record, other, 'G1')).toMatchObject({ ok: false });
    expect(proposerInput(record, other).generations.map((g) => g.state)).not.toContain('evaluated');
  });

  it('explores from a held initial design without deciding whether it is safe', async () => {
    const record = initial('hold');
    const input = proposerInput(record, resolved);
    expect(input.generations[0]).toMatchObject({ state: 'held' });
    expect(input.generations[0]).not.toHaveProperty('verdict');
    const raw = (await ruleDesignProposer()(input)) as {
      parent: string;
      changes: { parameterId: string; to: number }[];
      unmet: string[];
      predicted: object;
    };
    // One dimension alone, towards the stiffer end; no constraint is called unmet and nothing
    // is predicted, because nothing of the parent is verified.
    expect(raw.parent).toBe('G0');
    expect(raw.changes).toHaveLength(1);
    expect(raw.changes[0]!.to).toBeGreaterThan(4);
    expect([raw.unmet, raw.predicted]).toEqual([[], {}]);
    expect(validateProposal(record, resolved, raw)).toMatchObject({ ok: true });
    // Held again and again, the loop stops for that, by its own limit; nothing is recommended.
    let next = record;
    for (let guard = 0; guard < 6 && !designStopReason(next, resolved); guard++) {
      const step = await ruleDesignProposer()(proposerInput(next, resolved));
      const check = validateProposal(next, resolved, step);
      if (!check.ok) throw Error(check.reasons.join());
      next = grow(
        next,
        proposedGeneration(check.proposal, { origin: 'rule-proposal', name: 'rule' }),
        'hold',
      );
    }
    expect(designStopReason(next, resolved)).toBe('not-verified');
    expect(next.generations.length).toBe(3);
    expect(recommendDesign(next, resolved)).toEqual({ generationId: null, reason: 'no-passing' });
    // One that can be verified is gone on from as before.
    const found = grow(record, { parent: 'G0', origin: 'manual', values: [8, 3, 2] });
    const after = (await ruleDesignProposer()(proposerInput(found, resolved))) as {
      parent: string;
    };
    expect(after.parent).toBe('G1');
  });

  it('stops at once when the analysis method cannot be verified, and says so (#447)', () => {
    // Held for the way it is solved: every other dimension would be held for the same reason,
    // so no proposer is asked again. The reason reaches the proposer's input as it is.
    const record = grow(
      confirmDesignRequirement(structuredClone(fixture.record), 'user', at),
      { parent: null, origin: 'initial', values: [4, 3, 2] },
      'hold-unsupported',
    );
    expect(designStopReason(record, resolved)).toBe('analysis-unsupported');
    const told = proposerInput(record, resolved).generations[0] as {
      state: string;
      hold?: { reasons: string[]; reference?: object };
    };
    expect(told.state).toBe('held');
    expect(told.hold?.reasons).toEqual([unsupported]);
    expect(told.hold?.reference ?? {}).not.toHaveProperty('yield-safety-factor');
    expect(told).not.toHaveProperty('verdict');
    expect(recommendDesign(record, resolved)).toEqual({ generationId: null, reason: 'no-passing' });
    // A stress that did not settle is another reason: that search goes on.
    expect(designStopReason(initial('hold'), resolved)).toBeUndefined();
  });
});
