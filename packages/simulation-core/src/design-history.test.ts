import { describe, expect, it } from 'vitest';
import { applyCadOperation, cadContentHash } from '@editor-platform/cad-core';
import {
  adoptionCheck,
  compareGenerations,
  confirmDesignRequirement,
  designEvaluation,
  designInputHash,
  designRecordFixtures,
  displayMeasure,
  evaluationHistory,
  generationCad,
  generationState,
  historyEntries,
  historyLeaves,
  historyPath,
  historyWindow,
  metricSeries,
  playback,
  playbackStart,
  requirementLine,
  seriesSegments,
  updateDesignRequirement,
  type DesignEvaluationStatus,
  type DesignRecord,
  type ResolvedDesignInputs,
} from './index';

const at = '2026-12-24T02:00:00.000Z';
const generation = (record: DesignRecord, id: string) =>
  record.generations.find((g) => g.id === id)!;
function changed(record: DesignRecord, edit: (r: DesignRecord['requirement']) => void) {
  const requirement = structuredClone(record.requirement);
  edit(requirement);
  return confirmDesignRequirement(updateDesignRequirement(record, { requirement }), null, at);
}
/** Adds an attempt that did not end, as the Host's runner records one. */
function attempt(
  record: DesignRecord,
  resolved: ResolvedDesignInputs,
  id: string,
  status: DesignEvaluationStatus,
) {
  const g = generation(record, id);
  g.evaluations.push(
    designEvaluation(record, g, {
      id: `E-${id}-${g.evaluations.length + 1}`,
      requestId: 'again',
      at,
      provenance: g.evaluations[0]?.provenance ?? 'solved',
      inputHash: designInputHash(record, resolved.base, id)!,
      status,
      reasons: [],
    }),
  );
}
const state = (record: DesignRecord, resolved: ResolvedDesignInputs, id: string) =>
  generationState(evaluationHistory(record, resolved, id));

describe('the state of a generation', () => {
  it('keeps the point of a passing generation whose re-evaluation was cancelled', () => {
    const { record, resolved } = designRecordFixtures({ solved: true });
    attempt(record, resolved, 'G2', 'cancelled');
    expect(state(record, resolved, 'G2')).toMatchObject({
      kind: 'evaluated',
      current: { id: 'E-G2-1', verdict: 'pass' },
      attempt: 'cancelled',
    });
    const path = historyPath(record, 'G4');
    const point = metricSeries(record, resolved, 'max-displacement', path).points[2];
    expect(point).toMatchObject({ value: 0.42, verdict: 'pass', evaluationId: 'E-G2-1' });
  });

  it('tells a first cancelled attempt from a cancelled attempt after a condition change', () => {
    const { record, resolved } = designRecordFixtures({ solved: true });
    // First attempt only: nothing was ever finished.
    generation(record, 'G0').evaluations.length = 0;
    attempt(record, resolved, 'G0', 'cancelled');
    expect(state(record, resolved, 'G0')).toMatchObject({
      kind: 'no-verdict',
      attempt: 'cancelled',
      completed: [],
    });
    // Finished under the old limit, then the limit changed and the new attempt was cancelled.
    const next = changed(record, (r) => (r.constraints[0].value = 0.4));
    attempt(next, resolved, 'G1', 'cancelled');
    const stale = state(next, resolved, 'G1');
    expect(stale).toMatchObject({ kind: 'stale', current: undefined, attempt: 'cancelled' });
    // The stale verdict is shown as it was judged then.
    expect(stale.completed[0].checks[0]).toMatchObject({ limit: 0.5, verdict: 'pass' });
    const points = metricSeries(next, resolved, 'mass', historyPath(next, 'G1')).points;
    expect(points).toMatchObject([{ missing: 'no-verdict' }, { missing: 'stale' }]);
    expect(points.every((p) => p.value === undefined)).toBe(true);
  });

  it('reads the other unfinished attempts and an unevaluated generation the same way', () => {
    const { record, resolved } = designRecordFixtures({ solved: true });
    for (const [id, status] of [
      ['G0', 'budget-exceeded'],
      ['G1', 'host-failed'],
      ['G2', 'started'],
    ] as const) {
      generation(record, id).evaluations.length = 0;
      attempt(record, resolved, id, status);
      expect(state(record, resolved, id)).toMatchObject({ kind: 'no-verdict', attempt: status });
    }
    generation(record, 'G3').evaluations.length = 0;
    expect(state(record, resolved, 'G3')).toMatchObject({
      kind: 'not-evaluated',
      attempt: undefined,
    });
  });

  it('marks a generation outside the current ranges', () => {
    const { record, resolved } = designRecordFixtures({ solved: true });
    const variables = structuredClone(record.variables);
    variables[0].min = 78;
    const narrow = confirmDesignRequirement(
      updateDesignRequirement(record, { variables }),
      null,
      at,
    );
    expect(state(narrow, resolved, 'G2').outOfRange).toBe(true);
    expect(state(narrow, resolved, 'G1').outOfRange).toBe(false);
  });
});

