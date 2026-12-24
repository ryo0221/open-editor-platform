import { describe, expect, it } from 'vitest';
import { EditorSession } from '@editor-platform/editor-core';
import {
  CadCoordinator,
  cadContentHash,
  fixtureKernel,
  type CadEvaluation,
} from '@editor-platform/cad-core';
import {
  adoptableGeneration,
  adoptionBasis,
  confirmDesignRequirement,
  createDesignRecordArtifact,
  createOptimizationArtifact,
  designCandidate,
  designConditionsIssue,
  designEvaluation,
  designInputHash,
  designRecordFixtures,
  evaluationHistory,
  evaluationsUsed,
  isDesignRequirementConfirmed,
  judgingHash,
  parseDesignRecord,
  prepareDesignAdoption,
  prepareOptimization,
  recommendDesign,
  simulationContentHash,
  simulationInputHash,
  studyPointIndex,
  toOptimizationStudy,
  updateDesignRequirement,
  type DesignDecision,
  type DesignEvaluationStatus,
  type DesignRecord,
  type ResolvedDesignInputs,
} from './index';

// A copy of the example to break on purpose: the changes are outside the types by intent.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Draft = any;
const at = '2026-12-24T01:00:00.000Z';
let serial = 0;
const codes = (record: unknown) => parseDesignRecord(record).issues.map((i) => i.code);
/** The codes a changed copy of the example is refused with. */
function refused(change: (record: Draft) => void, solved = false) {
  const record = structuredClone(designRecordFixtures({ solved }).record);
  change(record);
  return codes(record);
}
function candidateOf(record: DesignRecord, base: ResolvedDesignInputs['base'], id: string) {
  const made = designCandidate(record, base, id);
  if (!made.ok) throw Error(made.reason);
  return made.request;
}
const generation = (record: DesignRecord, id: string) =>
  record.generations.find((g) => g.id === id)!;
/** Changes the requirement through the one entry and confirms it again. */
function changed(record: DesignRecord, edit: (r: DesignRecord['requirement']) => void) {
  const requirement = structuredClone(record.requirement);
  edit(requirement);
  return confirmDesignRequirement(updateDesignRequirement(record, { requirement }), null, at);
}
/** Evaluates a generation again with its earlier run and values, as an explicit re-evaluation. */
function again(
  record: DesignRecord,
  resolved: ResolvedDesignInputs,
  id: string,
  status?: DesignEvaluationStatus,
  reasons: string[] = [],
) {
  const g = generation(record, id);
  const first = g.evaluations[0];
  g.evaluations.push(
    designEvaluation(record, g, {
      id: `E-${id}-${g.evaluations.length + 1}${status ? `-${serial++}` : ''}`,
      requestId: 'again',
      at,
      provenance: first.provenance,
      inputHash: designInputHash(record, resolved.base, id) ?? 'out-of-range',
      status: status ?? first.status,
      reasons: status ? reasons : first.reasons,
      ...(status
        ? {}
        : {
            run: first.run,
            environment: first.environment,
            convergence: first.convergence,
            displacement: first.measures['max-displacement'].value,
            vonMises: first.measures['max-von-mises'].value,
            stressConverged: first.measures['yield-safety-factor'].value !== null,
          }),
    }),
  );
  return g.evaluations.at(-1)!;
}
function coordinatorOf(resolved: ResolvedDesignInputs) {
  const session = new EditorSession(resolved.base.cad);
  const coordinator = new CadCoordinator({
    session,
    canEdit: () => true,
    permissionGeneration: () => 1,
    kernel: {
      cancel: () => {},
      evaluate: async (r) =>
        ({
          status: 'ok',
          contentHash: r.candidateHash,
          buildHash: fixtureKernel.buildHash,
          geometryDigest: 'digest',
          bodies: {},
        }) as CadEvaluation,
    },
  });
  return { session, coordinator };
}

