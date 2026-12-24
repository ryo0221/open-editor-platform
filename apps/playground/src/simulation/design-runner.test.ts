import { describe, expect, it } from 'vitest';
import { cadContentHash, type CadEvaluation } from '@editor-platform/cad-core';
import {
  addDesignGeneration,
  adoptableGeneration,
  designRecordFixtures,
  recommendDesign,
  bracketDesignFixture,
  confirmDesignRequirement,
  convergenceLevelSettings,
  currentEvaluation,
  evaluationsUsed,
  parseDesignRecord,
  runCheckNames,
  type DesignGeneration,
  type DesignRecord,
  type OptimizationRequest,
} from '@editor-platform/simulation-core';
import type { StudyRun } from '@editor-platform/simulation';
import {
  addInspectedGeneration,
  designVolumes,
  nextGenerationId,
  resolvedDesignInputs,
  runDesignGenerations,
  sameDesignRecord,
  type DesignRunPorts,
  type DesignRunProgress,
} from './design-runner';

const fixture = bracketDesignFixture();
const { base } = fixture;
const at = '2026-12-24T12:00:00Z';
const volumes = designVolumes();
const shape = (record: DesignRecord, ok = true): DesignGeneration['geometry'] => ({
  status: ok ? 'ok' : 'rejected',
  reasons: ok ? [] : ['hole-moved'],
  volumeMm3: ok ? 17_621 : null,
  kernelBuild: 'kernel',
  faces: record.protectedRefs.map(({ role }) => ({ role, resolved: ok })),
});
/** A confirmed record with these generations (`null`: one whose shape was rejected). */
function recordOf(values: (number[] | null)[], evaluations = 16) {
  const start = structuredClone(fixture.record);
  start.requirement.limits.evaluations = evaluations;
  return values.reduce(
    (record, v, i) =>
      addDesignGeneration(record, base, {
        id: `G${i}`,
        parent: i ? `G${i - 1}` : null,
        origin: i ? 'manual' : 'initial',
        values: v ?? [5, 4, 2],
        geometry: shape(record, !!v),
      }),
    confirmDesignRequirement(start, 'user', at),
  );
}
/** What the solver's Worker sends back for a candidate: three levels that agree. */
function studyRun(
  request: OptimizationRequest,
  kind: 'verified' | 'reference' | 'mesh' | 'host' = 'verified',
): StudyRun {
  const builds = { kernel: 'kernel', mesher: 'mesher', solver: 'solver' };
  if (kind === 'mesh' || kind === 'host')
    return {
      studyId: request.studyId,
      status: { status: 'failed', reasons: [kind], changes: {} },
      levels: [],
      mapping: [],
      failure: { code: kind, detail: 'made up' },
      builds,
    };
  const levels = convergenceLevelSettings(request.analysis.mesh, 3);
  return {
    studyId: request.studyId,
    status: {
      status: kind,
      reasons: kind === 'verified' ? [] : ['max-von-mises: not converged'],
      changes: {},
    },
    levels: levels.map((settings, i) => ({
      settings,
      nodes: 1000 * (i + 1),
      elements: 4000 * (i + 1),
      metrics: { 'max-displacement': 0.3, 'max-von-mises': 60, 'reaction-force': 500 },
      checks: runCheckNames.map((name) => ({ name, pass: true, detail: 'made up' })),
    })),
    mapping: [],
    builds,
  } as StudyRun;
}
/** A Host of the run in memory: every save is a version, as the Playground keeps them. */
function host(start: DesignRecord, solve?: DesignRunPorts['solve'], prefix = 'E') {
  const versions = [start];
  const progress: (DesignRunProgress | undefined)[] = [];
  const solved: string[] = [];
  let serial = 0;
  const ports: DesignRunPorts = {
    read: () => ({
      record: versions.at(-1)!,
      resolved: resolvedDesignInputs(versions.at(-1)!, base, volumes),
    }),
    save: async (record) => {
      expect(parseDesignRecord(structuredClone(record)).issues).toEqual([]);
      versions.push(record);
      return true;
    },
    solve: async (request, signal, say) => {
      solved.push(request.contentHash);
      if (solve) return solve(request, signal, say);
      say({ level: 1, levels: 3, step: 'mesh' });
      say({ level: 1, levels: 3, step: 'solve' });
      return studyRun(request);
    },
    id: () => `${prefix}${++serial}`,
    now: () => at,
    progress: (p) => progress.push(p),
  };
  return { ports, versions, progress, solved, now: () => versions.at(-1)! };
}
const rows = (record: DesignRecord) =>
  record.generations.map((g) => g.evaluations.map((e) => e.status));