describe('history paths', () => {
  it('lists a branch from the root and the ends of every branch', () => {
    const { record } = designRecordFixtures();
    expect(historyPath(record, 'G2').map((g) => g.id)).toEqual(['G0', 'G1', 'G2']);
    expect(historyLeaves(record)).toEqual(['G4']);
    record.generations.push({ ...structuredClone(generation(record, 'G2')), id: 'G5' });
    expect(historyLeaves(record)).toEqual(['G4', 'G5']);
    expect(historyPath(record, 'G5').map((g) => g.id)).toEqual(['G0', 'G1', 'G5']);
  });

  it('refuses a missing parent and a loop', () => {
    const { record } = designRecordFixtures();
    expect(() => historyPath(record, 'none')).toThrow('design-history-parent');
    generation(record, 'G1').parent = 'G9';
    expect(() => historyPath(record, 'G2')).toThrow('design-history-parent');
    generation(record, 'G1').parent = 'G2';
    expect(() => historyPath(record, 'G2')).toThrow('design-history-parent');
  });

  /** `count` generations in one line (L0 … ), never evaluated, hung under `parent`. */
  const chain = (record: DesignRecord, count: number, parent: string | null, prefix = 'L') => {
    const like = structuredClone(designRecordFixtures().record.generations[0]);
    for (let n = 0; n < count; n++)
      record.generations.push({
        ...structuredClone(like),
        id: `${prefix}${n}`,
        parent: n ? `${prefix}${n - 1}` : parent,
        evaluations: [],
      });
  };
  const long = (count: number) => {
    const { record, resolved } = designRecordFixtures();
    record.generations = [];
    chain(record, count, null);
    return { record, resolved };
  };

  it('keeps a branch of 64 generations whole and draws all of it', () => {
    const { record } = long(64);
    const path = historyPath(record, 'L63');
    expect(path).toHaveLength(64);
    expect(historyWindow(path)).toMatchObject({ from: 0, total: 64, limited: false });
    expect(historyWindow(path).shown).toHaveLength(64);
  });

  it('lists a branch of 65 generations whole: length is not a broken chain', () => {
    const { record, resolved } = long(65);
    const path = historyPath(record, 'L64');
    expect(path.map((g) => g.id)).toEqual(Array.from({ length: 65 }, (_, n) => `L${n}`));
    // The charts draw a window of 64 and say that they do.
    const end = historyWindow(path);
    expect(end).toMatchObject({ from: 1, total: 65, limited: true });
    expect(end.shown.map((g) => g.id)).toEqual(path.slice(1).map((g) => g.id));
    // The generation looked at is always inside the window.
    const start = historyWindow(path, 'L0');
    expect(start).toMatchObject({ from: 0, limited: true });
    expect(start.shown.at(-1)!.id).toBe('L63');
    expect(historyWindow(path, 'L64').from).toBe(1);
    expect(historyWindow(path, 'none').from).toBe(1);
    // A series over the window counts its points from the window's start.
    const points = metricSeries(record, resolved, 'mass', end.shown).points;
    expect(points).toHaveLength(64);
    expect(points[0]).toMatchObject({ generationId: 'L1', index: 0, missing: 'not-evaluated' });
    // A loop is still refused, however long the chain is.
    generation(record, 'L0').parent = 'L64';
    expect(() => historyPath(record, 'L64')).toThrow('design-history-parent');
  });

  it('keeps short branches usable beside a long one', () => {
    const { record } = designRecordFixtures();
    chain(record, 70, 'G1');
    expect(historyLeaves(record)).toEqual(['G4', 'L69']);
    expect(historyPath(record, 'G4').map((g) => g.id)).toEqual(['G0', 'G1', 'G2', 'G3', 'G4']);
    const path = historyPath(record, 'L69');
    expect(path).toHaveLength(72);
    const window = historyWindow(path, 'L10');
    expect(window).toMatchObject({ from: 0, total: 72, limited: true });
    expect(window.shown.map((g) => g.id)).toContain('L10');
    expect(historyWindow(path, 'L69').shown[0].id).toBe('L6');
    expect(() => historyWindow(path, 'L69', 0)).toThrow('design-history-limit');
  });
});