describe('reading a design record', () => {
  it('round-trips the examples through JSON and stores them as an immutable version', async () => {
    for (const solved of [false, true]) {
      const { record } = designRecordFixtures({ solved });
      const parsed = parseDesignRecord(JSON.parse(JSON.stringify(record)));
      expect(parsed.issues).toEqual([]);
      expect(parsed.record).toEqual(record);
      const artifact = await createDesignRecordArtifact('Plate', null, record);
      expect(artifact.kind).toBe('cad-design-record');
      expect(artifact.versions[0].content).toEqual(record);
    }
    const verdicts = designRecordFixtures().record.generations.map((g) => g.evaluations[0].verdict);
    expect(verdicts).toEqual(['fail', 'pass', 'pass', 'hold', 'error']);
  });

  it('refuses unknown formats, versions, keys and units', () => {
    expect(refused((r) => (r.schemaVersion = 2))).toEqual(['value']);
    expect(refused((r) => (r.format = 'cad-study'))).toEqual(['value']);
    expect(refused((r) => (r.units = 'm-N-Pa-kg-s'))).toEqual(['value']);
    expect(refused((r) => (r.jobId = 'private'))).toEqual(['unknown-key']);
    expect(refused((r) => (r.generations[1].evaluations[0].note = 'x'))).toEqual(['unknown-key']);
    expect(refused((r) => delete r.rejectedProposals)).toEqual(['missing']);
    expect(refused((r) => (r.requirement.constraints[0].unit = 'cm'))).toEqual(['value']);
    expect(refused((r) => (r.requirement.constraints[0].unit = '1'))).toContain('unit');
    expect(
      refused((r) => (r.generations[0].evaluations[0].measures['max-displacement'].unit = 'MPa')),
    ).toEqual(['value']);
    expect(refused((r) => (r.variables[0].unit = 'cm'))).toEqual(['value']);
    expect(() => createDesignRecordArtifact('x', null, { format: 'cad-design-record' })).toThrow(
      'design-record',
    );
  });

  it('refuses ranges, parents and changes that do not hold together', () => {
    expect(refused((r) => (r.variables[0].min = 120))).toContain('range');
    expect(refused((r) => (r.variables[0].initial = 60))).toContain('range');
    expect(refused((r) => (r.requirement.material.poissonsRatio = 0.5))).toContain('range');
    expect(refused((r) => (r.requirement.material.strengthSource = ''))).toEqual(['empty']);
    expect(refused((r) => (r.generations[2].parent = 'G9'))).toContain('unknown-parent');
    expect(refused((r) => (r.generations[1].parent = 'G2'))).toContain('parent-cycle');
    expect(refused((r) => (r.generations[1].parent = 'G1'))).toContain('parent-cycle');
    expect(refused((r) => (r.generations[1].changes[0].from = 6))).toEqual(['changes']);
    expect(refused((r) => (r.generations[1].id = 'G0'))).toContain('duplicate-id');
    expect(refused((r) => (r.requirement.loadCase.loads[0].role = 'other'))).toContain(
      'unknown-role',
    );
    expect(refused((r) => (r.requirement.constraints[0].span = [3, 999]))).toEqual(['span']);
  });

  it('refuses a protected reference that is not a whole face reference', () => {
    const ref = (change: (ref: Draft) => void) => refused((r) => change(r.protectedRefs[0].ref));
    expect(ref((x) => (x.name = null))).toEqual(['list']);
    expect(ref((x) => (x.name = [x.name[0], x.name[0]]))).toEqual(['list']);
    expect(ref((x) => (x.name[0][0] = 7))).toEqual(['empty']);
    expect(ref((x) => (x.hint = null))).toEqual(['object']);
    expect(ref((x) => (x.hint.area = 1))).toEqual(['unknown-key']);
    expect(ref((x) => (x.hint.centroid = [0, 0]))).toEqual(['list']);
    expect(ref((x) => (x.kind = 'edge'))).toEqual(['value']);
    expect(ref((x) => (x.select = { adjacent: [], other: 1 }))).toEqual(['unknown-key']);
    expect(ref((x) => (x.select = { adjacent: [x.name] }))).toContain('judging-hash');
  });

  it('refuses a missing value written as 0 and a verdict that is not its own values', () => {
    // G3 has no safety factor (stress not converged); G4 has no values at all.
    expect(
      refused((r) => (r.generations[3].evaluations[0].measures['yield-safety-factor'].value = 0)),
    ).toContain('safety-factor');
    expect(
      refused((r) => (r.generations[4].evaluations[0].measures['max-displacement'].value = 0)),
    ).toContain('measures');
    expect(refused((r) => (r.generations[3].evaluations[0].checks[1].measured = 0))).toEqual([
      'verdict',
    ]);
    expect(refused((r) => (r.generations[0].evaluations[0].verdict = 'pass'))).toEqual(['verdict']);
    expect(refused((r) => (r.generations[0].evaluations[0].checks[0].verdict = 'pass'))).toEqual([
      'verdict',
    ]);
    expect(refused((r) => (r.generations[3].evaluations[0].verdict = 'pass'))).toEqual(['verdict']);
    expect(refused((r) => (r.generations[1].evaluations[0].measures.mass.value = 0.01))).toEqual([
      'mass',
    ]);
  });

  it('refuses a solved result without its own verified run', () => {
    const one = (change: (e: Draft, r: Draft) => void) =>
      refused((r) => change(r.generations[1].evaluations[0], r), true);
    expect(one((e) => delete e.run)).toEqual(['run']);
    expect(one((e, r) => (e.run = r.generations[2].evaluations[0].run))).toEqual(['run']);
    expect(one((e) => (e.run.levels[2].metrics['max-displacement'] = 0.2))).toEqual(['run']);
    expect(one((e) => (e.run.status = 'reference'))).toEqual(['run']);
    expect(one((e) => (e.provenance = 'synthetic'))).toEqual(['provenance']);
    // A run that says verified beside a failed, missing or explained check.
    expect(one((e) => (e.run.checks[0].pass = false))).toEqual(['run']);
    expect(one((e) => e.run.checks.pop())).toEqual(['run']);
    expect(one((e) => e.run.reasons.push('not-converged'))).toEqual(['run']);
    // A run of other inputs reads (the base is not at hand) but is never recommended or adopted.
    const { record, resolved } = designRecordFixtures({ solved: true });
    generation(record, 'G2').evaluations[0].run!.inputs.simulationHash = 'other';
    expect(codes(record)).toEqual([]);
    expect(adoptableGeneration(record, resolved, 'G2')).toEqual({
      ok: false,
      reason: 'run-unverified',
    });
    expect(recommendDesign(record, resolved)).toMatchObject({ generationId: 'G1' });
  });
});