const resume = (requestId: string) => ({ requestId, mode: 'resume' as const });
const live = () => new AbortController().signal;

describe('the design run of the Playground (#306)', () => {
  it('evaluates the generations in order, saves each attempt before it is solved, and leaves the base alone', async () => {
    const before = cadContentHash(base.cad);
    const h = host(recordOf([[4, 3, 2], [6, 5, 2], null]));
    const end = await runDesignGenerations(h.ports, resume('R1'), live());
    expect(end).toEqual({ status: 'finished', attempted: ['G0', 'G1', 'G2'] });
    expect(rows(h.now())).toEqual([['evaluated'], ['evaluated'], ['geometry-rejected']]);
    // The rejected shape was never sent to the solver.
    expect(h.solved).toHaveLength(2);
    // Two saves per generation: the reserved attempt, then its end.
    expect(h.versions).toHaveLength(7);
    expect(rows(h.versions[1]!)).toEqual([['started'], [], []]);
    expect(h.progress.filter((p) => p?.generationId === 'G0').map((p) => p!.stage)).toEqual([
      'geometry',
      'mesh',
      'solve',
      'judge',
    ]);
    expect(h.progress.at(-1)).toBeUndefined();
    expect(cadContentHash(base.cad)).toBe(before);
    const resolved = resolvedDesignInputs(h.now(), base, volumes);
    expect(currentEvaluation(h.now(), resolved, 'G0')?.measures['max-displacement'].value).toBe(
      0.3,
    );
    // Nothing is left to do: a resume solves nothing and writes nothing.
    const again = await runDesignGenerations(h.ports, resume('R2'), live());
    expect(again).toEqual({ status: 'finished', attempted: [] });
    expect(h.versions).toHaveLength(7);
  });

  it('starts nothing after a cancel, and a resume runs what was left', async () => {
    const stop = new AbortController();
    const h = host(
      recordOf([
        [4, 3, 2],
        [6, 5, 2],
      ]),
      (request, signal) => {
        stop.abort();
        return new Promise((_, reject) =>
          signal.aborted
            ? reject(Error('取消'))
            : signal.addEventListener('abort', () => reject(Error('取消'))),
        );
      },
    );
    const end = await runDesignGenerations(h.ports, resume('R1'), stop.signal);
    expect(end).toEqual({ status: 'cancelled', attempted: ['G0'] });
    expect(rows(h.now())).toEqual([['cancelled'], []]);
    const next = host(h.now(), undefined, 'F');
    expect((await runDesignGenerations(next.ports, resume('R2'), live())).status).toBe('finished');
    expect(rows(next.now())).toEqual([['cancelled', 'evaluated'], ['evaluated']]);
    expect(evaluationsUsed(next.now())).toBe(3);
  });

  it('ends an evaluation at its time limit and goes on with the next generation', async () => {
    let slow = true;
    const h = host(
      recordOf([
        [4, 3, 2],
        [6, 5, 2],
      ]),
      (request, signal) => {
        if (!slow) return Promise.resolve(studyRun(request));
        return new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(Error('stopped'))),
        );
      },
    );
    const limits: number[] = [];
    h.ports.timer = {
      set: (run, ms) => {
        limits.push(ms);
        // Only the first evaluation runs out of time.
        if (slow) queueMicrotask(() => (run(), (slow = false)));
        return 0;
      },
      clear: () => {},
    };
    const end = await runDesignGenerations(h.ports, resume('R1'), live());
    expect(end.status).toBe('finished');
    expect(limits).toEqual([300_000, 300_000]);
    expect(h.now().generations[0]!.evaluations[0]).toMatchObject({
      status: 'budget-exceeded',
      reasons: ['time-limit'],
    });
    expect(rows(h.now())[1]).toEqual(['evaluated']);
    // The time limit used an evaluation; a resume tries that generation again.
    expect(evaluationsUsed(h.now())).toBe(2);
    await runDesignGenerations(h.ports, resume('R2'), live());
    expect(rows(h.now())[0]).toEqual(['budget-exceeded', 'evaluated']);
  });

  it('tries a Host failure once more as a new, counted attempt', async () => {
    let calls = 0;
    const h = host(recordOf([[4, 3, 2]]), async (request) => {
      if (!calls++) throw Error('worker-error');
      return studyRun(request);
    });
    await runDesignGenerations(h.ports, resume('R1'), live());
    expect(rows(h.now())).toEqual([['host-failed', 'evaluated']]);
    expect(h.now().generations[0]!.evaluations.map((e) => e.id)).toEqual(['E1', 'E2']);
    expect(evaluationsUsed(h.now())).toBe(2);
    // A Host that keeps failing is not tried a third time in one request.
    const down = host(recordOf([[4, 3, 2]]), async (request) => studyRun(request, 'host'));
    await runDesignGenerations(down.ports, resume('R1'), live());
    expect(rows(down.now())).toEqual([['host-failed', 'host-failed']]);
  });

  it('stops at the evaluation limit however often it is resumed', async () => {
    const h = host(
      recordOf(
        [
          [4, 3, 2],
          [6, 5, 2],
          [8, 6, 2],
        ],
        2,
      ),
    );
    const end = await runDesignGenerations(h.ports, resume('R1'), live());
    expect(end).toEqual({ status: 'evaluation-limit', attempted: ['G0', 'G1'] });
    expect(rows(h.now())).toEqual([['evaluated'], ['evaluated'], ['budget-exceeded']]);
    const saves = h.versions.length;
    for (const id of ['R2', 'R3'])
      expect((await runDesignGenerations(h.ports, resume(id), live())).status).toBe(
        'evaluation-limit',
      );
    expect(h.versions).toHaveLength(saves);
    expect(h.solved).toHaveLength(2);
    expect(evaluationsUsed(h.now())).toBe(2);
  });

  it('keeps a reference run as held and tells a failed solve from it', async () => {
    const kinds = ['reference', 'mesh'] as const;
    let i = 0;
    const h = host(
      recordOf([
        [4, 3, 2],
        [6, 5, 2],
      ]),
      async (request) => studyRun(request, kinds[i++]),
    );
    await runDesignGenerations(h.ports, resume('R1'), live());
    const [held, failed] = h.now().generations.map((g) => g.evaluations[0]!);
    expect(held).toMatchObject({ status: 'held', verdict: 'hold' });
    expect(held!.run?.status).toBe('reference');
    expect(held!.measures['max-displacement'].value).toBe(0.3);
    expect(failed).toMatchObject({ status: 'solve-failed', reasons: ['mesh'], verdict: 'error' });
    expect(failed!.run).toBeUndefined();
  });

  it('does not keep a result solved on another kernel build than the inspected shape', async () => {
    const h = host(recordOf([[4, 3, 2]]), async (request) => ({
      ...studyRun(request),
      builds: { kernel: 'other', mesher: 'mesher', solver: 'solver' },
    }));
    await runDesignGenerations(h.ports, resume('R1'), live());
    expect(h.now().generations[0]!.evaluations[0]).toMatchObject({
      status: 'solve-failed',
      reasons: ['kernel-build-changed'],
    });
  });

  it('refuses a record that is not confirmed', async () => {
    const h = host(structuredClone(fixture.record));
    expect(await runDesignGenerations(h.ports, resume('R1'), live())).toEqual({
      status: 'refused',
      reason: 'unconfirmed',
      attempted: [],
    });
    expect(h.versions).toHaveLength(1);
  });

  it('adds a generation whose shape the kernel did not make as rejected', async () => {
    const record = confirmDesignRequirement(structuredClone(fixture.record), 'user', at);
    expect(nextGenerationId(record)).toBe('G0');
    const failed = { status: 'failed' } as unknown as CadEvaluation;
    const next = await addInspectedGeneration(
      record,
      resolvedDesignInputs(record, base, volumes),
      { kernelBuild: 'kernel', shape: async () => ({ evaluation: failed, topology: undefined }) },
      { id: 'G0', parent: null, origin: 'initial', values: [4, 3, 2] },
      volumes,
    );
    expect(parseDesignRecord(structuredClone(next)).issues).toEqual([]);
    expect(next.generations[0]!.geometry).toMatchObject({
      status: 'rejected',
      reasons: ['kernel-failed'],
      volumeMm3: null,
    });
    expect(nextGenerationId(next)).toBe('G1');
  });

  it('tells a record that changed while a slow step ran, and solves the record’s own study', async () => {
    const record = confirmDesignRequirement(structuredClone(fixture.record), 'user', at);
    // Read again from storage it is another object with the same content.
    expect(sameDesignRecord(structuredClone(record), record)).toBe(true);
    expect(sameDesignRecord(undefined, record)).toBe(false);
    const edited = structuredClone(record);
    edited.requirement.confirmation = null;
    expect(sameDesignRecord(edited, record)).toBe(false);
    // The candidate names the study of the record's base, not whichever study is on screen.
    let stored = recordOf([[4, 3, 2]]);
    const asked: string[] = [];
    await runDesignGenerations(
      {
        read: () => ({ record: stored, resolved: resolvedDesignInputs(stored, base, volumes) }),
        save: async (next) => ((stored = next), true),
        solve: async (request) => {
          asked.push(request.studyId);
          throw Error('candidate-geometry');
        },
        id: () => `E${asked.length}`,
        now: () => at,
      },
      { requestId: 'R1', mode: 'resume' },
      new AbortController().signal,
    );
    expect(asked).toEqual([stored.base.studyId]);
  });

  it('keeps a Worker that cannot make an inspected shape again as a failed analysis, and goes on', async () => {
    let calls = 0;
    const h = host(
      recordOf([
        [4, 3, 2],
        [6, 5, 2],
      ]),
      async (request) => {
        if (!calls++) throw Error('candidate-geometry');
        return studyRun(request);
      },
    );
    const end = await runDesignGenerations(h.ports, resume('R1'), live());
    expect(end).toEqual({ status: 'finished', attempted: ['G0', 'G1'] });
    // Saved (every save is parsed by the host above) and read back as it is.
    const reloaded = parseDesignRecord(JSON.parse(JSON.stringify(h.now())));
    expect(reloaded.issues).toEqual([]);
    const [g0, g1] = reloaded.record!.generations;
    expect(g0!.geometry.status).toBe('ok');
    expect(g0!.evaluations.at(-1)).toMatchObject({
      status: 'solve-failed',
      verdict: 'error',
      reasons: ['candidate-geometry'],
    });
    expect(g1!.evaluations.at(-1)!.status).toBe('evaluated');
    // Nothing is left as started, and nothing is asked again.
    expect(rows(h.now()).flat()).not.toContain('started');
    expect((await runDesignGenerations(h.ports, resume('R2'), live())).attempted).toEqual([]);
  });

  it('checks a mass against the volume the Host measured, not the one the record says', async () => {
    const { record, resolved } = designRecordFixtures({ solved: true });
    // What this Host's kernel measured for each shape, kept outside the record.
    const measured = designVolumes();
    for (const g of record.generations)
      if (g.cadContentHash !== null && g.geometry.kernelBuild)
        measured.set(
          g.cadContentHash,
          g.geometry.kernelBuild,
          resolved.volumeOf(g.cadContentHash)!,
        );
    const inputs = (r: DesignRecord, volumes = measured) =>
      resolvedDesignInputs(r, resolved.base, volumes);
    expect(adoptableGeneration(record, inputs(record), 'G2')).toMatchObject({ ok: true });
    // A record whose G2 claims half the volume and half the mass still parses...
    const light = structuredClone(record);
    const g2 = light.generations.find((g) => g.id === 'G2')!;
    g2.geometry.volumeMm3! /= 2;
    for (const e of g2.evaluations) if (e.measures.mass.value !== null) e.measures.mass.value /= 2;
    expect(parseDesignRecord(structuredClone(light)).issues).toEqual([]);
    // ...and is refused, as with inputs made independently of it.
    expect(adoptableGeneration(light, resolved, 'G2')).toEqual({ ok: false, reason: 'volume' });
    expect(adoptableGeneration(light, inputs(light), 'G2')).toEqual({
      ok: false,
      reason: 'volume',
    });
    expect(recommendDesign(light, inputs(light))).not.toMatchObject({ generationId: 'G2' });
    // After a reload nothing is measured yet: no generation can be adopted until it is.
    expect(adoptableGeneration(record, inputs(record, designVolumes()), 'G2')).toEqual({
      ok: false,
      reason: 'volume-unverified',
    });
    // A volume measured with another kernel build than the record names does not count.
    const other = designVolumes();
    other.set(g2.cadContentHash!, 'another-build', resolved.volumeOf(g2.cadContentHash!)!);
    expect(inputs(record, other).volumeOf(g2.cadContentHash!)).toBeUndefined();
  });

  it('begins nothing when the analysis at hand is not the record’s base any more', async () => {
    // The mesh size was edited after the generation was made: its candidate cannot be made.
    const edited = structuredClone(base);
    edited.analysis.mesh.size += 1;
    let stored = recordOf([[4, 3, 2]]);
    const saved: DesignRecord[] = [];
    const end = await runDesignGenerations(
      {
        read: () => ({ record: stored, resolved: resolvedDesignInputs(stored, edited, volumes) }),
        save: async (next) => (saved.push(next), (stored = next), true),
        solve: async () => {
          throw Error('not reached');
        },
        id: () => 'E1',
        now: () => at,
      },
      resume('R1'),
      live(),
    );
    expect(end).toMatchObject({ status: 'refused', reason: 'base', attempted: [] });
    // No attempt was reserved: the evaluation budget is untouched.
    expect(saved).toEqual([]);
    expect(evaluationsUsed(stored)).toBe(0);
  });
});