describe('series of a measure', () => {
  it('leaves a missing value out of the line instead of drawing 0 or joining across it', () => {
    const { record, resolved } = designRecordFixtures();
    const path = historyPath(record, 'G4');
    const factor = metricSeries(record, resolved, 'yield-safety-factor', path);
    expect(factor.unit).toBe('1');
    expect(factor.points.map((p) => p.value)).toEqual([
      275 / 96,
      275 / 52,
      275 / 61,
      undefined,
      undefined,
    ]);
    expect(factor.points.map((p) => p.verdict)).toEqual(['fail', 'pass', 'pass', 'hold', 'error']);
    expect(factor.points.slice(3)).toMatchObject([
      { missing: 'no-value' },
      { missing: 'no-value' },
    ]);
    expect('value' in factor.points[3]).toBe(false);
    expect(seriesSegments(factor.points).map((run) => run.map((p) => p.generationId))).toEqual([
      ['G0', 'G1', 'G2'],
    ]);
    // A gap in the middle makes two lines, never one across the gap.
    const gap = [0, 1, 3, 4].map((i) => factor.points[i < 3 ? i : 3]);
    gap[3] = { ...factor.points[0], generationId: 'G9' };
    expect(seriesSegments(gap).map((run) => run.length)).toEqual([2, 1]);
    // Displacement is known for the held generation and unknown for the one with no shape.
    const displacement = metricSeries(record, resolved, 'max-displacement', path);
    expect(displacement.points.map((p) => p.value)).toEqual([0.82, 0.31, 0.42, 0.47, undefined]);
  });

  it('reads the requirement lines and none for the objective', () => {
    const { record } = designRecordFixtures();
    expect(requirementLine(record, 'max-displacement')).toMatchObject({
      bound: 'max',
      value: 0.5,
      unit: 'mm',
      constraints: 1,
    });
    expect(requirementLine(record, 'yield-safety-factor')).toMatchObject({
      bound: 'min',
      value: 2,
    });
    expect(requirementLine(record, 'mass')).toBeUndefined();
  });

  it('keeps evaluations under other load conditions off the line', () => {
    const { record, resolved } = designRecordFixtures();
    const path = historyPath(record, 'G2');
    // Not a state the shared functions produce today: a guard for mixed conditions.
    generation(record, 'G1').evaluations[0].conditionsHash = 'other-load-case';
    const series = metricSeries(record, resolved, 'max-displacement', path);
    expect(series.otherConditions).toEqual(['G1']);
    expect(series.points[1]).toMatchObject({ missing: 'other-conditions' });
    expect(series.points[1].value).toBeUndefined();
    expect(seriesSegments(series.points).map((run) => run.length)).toEqual([1, 1]);
    const compared = compareGenerations(record, resolved, 'G0', 'G1');
    expect(compared).toMatchObject({ comparable: false, measures: [] });
    expect(compared.dimensions.map((d) => d.delta)).toEqual([0, 2]);
  });

  it('refuses a measure whose unit is not the record unit', () => {
    const { record, resolved } = designRecordFixtures();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (generation(record, 'G1').evaluations[0].measures.mass as any).unit = 'g';
    expect(() => metricSeries(record, resolved, 'mass', historyPath(record, 'G1'))).toThrow(
      'design-history-unit',
    );
    expect(() => compareGenerations(record, resolved, 'G0', 'G1')).toThrow('design-history-unit');
  });
});