describe('the requirement and stale evaluations', () => {
  it('keeps evaluations current through edits that do not change what is judged', () => {
    const { record, resolved } = designRecordFixtures({ solved: true });
    const used = evaluationsUsed(record);
    expect(used).toBe(5);
    const requirement = structuredClone(record.requirement);
    requirement.sourceText = requirement.sourceText.replace('かける', '掛ける');
    requirement.material.strengthSource = '合成試験値（出典の文を直した）';
    requirement.limits = { generations: 12, evaluations: 20, secondsPerEvaluation: 60 };
    for (const c of requirement.constraints) delete c.span;
    delete requirement.loadCase.loads[0].span;
    const edited = updateDesignRequirement(record, { requirement });
    expect(edited.requirement.revision).toBe(1);
    expect(judgingHash(edited)).toBe(judgingHash(record));
    expect(evaluationsUsed(edited)).toBe(used);
    expect(evaluationHistory(edited, resolved, 'G2').current?.id).toBe('E-G2-1');
    // The confirmation is gone until the user confirms again: nothing is recommended or adopted.
    expect(isDesignRequirementConfirmed(edited)).toBe(false);
    expect(recommendDesign(edited, resolved)).toEqual({ generationId: null, reason: 'no-passing' });
    expect(adoptableGeneration(edited, resolved, 'G2')).toEqual({
      ok: false,
      reason: 'unconfirmed',
    });
    expect(codes(edited)).toEqual([]);
    const confirmed = confirmDesignRequirement(edited, 'user', at);
    expect(recommendDesign(confirmed, resolved)).toMatchObject({ generationId: 'G2' });
  });

  it.each([
    ['a constraint value', (r: DesignRecord['requirement']) => (r.constraints[0].value = 0.6)],
    ['the yield strength', (r: DesignRecord['requirement']) => (r.material.yieldMPa = 240)],
    ['the load', (r: DesignRecord['requirement']) => (r.loadCase.loads[0].forceN = [0, 0, -600])],
  ])('makes every evaluation stale when %s changes', (_, edit) => {
    const { record, resolved } = designRecordFixtures({ solved: true });
    const next = changed(record, edit);
    expect(next.requirement.revision).toBe(2);
    expect(codes(next)).toEqual([]);
    for (const g of next.generations) {
      const history = evaluationHistory(next, resolved, g.id);
      expect(history.current).toBeUndefined();
      expect(history.completed).toEqual(g.evaluations);
    }
    expect(evaluationsUsed(next)).toBe(0);
    expect(recommendDesign(next, resolved)).toEqual({ generationId: null, reason: 'no-passing' });
    expect(toOptimizationStudy(next, resolved).points).toEqual([]);
  });

  it('gives no candidate and no result while the base analysis solves other conditions', () => {
    // The candidate's analysis is the base's: a requirement that says 5000 N is not what it solves.
    const { record, resolved } = designRecordFixtures({ solved: true });
    expect(designConditionsIssue(record, resolved.base)).toBeUndefined();
    const edits: [string, (r: DesignRecord['requirement']) => void][] = [
      ['loads', (r) => (r.loadCase.loads[0].forceN = [0, 0, -5000])],
      ['loads', (r) => (r.loadCase.loads[0].role = 'fixed-face')],
      ['loads', (r) => r.loadCase.loads.push({ role: 'load-face', forceN: [0, 0, -500] })],
      ['fixtures', (r) => (r.loadCase.fixtures[0].role = 'load-face')],
      ['material', (r) => (r.material.youngsModulusMPa = 70_000)],
      ['material', (r) => (r.material.densityKgM3 = 2800)],
    ];
    for (const [issue, edit] of edits) {
      const next = changed(record, edit);
      expect(designConditionsIssue(next, resolved.base)).toBe(issue);
      expect(designCandidate(next, resolved.base, 'G2')).toEqual({
        ok: false,
        reason: 'conditions',
      });
      expect(designInputHash(next, resolved.base, 'G2')).toBeUndefined();
      // A row written anyway, with the old run, is never current.
      for (const id of ['G1', 'G2']) again(next, resolved, id);
      expect(codes(next)).toEqual([]);
      expect(evaluationHistory(next, resolved, 'G2')).toMatchObject({
        current: undefined,
        conditionsIssue: issue,
        outOfRange: false,
      });
      expect(adoptableGeneration(next, resolved, 'G2')).toEqual({
        ok: false,
        reason: 'conditions',
      });
      expect(recommendDesign(next, resolved)).toEqual({ generationId: null, reason: 'no-passing' });
      expect(toOptimizationStudy(next, resolved).points).toEqual([]);
    }
    // A study that does not compare the stress between levels gives no safety factor to trust,
    // even when only the displacement is constrained.
    const loose = structuredClone(resolved.base);
    loose.analysis.studies[0].convergence.metrics = ['max-displacement'];
    const only = changed(record, (r) => r.constraints.pop());
    only.base.analysis.contentHash = simulationContentHash(loose.analysis);
    expect(designConditionsIssue(only, loose)).toBe('study');
    expect(designCandidate(only, loose, 'G2')).toEqual({ ok: false, reason: 'conditions' });
    expect(recommendDesign(only, { ...resolved, base: loose })).toEqual({
      generationId: null,
      reason: 'no-passing',
    });
    // The yield strength is not in the analysis: it changes the judgement, not what was solved.
    const weaker = changed(record, (r) => (r.material.yieldMPa = 250));
    expect(designConditionsIssue(weaker, resolved.base)).toBeUndefined();
  });

  it('judges again only after the analysis is brought to the new load and solved', async () => {
    const fixture = designRecordFixtures({ solved: true });
    // 500 N → 600 N, confirmed again. The analysis still says 500 N.
    const record = changed(fixture.record, (r) => (r.loadCase.loads[0].forceN = [0, 0, -600]));
    expect(recommendDesign(record, fixture.resolved)).toEqual({
      generationId: null,
      reason: 'no-passing',
    });
    await expect(
      prepareDesignAdoption(
        record,
        fixture.resolved,
        'G2',
        coordinatorOf(fixture.resolved).coordinator,
      ),
    ).rejects.toThrow('design-adoption-conditions');
    // A new analysis version with 600 N on the same face becomes the base.
    const analysis = structuredClone(fixture.resolved.base.analysis);
    const load = analysis.loads[0];
    if (load.kind !== 'force') throw Error('fixture');
    load.force = [0, 0, -600];
    const base = { ...fixture.resolved.base, analysis, analysisVersion: 'v2' };
    const resolved = { ...fixture.resolved, base };
    record.base.analysis = {
      artifactId: base.analysisId,
      versionId: 'v2',
      contentHash: simulationContentHash(analysis),
    };
    expect(designConditionsIssue(record, base)).toBeUndefined();
    // The 500 N rows stay stale under the new base, whatever is done with them.
    expect(evaluationHistory(record, resolved, 'G2')).toMatchObject({
      current: undefined,
      completed: [{ id: 'E-G2-1', verdict: 'pass' }],
    });
    const stale = again(record, resolved, 'G2');
    expect(adoptableGeneration(record, resolved, 'G2')).toEqual({
      ok: false,
      reason: 'run-unverified',
    });
    generation(record, 'G2').evaluations.pop();
    expect(stale.run!.inputs.simulationHash).not.toBe(
      simulationInputHash(candidateOf(record, base, 'G2').analysis),
    );
    // Solved again at 600 N (values scaled by hand): G2 is over the displacement limit now.
    for (const id of ['G1', 'G2']) {
      const g = generation(record, id);
      const first = g.evaluations[0];
      const run = structuredClone(first.run!);
      run.id = `run-${id}-600`;
      run.inputs.simulationHash = simulationInputHash(candidateOf(record, base, id).analysis);
      for (const level of run.levels)
        for (const metric of ['max-displacement', 'max-von-mises', 'reaction-force'] as const)
          level.metrics[metric]! *= 1.2;
      const final = run.levels.at(-1)!.metrics;
      g.evaluations.push(
        designEvaluation(record, g, {
          id: `E-${id}-600`,
          requestId: 'after-change',
          at,
          provenance: 'solved',
          inputHash: designInputHash(record, base, id)!,
          status: 'evaluated',
          run,
          environment: first.environment,
          displacement: final['max-displacement'],
          vonMises: final['max-von-mises'],
        }),
      );
    }
    expect(codes(record)).toEqual([]);
    expect(evaluationHistory(record, resolved, 'G2').current).toMatchObject({
      id: 'E-G2-600',
      verdict: 'fail',
    });
    expect(evaluationHistory(record, resolved, 'G1').current?.verdict).toBe('pass');
    expect(recommendDesign(record, resolved)).toEqual({
      generationId: 'G1',
      evaluationId: 'E-G1-600',
    });
    const prepared = await prepareDesignAdoption(
      record,
      resolved,
      'G1',
      coordinatorOf(resolved).coordinator,
    );
    expect(prepared.status).toBe('ready');
  });

  it('keeps a stale verdict as it was and adds a new one on re-evaluation', () => {
    const { record, resolved } = designRecordFixtures({ solved: true });
    const next = changed(record, (r) => (r.constraints[0].value = 0.4));
    const before = structuredClone(generation(next, 'G2').evaluations[0]);
    expect(before.checks[0]).toMatchObject({ limit: 0.5, measured: 0.42, verdict: 'pass' });
    const added = again(next, resolved, 'G2');
    expect(added.checks[0]).toMatchObject({ limit: 0.4, measured: 0.42, verdict: 'fail' });
    expect(added.verdict).toBe('fail');
    expect(generation(next, 'G2').evaluations[0]).toEqual(before);
    expect(evaluationHistory(next, resolved, 'G2')).toMatchObject({
      current: { id: 'E-G2-2' },
      completed: [{ id: 'E-G2-1', verdict: 'pass' }],
    });
    expect(codes(next)).toEqual([]);
    expect(evaluationsUsed(next)).toBe(1);
  });

  it('reads a requirement changed A → B → A with the first A as stale history', () => {
    const { record, resolved } = designRecordFixtures({ solved: true });
    const b = changed(record, (r) => (r.constraints[0].value = 0.3));
    again(b, resolved, 'G1');
    const a = changed(b, (r) => (r.constraints[0].value = 0.5));
    expect(a.requirement.revision).toBe(3);
    expect(judgingHash(a)).not.toBe(judgingHash(record));
    expect(parseDesignRecord(JSON.parse(JSON.stringify(a))).record).toEqual(a);
    const history = evaluationHistory(a, resolved, 'G1');
    expect(history.current).toBeUndefined();
    expect(history.completed.map((e) => [e.judged.revision, e.verdict])).toEqual([
      [1, 'pass'],
      [2, 'fail'],
    ]);
    again(a, resolved, 'G1');
    expect(evaluationHistory(a, resolved, 'G1').current?.id).toBe('E-G1-3');
    expect(recommendDesign(a, resolved)).toMatchObject({ generationId: 'G1' });
  });

  it('refuses rewritten material values on a current evaluation, wherever it is used', async () => {
    // Factor 6 is required, G1 has 275 ÷ 52 = 5.29: unmet.
    const fixture = designRecordFixtures({ solved: true });
    const record = changed(fixture.record, (r) => (r.constraints[1].value = 6));
    const { resolved } = fixture;
    const honest = again(record, resolved, 'G1');
    expect(honest.verdict).toBe('fail');
    expect(codes(record)).toEqual([]);
    // Rewrite the yield strength the row says it was judged with, and everything that follows.
    const forged = structuredClone(record);
    const e = generation(forged, 'G1').evaluations[1];
    e.judged.yieldMPa = 350;
    e.measures['yield-safety-factor'].value = 350 / 52;
    e.checks[1] = { ...e.checks[1], measured: 350 / 52, verdict: 'pass' };
    e.verdict = 'pass';
    expect(codes(forged)).toEqual(['judged']);
    expect(adoptableGeneration(forged, resolved, 'G1')).toEqual({ ok: false, reason: 'judged' });
    expect(recommendDesign(forged, resolved)).toEqual({ generationId: null, reason: 'no-passing' });
    await expect(
      prepareDesignAdoption(forged, resolved, 'G1', coordinatorOf(resolved).coordinator),
    ).rejects.toThrow('design-adoption-judged');
    // The same for the density and the mass it gives.
    const light = structuredClone(fixture.record);
    const g = generation(light, 'G1');
    g.evaluations[0].judged.densityKgM3 = 1350;
    g.evaluations[0].measures.mass.value! /= 2;
    expect(codes(light)).toEqual(['judged']);
    expect(recommendDesign(light, resolved)).toMatchObject({ generationId: 'G2' });
    // A volume the Host's kernel does not confirm agrees with itself, so it reads; it is refused
    // where the kernel is at hand.
    const thin = structuredClone(fixture.record);
    const g2 = generation(thin, 'G2');
    g2.geometry.volumeMm3! /= 2;
    g2.evaluations[0].measures.mass.value! /= 2;
    expect(codes(thin)).toEqual([]);
    expect(adoptableGeneration(thin, resolved, 'G2')).toEqual({ ok: false, reason: 'volume' });
    expect(recommendDesign(thin, resolved)).toMatchObject({ generationId: 'G1' });
    expect(
      adoptableGeneration(fixture.record, { ...resolved, volumeOf: () => undefined }, 'G2'),
    ).toEqual({ ok: false, reason: 'volume-unverified' });
    // Nor may a current row carry a limit the requirement does not have.
    const loose = structuredClone(fixture.record);
    const check = generation(loose, 'G0').evaluations[0].checks[0];
    Object.assign(check, { limit: 1, verdict: 'pass' });
    generation(loose, 'G0').evaluations[0].verdict = 'pass';
    expect(codes(loose)).toEqual(['constraints']);
    expect(adoptableGeneration(loose, resolved, 'G0')).toEqual({ ok: false, reason: 'judged' });
    // A stale row keeps the values of its time, whatever the requirement says now.
    const stale = changed(forged, (r) => (r.constraints[1].value = 2));
    expect(codes(stale)).toEqual([]);
  });

  it('keeps the variables of a record that has generations', () => {
    const { record } = designRecordFixtures();
    const [w, t] = structuredClone(record.variables);
    expect(() => updateDesignRequirement(record, { variables: [t, w] })).toThrow(
      'design-variables-fixed',
    );
    expect(() => updateDesignRequirement(record, { variables: [w] })).toThrow(
      'design-variables-fixed',
    );
    expect(() =>
      updateDesignRequirement(record, { variables: [w, { ...t, parameterId: 'H' }] }),
    ).toThrow('design-variables-fixed');
    const renamed = updateDesignRequirement(record, { variables: [{ ...w, name: '全幅' }, t] });
    expect(renamed.requirement.revision).toBe(1);
    expect(codes(renamed)).toEqual([]);
    // Before the first generation the variables are free.
    const empty = { ...record, generations: [] };
    expect(updateDesignRequirement(empty, { variables: [t, w] }).requirement.revision).toBe(2);
  });

  it('keeps out-of-range generations as history only', () => {
    const { record, resolved } = designRecordFixtures({ solved: true });
    const variables = structuredClone(record.variables);
    variables[0].min = 75;
    const narrow = confirmDesignRequirement(
      updateDesignRequirement(record, { variables }),
      null,
      at,
    );
    expect(codes(narrow)).toEqual([]);
    expect(evaluationHistory(narrow, resolved, 'G2')).toMatchObject({
      outOfRange: true,
      current: undefined,
      completed: [{ id: 'E-G2-1' }],
    });
    expect(evaluationHistory(narrow, resolved, 'G1').outOfRange).toBe(false);
    again(narrow, resolved, 'G1');
    expect(adoptableGeneration(narrow, resolved, 'G2')).toEqual({
      ok: false,
      reason: 'out-of-range',
    });
    expect(recommendDesign(narrow, resolved)).toMatchObject({ generationId: 'G1' });
  });
});