describe('several constraints on one measure', () => {
  it('draws the tightest limit, the one the shared verdict turns on', () => {
    const { record, resolved } = designRecordFixtures({ solved: true });
    // 0.5 mm and 0.3 mm on the displacement, 2 and 4.8 on the safety factor.
    const next = changed(record, (r) => {
      r.constraints.push(
        { ...r.constraints[0], id: 'displacement-tight', value: 0.3 },
        { ...r.constraints[1], id: 'factor-tight', value: 4.8 },
      );
    });
    expect(requirementLine(next, 'max-displacement')).toMatchObject({
      bound: 'max',
      value: 0.3,
      constraintId: 'displacement-tight',
      constraints: 2,
    });
    expect(requirementLine(next, 'yield-safety-factor')).toMatchObject({
      bound: 'min',
      value: 4.8,
      constraintId: 'factor-tight',
    });
    // G2 measures 0.42 mm: under the 0.5 mm limit, over the 0.3 mm one. The verdict is unmet,
    // and the drawn line is on the same side of the point as the verdict.
    const g = next.generations.find((x) => x.id === 'G2')!;
    const first = g.evaluations[0];
    g.evaluations.push(
      designEvaluation(next, g, {
        id: 'E-G2-2',
        requestId: 'again',
        at,
        provenance: first.provenance,
        inputHash: designInputHash(next, resolved.base, 'G2')!,
        status: first.status,
        reasons: first.reasons,
        run: first.run,
        environment: first.environment,
        convergence: first.convergence,
        displacement: first.measures['max-displacement'].value,
        vonMises: first.measures['max-von-mises'].value,
        stressConverged: true,
      }),
    );
    const current = evaluationHistory(next, resolved, 'G2').current!;
    expect(current.verdict).toBe('fail');
    const line = requirementLine(next, 'max-displacement')!;
    const point = metricSeries(next, resolved, 'max-displacement', historyPath(next, 'G2'))
      .points[2];
    expect(point).toMatchObject({ value: 0.42, verdict: 'fail' });
    expect(point.value!).toBeGreaterThan(line.value);
    // Every check the evaluation carries is inside the drawn line or fails with it.
    for (const c of current.checks.filter((x) => x.metric === 'max-displacement'))
      expect(c.limit).toBeGreaterThanOrEqual(line.value);
  });

  it('refuses to stand one line for limits in both directions', () => {
    const { record } = designRecordFixtures();
    record.requirement.constraints.push({
      ...record.requirement.constraints[0],
      id: 'floor',
      bound: 'min',
      value: 0.1,
    });
    expect(() => requirementLine(record, 'max-displacement')).toThrow('design-history-bounds');
  });
});

describe('comparing two generations', () => {
  it('gives the changed dimensions and the difference of each known measure', () => {
    const { record, resolved } = designRecordFixtures();
    const { comparable, dimensions, measures } = compareGenerations(record, resolved, 'G1', 'G2');
    expect(comparable).toBe(true);
    expect(dimensions).toMatchObject([
      { parameterId: 'W', a: 80, b: 74, delta: -6, unit: 'mm' },
      { parameterId: 'T', a: 7, b: 6.5, delta: -0.5 },
    ]);
    const displacement = measures.find((m) => m.metric === 'max-displacement')!;
    expect(displacement.delta).toBeCloseTo(0.11, 12);
    expect(measures.find((m) => m.metric === 'mass')!.delta).toBeLessThan(0);
    // No difference is made up against a missing value.
    const held = compareGenerations(record, resolved, 'G2', 'G3').measures;
    expect(held.find((m) => m.metric === 'yield-safety-factor')).toMatchObject({
      b: null,
      delta: undefined,
    });
  });
});

describe('whether a generation can be adopted into this draft', () => {
  it('follows the shared predicate and gives its reason', () => {
    const solved = designRecordFixtures({ solved: true });
    const cad = solved.resolved.base.cad;
    expect(adoptionCheck(solved.record, solved.resolved, cad, 'G2')).toEqual({
      ok: true,
      evaluationId: 'E-G2-1',
      basis: { kind: 'base' },
    });
    expect(adoptionCheck(solved.record, solved.resolved, cad, 'G3')).toEqual({
      ok: false,
      reason: 'not-passing',
    });
    const synthetic = designRecordFixtures();
    expect(adoptionCheck(synthetic.record, synthetic.resolved, cad, 'G2')).toEqual({
      ok: false,
      reason: 'synthetic',
    });
  });

  it('turns off on an unrelated edit of the draft and on again when it is undone', () => {
    const { record, resolved } = designRecordFixtures({ solved: true });
    const base = resolved.base.cad;
    const edited = applyCadOperation(base, { type: 'setParameter', parameterId: 'W', value: 83 });
    expect(adoptionCheck(record, resolved, edited, 'G2')).toEqual({ ok: false, reason: 'stale' });
    expect(adoptionCheck(record, resolved, base, 'G2')).toMatchObject({ ok: true });
  });
});

describe('replay', () => {
  it('plays, stops and moves without leaving the path', () => {
    const path = ['G0', 'G1', 'G2'];
    let s = playbackStart(path);
    expect(s).toEqual({ path, index: 0, playing: false });
    s = playback(s, { type: 'play' });
    s = playback(s, { type: 'tick' });
    expect(s).toMatchObject({ index: 1, playing: true });
    s = playback(s, { type: 'tick' });
    expect(s).toMatchObject({ index: 2, playing: false });
    expect(playback(s, { type: 'tick' })).toBe(s);
    expect(playback(s, { type: 'next' })).toMatchObject({ index: 2 });
    expect(playback(s, { type: 'play' })).toMatchObject({ index: 0, playing: true });
    s = playback(playback(s, { type: 'play' }), { type: 'stop' });
    expect(s).toMatchObject({ index: 0, playing: false });
    expect(playback(s, { type: 'previous' })).toMatchObject({ index: 0 });
    expect(playback(s, { type: 'go', generationId: 'G2' })).toMatchObject({ index: 2 });
    expect(playback(s, { type: 'go', generationId: 'none' })).toBe(s);
    expect(playbackStart(path, 'G1').index).toBe(1);
    expect(playback(playbackStart(['G0']), { type: 'play' })).toMatchObject({ playing: false });
  });

  it('changes neither the record nor the path it was given', () => {
    const { record } = designRecordFixtures();
    const before = JSON.stringify(record);
    const path = Object.freeze(historyPath(record, 'G4').map((g) => g.id));
    let s = playbackStart(path);
    for (const type of ['play', 'tick', 'tick', 'stop', 'previous', 'next'] as const)
      s = playback(s, { type });
    expect(JSON.stringify(record)).toBe(before);
    expect(s.path).toEqual(path);
  });
});

describe('a measure as shown', () => {
  it('shows mass in g and a missing value as a dash, never as 0', () => {
    expect(displayMeasure('mass', 0.0589)).toEqual({ text: '58.9', unit: 'g', shown: 58.9 });
    expect(displayMeasure('max-displacement', 0.42)).toMatchObject({ text: '0.420', unit: 'mm' });
    expect(displayMeasure('max-von-mises', 61)).toMatchObject({ text: '61.00', unit: 'MPa' });
    expect(displayMeasure('yield-safety-factor', 275 / 61)).toMatchObject({
      text: '4.51',
      unit: '',
    });
    for (const missing of [null, undefined, Number.NaN])
      expect(displayMeasure('mass', missing)).toEqual({ text: '—', unit: 'g', shown: undefined });
  });
});