describe('attempts, recommendation and the study copy', () => {
  it('does not let an unfinished attempt replace or become the current evaluation', () => {
    const { record, resolved } = designRecordFixtures({ solved: true });
    again(record, resolved, 'G2', 'cancelled');
    expect(evaluationHistory(record, resolved, 'G2')).toMatchObject({
      current: { id: 'E-G2-1' },
      completed: [],
      lastAttempt: { status: 'cancelled', verdict: null },
    });
    expect(recommendDesign(record, resolved)).toMatchObject({ generationId: 'G2' });
    // A first run that was cancelled leaves nothing current: the generation is evaluated again.
    const g0 = generation(record, 'G0');
    again(record, resolved, 'G0', 'budget-exceeded', ['time-limit']);
    g0.evaluations.shift();
    expect(evaluationHistory(record, resolved, 'G0')).toMatchObject({
      current: undefined,
      completed: [],
      lastAttempt: { status: 'budget-exceeded' },
    });
    expect(codes(record)).toEqual([]);
    // Reserved rows are counted; a row refused at the evaluation limit was never sent.
    expect(evaluationsUsed(record)).toBe(6);
    again(record, resolved, 'G0', 'budget-exceeded', ['evaluation-limit']);
    again(record, resolved, 'G0', 'host-failed');
    again(record, resolved, 'G0', 'started');
    expect(evaluationsUsed(record)).toBe(8);
    expect(refused((r) => (r.generations[0].evaluations[0].status = 'cancelled'))).toContain(
      'verdict',
    );
  });

  it('refuses a shape that lost a protected face', () => {
    expect(refused((r) => (r.generations[2].geometry.faces[0].resolved = false), true)).toEqual([
      'geometry',
    ]);
    // A face the record does not list at all is found out where the requirement is at hand.
    const { record, resolved } = designRecordFixtures({ solved: true });
    generation(record, 'G2').geometry.faces.pop();
    expect(codes(record)).toEqual([]);
    expect(adoptableGeneration(record, resolved, 'G2')).toEqual({ ok: false, reason: 'faces' });
    expect(recommendDesign(record, resolved)).toMatchObject({ generationId: 'G1' });
    expect(studyPointIndex(record, resolved, 'G2')).toBe(-1);
  });

  it('recommends the lightest passing generation and nothing synthetic, held or unmet', () => {
    const { record, resolved } = designRecordFixtures({ solved: true });
    expect(recommendDesign(record, resolved)).toEqual({
      generationId: 'G2',
      evaluationId: 'E-G2-1',
    });
    expect(record.generations.map((g) => adoptableGeneration(record, resolved, g.id).ok)).toEqual([
      false,
      true,
      true,
      false,
      false,
    ]);
    // G3 is lighter than G2 but held: its values are reference only.
    const mass = (id: string) => generation(record, id).evaluations[0].measures.mass.value!;
    expect(mass('G3')).toBeLessThan(mass('G2'));
    const synthetic = designRecordFixtures();
    expect(recommendDesign(synthetic.record, synthetic.resolved)).toEqual({
      generationId: null,
      reason: 'no-passing',
    });
    expect(adoptableGeneration(synthetic.record, synthetic.resolved, 'G2')).toEqual({
      ok: false,
      reason: 'synthetic',
    });
    expect(toOptimizationStudy(synthetic.record, synthetic.resolved).points).toEqual([]);
  });

  it('copies to a study the existing checks accept, with its own point numbers', async () => {
    const { record, resolved } = designRecordFixtures({ solved: true });
    // G0 has no current evaluation, so every later point moves up by one.
    again(record, resolved, 'G0', 'cancelled');
    generation(record, 'G0').evaluations.shift();
    const study = toOptimizationStudy(record, resolved);
    expect(study.search).toMatchObject({ kind: 'pattern', seed: 0, samples: 1, rounds: 0 });
    expect(study.limits).toEqual([
      { metric: 'max-displacement', max: 0.5 },
      { metric: 'max-von-mises', max: 137.5 },
    ]);
    expect(study.points.map((p) => p.contentHash)).toEqual(
      ['G1', 'G2'].map((id) => generation(record, id).cadContentHash),
    );
    expect(
      ['G0', 'G1', 'G2', 'G3', 'G4'].map((id) => studyPointIndex(record, resolved, id)),
    ).toEqual([-1, 0, 1, -1, -1]);
    const artifact = await createOptimizationArtifact('Plate', null, study, resolved.base);
    expect(artifact.versions[0].content).toEqual(study);
    const { coordinator } = coordinatorOf(resolved);
    const prepared = await prepareOptimization(study, 1, resolved.base, coordinator);
    expect(prepared.status).toBe('ready');
    // An unmet generation is a point, and the study's limits refuse it.
    const full = designRecordFixtures({ solved: true });
    const unmet = toOptimizationStudy(full.record, full.resolved);
    expect(unmet.points).toHaveLength(3);
    await expect(prepareOptimization(unmet, 0, full.resolved.base, coordinator)).rejects.toThrow(
      'optimization-point',
    );
  });
});

describe('adoption', () => {
  const adopted = (record: DesignRecord, id: string, versionId: string): DesignDecision => ({
    generationId: id,
    actor: 'user',
    at,
    evaluationId: generation(record, id).evaluations[0].id,
    action: 'adopted',
    cadAfter: {
      artifactId: record.base.cad.artifactId,
      versionId,
      contentHash: generation(record, id).cadContentHash,
    },
  });
  /** Applies a generation and saves it: the decision is written only after the save. */
  async function adopt(
    record: DesignRecord,
    resolved: ResolvedDesignInputs,
    coordinator: CadCoordinator,
    id: string,
    versionId: string,
  ) {
    const prepared = await prepareDesignAdoption(record, resolved, id, coordinator);
    if (prepared.status !== 'ready') throw Error(prepared.status);
    coordinator.apply(prepared.ticket);
    const decision = adopted(record, id, versionId);
    record.decisions.push(decision);
    if (decision.action === 'adopted')
      resolved.adopted.push({
        generationId: id,
        cadAfter: decision.cadAfter,
        contentHash: decision.cadAfter.contentHash,
      });
  }

  it('prepares the first adoption as the existing study does, in one undo step', async () => {
    const { record, resolved } = designRecordFixtures({ solved: true });
    const { session, coordinator } = coordinatorOf(resolved);
    const prepared = await prepareDesignAdoption(record, resolved, 'G2', coordinator);
    if (prepared.status !== 'ready') throw Error(prepared.status);
    const study = toOptimizationStudy(record, resolved);
    const direct = await prepareOptimization(
      study,
      studyPointIndex(record, resolved, 'G2'),
      resolved.base,
      coordinatorOf(resolved).coordinator,
    );
    expect(direct.status === 'ready' && direct.candidate).toEqual(prepared.candidate);
    coordinator.apply(prepared.ticket);
    expect(cadContentHash(session.content)).toBe(generation(record, 'G2').cadContentHash);
    await coordinator.undo();
    expect(session.content).toEqual(resolved.base.cad);
  });

  it('adopts again after saved adoptions, Undo and Redo', async () => {
    const { record, resolved } = designRecordFixtures({ solved: true });
    const { session, coordinator } = coordinatorOf(resolved);
    await adopt(record, resolved, coordinator, 'G1', 'v2');
    expect(adoptionBasis(record, resolved, session.content)).toEqual({
      kind: 'adopted',
      generationId: 'G1',
    });
    await adopt(record, resolved, coordinator, 'G2', 'v3');
    expect(codes(record)).toEqual([]);
    // Base → G1 → G2 → Undo: the draft is G1, the last saved adoption is G2.
    await coordinator.undo();
    expect(cadContentHash(session.content)).toBe(generation(record, 'G1').cadContentHash);
    const back = await prepareDesignAdoption(record, resolved, 'G2', coordinator);
    if (back.status !== 'ready') throw Error(back.status);
    expect(cadContentHash(back.candidate)).toBe(generation(record, 'G2').cadContentHash);
    await coordinator.redo();
    expect(adoptionBasis(record, resolved, session.content)).toEqual({
      kind: 'adopted',
      generationId: 'G2',
    });
    const first = await prepareDesignAdoption(record, resolved, 'G1', coordinator);
    expect(first.status).toBe('ready');
    await coordinator.undo();
    await coordinator.undo();
    expect(adoptionBasis(record, resolved, session.content)).toEqual({ kind: 'base' });
  });

  it('refuses drafts with no known basis and generations that may not be adopted', async () => {
    const { record, resolved } = designRecordFixtures({ solved: true });
    const { session, coordinator } = coordinatorOf(resolved);
    for (const id of ['G0', 'G3', 'G4'])
      await expect(prepareDesignAdoption(record, resolved, id, coordinator)).rejects.toThrow(
        'design-adoption-not-passing',
      );
    const synthetic = designRecordFixtures();
    await expect(
      prepareDesignAdoption(synthetic.record, synthetic.resolved, 'G2', coordinator),
    ).rejects.toThrow('design-adoption-synthetic');
    // Applied but not saved: there is no decision, so the draft has no basis.
    const prepared = await prepareDesignAdoption(record, resolved, 'G1', coordinator);
    if (prepared.status !== 'ready') throw Error(prepared.status);
    coordinator.apply(prepared.ticket);
    expect(adoptionBasis(record, resolved, session.content)).toBeUndefined();
    await expect(prepareDesignAdoption(record, resolved, 'G2', coordinator)).rejects.toThrow(
      'design-adoption-stale',
    );
    // A decision whose version the store does not hold gives no basis either.
    record.decisions.push(adopted(record, 'G1', 'v2'));
    await expect(prepareDesignAdoption(record, resolved, 'G2', coordinator)).rejects.toThrow(
      'design-adoption-stale',
    );
    // Nor does a version the record has no decision for.
    const other = designRecordFixtures({ solved: true });
    const decision = adopted(record, 'G1', 'v2');
    if (decision.action === 'adopted')
      other.resolved.adopted.push({
        generationId: 'G1',
        cadAfter: decision.cadAfter,
        contentHash: decision.cadAfter.contentHash,
      });
    expect(adoptionBasis(other.record, other.resolved, session.content)).toBeUndefined();
    // An unrelated edit on the base.
    await coordinator.undo();
    const edit = await coordinator.prepare({ type: 'setParameter', parameterId: 'H', value: 55 });
    if (edit.status !== 'ready') throw Error(edit.status);
    coordinator.apply(edit.ticket);
    await expect(prepareDesignAdoption(record, resolved, 'G2', coordinator)).rejects.toThrow(
      'design-adoption-stale',
    );
  });

  it('refuses decisions that name no saved version of the generation', () => {
    const decide = (change: (d: Draft, r: Draft) => void) =>
      refused((r) => {
        r.decisions.push(adopted(r, 'G1', 'v2'));
        change(r.decisions[0], r);
      }, true);
    expect(decide(() => {})).toEqual([]);
    expect(decide((d) => delete d.cadAfter)).toEqual(['cad-after']);
    expect(decide((d) => (d.cadAfter.contentHash = 'other'))).toEqual(['cad-after']);
    expect(decide((d) => (d.cadAfter.artifactId = 'other'))).toEqual(['cad-after']);
    expect(decide((d) => (d.evaluationId = 'E-G2-1'))).toEqual(['unknown-evaluation']);
    expect(decide((d, r) => Object.assign(d, adopted(r, 'G0', 'v2')))).toEqual(['not-adoptable']);
    expect(decide((d) => (d.action = 'rejected'))).toEqual(['cad-after']);
    expect(
      refused((r) =>
        r.decisions.push({
          generationId: 'G0',
          actor: null,
          at,
          evaluationId: 'E-G0-1',
          action: 'rejected',
        }),
      ),
    ).toEqual([]);
  });
});