describe('the CAD content of a generation, for looking at it', () => {
  it('makes the recorded content again and nothing else', () => {
    const { record, resolved } = designRecordFixtures();
    const base = resolved.base.cad;
    const made = generationCad(record, base, 'G2');
    if (!made.ok) throw Error(made.reason);
    expect(made.contentHash).toBe(generation(record, 'G2').cadContentHash);
    expect(cadContentHash(made.cad)).toBe(made.contentHash);
    expect(made.cad.parameters.find((p) => p.id === 'W')!.value).toBe(74);
    expect(cadContentHash(base)).toBe(record.base.cad.contentHash);
    expect(generationCad(record, base, 'G4')).toEqual({ ok: false, reason: 'shape-not-made' });
    expect(generationCad(record, base, 'none')).toEqual({
      ok: false,
      reason: 'unknown-generation',
    });
  });

  it('still shows a generation that the ranges of today leave out', () => {
    const { record, resolved } = designRecordFixtures({ solved: true });
    const variables = structuredClone(record.variables);
    variables[0].min = 78;
    const narrow = confirmDesignRequirement(
      updateDesignRequirement(record, { variables }),
      null,
      at,
    );
    // It can no longer be evaluated or adopted, and its recorded shape is unchanged.
    expect(evaluationHistory(narrow, resolved, 'G2').outOfRange).toBe(true);
    expect(adoptionCheck(narrow, resolved, resolved.base.cad, 'G2')).toMatchObject({ ok: false });
    expect(generationCad(narrow, resolved.base.cad, 'G2')).toMatchObject({
      ok: true,
      contentHash: generation(narrow, 'G2').cadContentHash,
    });
  });

  it('draws nothing for another base or a content that is not the recorded one', () => {
    const { record, resolved } = designRecordFixtures();
    const other = applyCadOperation(resolved.base.cad, {
      type: 'setParameter',
      parameterId: 'W',
      value: 81,
    });
    expect(generationCad(record, other, 'G2')).toEqual({ ok: false, reason: 'base' });
    generation(record, 'G2').cadContentHash = 'another-content';
    expect(generationCad(record, resolved.base.cad, 'G2')).toEqual({
      ok: false,
      reason: 'not-reproduced',
    });
    generation(record, 'G1').values = [80];
    expect(generationCad(record, resolved.base.cad, 'G1')).toEqual({
      ok: false,
      reason: 'not-reproduced',
    });
  });
});

describe('every generation of the record (#376)', () => {
  it('keeps the ones that failed, are held or have no shape, with their branch and reasons', () => {
    const { record, resolved } = designRecordFixtures();
    const entries = historyEntries(record, resolved);
    expect(entries.map((e) => e.generation.id)).toEqual(record.generations.map((g) => g.id));
    const by = (id: string) => entries.find((e) => e.generation.id === id)!;
    expect(by('G3').state.current?.verdict).toBe('hold');
    expect(by('G3').reasons.length).toBeGreaterThan(0);
    // G4: no shape could be made; it stays, with the reason of the shape.
    expect(by('G4').generation.geometry.status).toBe('rejected');
    expect(by('G4').reasons).toEqual(
      expect.arrayContaining(generation(record, 'G4').geometry.reasons),
    );
    for (const e of entries)
      expect(historyPath(record, e.leaf).map((g) => g.id)).toContain(e.generation.id);
  });

  it('shows a generation on the preferred branch when it is there', () => {
    const { record, resolved } = designRecordFixtures();
    const leaves = historyLeaves(record);
    for (const leaf of leaves) {
      const on = new Set(historyPath(record, leaf).map((g) => g.id));
      for (const e of historyEntries(record, resolved, leaf))
        if (on.has(e.generation.id)) expect(e.leaf).toBe(leaf);
    }
    // An unknown preference changes nothing.
    expect(historyEntries(record, resolved, 'nowhere')).toEqual(historyEntries(record, resolved));
  });

  it('lists the decisions of a generation, and keeps them when it is evaluated again', () => {
    const { record, resolved } = designRecordFixtures({ solved: true });
    const g = record.generations.find((x) => evaluationHistory(record, resolved, x.id).current)!;
    const current = evaluationHistory(record, resolved, g.id).current!;
    const decided: DesignRecord = {
      ...record,
      decisions: [
        ...record.decisions,
        { generationId: g.id, actor: null, at, evaluationId: current.id, action: 'rejected' },
      ],
    };
    const entry = historyEntries(decided, resolved).find((e) => e.generation.id === g.id)!;
    expect(entry.decisions.map((d) => d.action)).toEqual(['rejected']);
    expect(
      historyEntries(decided, resolved)
        .filter((e) => e.generation.id !== g.id)
        .every((e) => e.decisions.every((d) => d.generationId === e.generation.id)),
    ).toBe(true);
  });
});
