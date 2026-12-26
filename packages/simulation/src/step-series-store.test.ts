import { expect, test } from 'vitest';
import { optimizationFixture } from '@editor-platform/simulation-core';
import { stepLoadCases } from './load-cases';
import { stepControlInput, type Allowables } from './independent';
import { resultStore } from './result-archive';
import { fakeCache } from './result-cache.fixture';
import { pairedDifference } from './result-inspection';
import solved from './step-series.fixture.json';
import {
  compareStepSeries,
  solveStepSeries,
  stepSeriesFrames,
  stepSeriesGrid,
  type SeriesShape,
  forLoadCase,
  type StepAnswer,
  type StepSeriesAnswers,
  type StepVariant,
} from './step-series';
import {
  seriesStageCount,
  solverVersions,
  stepSeriesStore,
  stepSeriesStoreOptions,
} from './step-series-store';
import { refine } from './surface-page';
import { stepSurface } from './step-surface';

const data = solved as unknown as StepSeriesAnswers;
const tension = (all: StepSeriesAnswers) => forLoadCase(all, stepLoadCases[0]);
const { doc } = optimizationFixture();
const study = doc.studies[0]!;
const strength: Allowables = {
  yieldMPa: 275,
  tensileMPa: 340,
  required: 2.5,
  source: 'synthetic',
  conditions: '20 C, static',
  applicable: true,
};
const answer = {
  cad: { cadquery: '2.8.0' },
  solver: { ngsolve: '6.2.2608', gmsh: '4.15.1' },
  programs: 'p',
  model: 'm',
};
const versions = solverVersions(answer);
const makeEditor = () => ({
  builds: { kernel: 'STEP sha256:base', solver: 'NGSolve 6.2.2608', mesher: 'Gmsh 4.15.1' },
  material: { youngsModulus: 196000, poissonsRatio: 0.3 },
  loads: [{ kind: 'force', force: [620, 0, 0] }],
  constraints: [{ kind: 'fixed' }],
  levels: [
    {
      settings: { size: 2.5 },
      boundaryAudit: { placement: { rotation: [0, 0, 0, 1], translation: [0, 0, 0] } },
    },
  ],
});
type Editor = Parameters<typeof solveStepSeries>[1];
const editor = makeEditor() as unknown as Editor;
const input = stepControlInput(editor);
const series = (shape: SeriesShape) =>
  shape === 'reference' ? data.reference : data.variants.find((v) => v.variant === shape)!.series;

/** A skin of `count` faces as the solver answers it: six samples a face, every load on them. */
const count = 600;
const samples = (each: number, scale = 1) =>
  Array.from({ length: each * count }, (_, i) => i * scale);
const skin = (scale = 1) => ({
  sampleMap: 'a'.repeat(64),
  nodes: samples(18),
  owners: samples(1),
  cases: Object.fromEntries(
    stepLoadCases.map(({ id }, i) => [
      id,
      {
        displacement: samples(18, 1e-6 * scale * (i + 1)),
        mises: samples(6, scale * (i + 1)),
        principal: samples(6, scale * (i + 1)),
      },
    ]),
  ),
});

/** The recorded answers, served as the service serves them, with every request counted. */
function service(stopAfter = Infinity) {
  const job = new AbortController();
  const asked: string[] = [];
  const post = async (path: string, body: unknown) => {
    const b = body as {
      variant: SeriesShape;
      hash: string;
      size: number;
      moved?: { balanced: boolean };
      displaySurface?: true;
    };
    if (path === 'variant') {
      asked.push('STEP ' + b.variant);
      const v = data.variants.find((x) => x.variant === b.variant)?.boundary;
      return {
        hash: series(b.variant).hash,
        bytes: 'step',
        boundMm: v?.limitMm ?? 0,
        correspondence: {
          within: true,
          upperMm: v?.upperMm ?? 0,
          correspondenceLowerMm: v?.lowerMm ?? 0,
        },
      };
    }
    if (!b.moved && asked.filter((a) => !a.startsWith('STEP')).length >= stopAfter) {
      job.abort();
      job.signal.throwIfAborted();
    }
    const shape = (['reference', 'shrink30', 'balanced'] as const).find(
      (s) => series(s).hash === b.hash,
    )!;
    const { trials, ...own } = structuredClone(
      series(shape).rows[stepSeriesGrid.findIndex((g) => g.size === b.size)]!,
    );
    // A moved shape belongs to the stage of the reference, which was counted already.
    if (!b.moved) asked.push(shape + ' ' + b.size);
    const row = b.moved ? trials!.find((t) => t.balanced === b.moved!.balanced)! : own;
    if (b.displaySurface) row.skin = skin(b.moved ? 2 : 1);
    return row;
  };
  return { job, asked, post };
}
const store = (cache = fakeCache()) =>
  Object.assign(stepSeriesStore(doc, study.id, resultStore(stepSeriesStoreOptions, cache.open)), {
    cache,
  });
async function run(s: ReturnType<typeof store>, from = service()) {
  const kept = await s.load(input, versions);
  const failed: string[] = [];
  const stages = s.stages(input, versions, kept, (r) => failed.push(r));
  const result = await solveStepSeries(from.post, editor, from.job.signal, () => {}, stages);
  return { result, failed };
}

test('kept stages give the same comparison again without a single request', async () => {
  const s = store();
  const first = service();
  const { result, failed } = await run(s, first);
  expect(failed).toEqual([]);
  expect(first.asked).toHaveLength(3 + seriesStageCount);
  const again = service();
  const restored = (await run(s, again)).result;
  expect(again.asked).toEqual([]);
  expect(restored).toEqual(result);
  const judged = compareStepSeries(doc, study.id, tension(restored), strength);
  expect(judged).toEqual(compareStepSeries(doc, study.id, tension(data), strength));
  // Rows are kept without their skins; the verdict is not kept at all.
  expect(JSON.stringify(restored)).not.toContain('skin');
  const cracked = { ...strength, cracked: true };
  expect(
    compareStepSeries(doc, study.id, tension(restored), cracked).variants[1]!.independent.yield
      .result,
  ).toBe('判定保留');
});

test('an interrupted run goes on after its last finished stage and ends the same', async () => {
  const whole = (await run(store())).result;
  const s = store();
  const cut = service(6);
  await expect(run(s, cut)).rejects.toThrow();
  expect((await s.load(input, versions)).rows.size).toBe(6);
  const rest = service();
  expect((await run(s, rest)).result).toEqual(whole);
  expect(rest.asked).toEqual([
    'shrink30 1.6',
    'shrink30 1.28',
    'STEP balanced',
    ...stepSeriesGrid.map((g) => 'balanced ' + g.size),
  ]);
});

test('starting over solves every stage and makes every STEP again', async () => {
  const s = store();
  const first = service();
  const { result } = await run(s, first);
  await s.clear();
  expect(s.cache.held.size).toBe(0);
  const again = service();
  expect((await run(s, again)).result).toEqual(result);
  expect(again.asked).toEqual(first.asked);
  expect(again.asked.filter((a) => a.startsWith('STEP'))).toHaveLength(3);
});

test('a stop while the skins are written leaves nothing of that stage', async () => {
  const cache = fakeCache();
  const from = service();
  const s = store({
    ...cache,
    open: async () => {
      const inner = await cache.open();
      return {
        ...inner,
        put: async (key, response) => {
          await inner.put(key, response);
          if (/\/3\/own\/\w+\/0$/.test(String(key))) from.job.abort();
        },
      };
    },
  });
  await expect(run(s, from)).rejects.toThrow();
  const keys = [...s.cache.held.keys()].map((k) => k.split('/').slice(3).join('/'));
  expect(keys).toEqual(['reference', 'reference/0', 'reference/1', 'reference/2']);
});

test('names every change that makes kept stages unusable', async () => {
  const s = store();
  await run(s);
  const changed = async (edit: (e: ReturnType<typeof makeEditor>) => void, now = versions) => {
    const e = makeEditor();
    edit(e);
    const kept = await s.load(stepControlInput(e as unknown as Editor), now);
    expect(kept.found).toBe(seriesStageCount);
    expect(kept.rows.size).toBe(0);
    return kept.changed;
  };
  const same = () => {};
  expect(await changed((e) => (e.builds.kernel = 'STEP sha256:other'))).toEqual(['形状']);
  expect(await changed((e) => (e.material.youngsModulus = 200000))).toEqual(['材料']);
  expect(await changed((e) => (e.loads[0]!.force = [600, 0, 0]))).toEqual(['境界条件']);
  expect(
    await changed((e) => (e.levels[0]!.boundaryAudit.placement.translation = [1, 0, 0])),
  ).toEqual(['境界条件']);
  expect(await changed((e) => (e.levels[0]!.settings.size = 2))).toEqual(['メッシュ']);
  for (const now of [
    { ...answer, solver: { ...answer.solver, ngsolve: '6.3' } },
    { ...answer, cad: { cadquery: '3' } },
    { ...answer, programs: 'edited' },
    { ...answer, model: 'other' },
  ])
    expect(await changed(same, solverVersions(now))).toEqual(['解析器の版']);
  for (const missing of ['cad', 'solver', 'programs', 'model'])
    expect(() => solverVersions({ ...answer, [missing]: undefined })).toThrow('版');
  // Unchanged after all that: reading never drops what could still be used.
  expect((await s.load(input, versions)).rows.size).toBe(seriesStageCount);
});

test('a damaged stage is solved again and the others are not', async () => {
  const s = store();
  await run(s);
  const key = [...s.cache.held.keys()].find((k) => k.endsWith('/shrink30/2'))!;
  const { headers } = s.cache.held.get(key)!;
  s.cache.held.set(key, new Response('{}', { headers }));
  expect(await s.load(input, versions)).toMatchObject({ damaged: 1 });
  const again = service();
  await run(s, again);
  expect(again.asked).toEqual(['shrink30 1.6']);
});

test('the finest skins come back with their detail and the verdict of the tables', async () => {
  const s = store();
  const { result } = await run(s);
  const variant: StepVariant = 'shrink30';
  const base = result.reference.rows.at(-1)!;
  const moved = base.trials!.find((t) => !t.balanced)!;
  const own = result.variants[0]!.series.rows.at(-1)!;
  const read = async (shape: SeriesShape, name: 'own' | StepVariant, row: StepAnswer) =>
    (await s.skin(shape, name, row, 'tension'))!;
  const reference = await read('reference', 'own', base);
  const sensitivity = await read('reference', variant, moved);
  const independent = await read(variant, 'own', own);
  const frames = stepSeriesFrames(
    doc,
    study.id,
    tension(result),
    strength,
    variant,
    {
      reference: reference.source,
      sensitivity: sensitivity.source,
      independent: independent.source,
    },
    stepLoadCases[0],
  );
  expect(frames.map((f) => f.mesh)).toEqual([base.mesh, moved.mesh, own.mesh]);
  expect(frames[2]!.hold).toEqual(['変位の境界誤差超過']);
  expect(frames[2]!.heldModes).toEqual(['降伏', '脆性引張']);
  expect(frames[2]!.peaks['von-mises']!.value).toBe(own.cases[0]!.vm);
  // Values are subtracted only on the reference's own mesh.
  expect(pairedDifference(frames[0]!.source, frames[1]!.source, 'von-mises')).toBeDefined();
  expect(pairedDifference(frames[0]!.source, frames[2]!.source, 'von-mises')).toBeUndefined();

  const raw = (await independent.detail(1)) as {
    owners: number[];
    first: number;
    mesh: string;
  };
  const part = stepSurface(
    { ...raw, triangles: Array.from({ length: raw.owners.length * 6 }, (_, i) => i) },
    raw.mesh,
  )!;
  const fine = refine(independent.source, part, raw.first);
  expect(fine.nodes).toHaveLength((count * 3 + (count - 512) * 3) * 3);
  // A skin is never shown for another mesh.
  expect(await s.skin(variant, 'own', { ...own, mesh: '' }, 'tension')).toBeUndefined();
});

test('one kept skin shows every load, each with its own values and detail', async () => {
  const s = store();
  const { result } = await run(s);
  const own = result.variants[1]!.series.rows.at(-1)!;
  const seen = await Promise.all(
    stepLoadCases.map(async ({ id }) => (await s.skin('balanced', 'own', own, id))!),
  );
  const mises = (i: number) => seen[i]!.source.scalars[0]!.values;
  for (const [i, { source, detail }] of seen.entries()) {
    expect(source.nodes).toEqual(seen[0]!.source.nodes);
    expect(mises(i)[7]).toBe(mises(0)[7]! * (i + 1));
    const raw = (await detail(1)) as { owners: number[]; first: number; mises: number[] };
    expect([raw.first, raw.owners.length]).toEqual([512, count - 512]);
    // Corners and midpoints are put together again as the solver answered them.
    expect(raw.mises).toEqual(samples(6, i + 1).slice(512 * 6));
  }
  expect(await s.skin('balanced', 'own', own, 'torsion')).toBeUndefined();
  // One entry for the corners and one for each page, whatever the number of loads.
  const entries = [...s.cache.held.keys()].filter((k) => k.includes('/balanced/3/own'));
  expect(entries).toHaveLength(1 + 2);
});

test('compares two loads on the same mesh, sample by sample', async () => {
  const s = store();
  const { result } = await run(s);
  const own = result.variants[1]!.series.rows.at(-1)!;
  const [a, b] = await Promise.all(
    [stepLoadCases[0], stepLoadCases[3]].map(async (load) => {
      const independent = (await s.skin('balanced', 'own', own, load.id))!.source;
      const one = forLoadCase(result, load);
      return stepSeriesFrames(doc, study.id, one, strength, 'balanced', { independent }, load);
    }),
  );
  expect([a!.length, b!.length]).toEqual([1, 1]);
  expect(a![0]!.load).toBe('引張 620 N');
  expect(b![0]!.load).toBe('せん断 Y 620 N');
  expect(b![0]!.hold).toContain('変位の境界誤差超過');
  expect(b![0]!.conditions.find((c) => c.vector)!.vector).toEqual([0, 620, 0]);
  expect(pairedDifference(a![0]!.source, b![0]!.source, 'von-mises')).toBeDefined();
});

test('a device without room still finishes, says so and shows this run', async () => {
  const s = store(fakeCache(60000));
  const { result, failed } = await run(s);
  expect(failed).toContain('端末の保存容量が不足しています');
  expect(compareStepSeries(doc, study.id, tension(result), strength).variants).toHaveLength(2);
  const own = result.variants[1]!.series.rows.at(-1)!;
  expect((await s.skin('balanced', 'own', own, 'tension'))?.source.sampling?.frameId).toBe(
    own.mesh,
  );
  await s.clear();
  expect(s.cache.held.size).toBe(0);
  expect(await s.skin('balanced', 'own', own, 'tension')).toBeUndefined();
});

test('a run that cannot be kept still shows its finest skins', async () => {
  const shown = async (s: ReturnType<typeof store>, result: StepSeriesAnswers) => {
    const own = result.variants[0]!.series.rows.at(-1)!;
    const base = result.reference.rows.at(-1)!;
    const skins = [
      await s.skin('shrink30', 'own', own, 'tension'),
      await s.skin('reference', 'own', base, 'tension'),
      await s.skin('reference', 'shrink30', base.trials!.find((t) => !t.balanced)!, 'tension'),
    ];
    expect(skins[0]!.source.sampling!.frameId).toBe(own.mesh);
    for (const skin of skins) expect(skin?.detail).toBeDefined();
  };
  // The versions are unknown: the panel solves with nothing to keep.
  const unknown = store();
  const from = service();
  const solved = await solveStepSeries(
    from.post,
    editor,
    from.job.signal,
    () => {},
    unknown.unkept(),
  );
  expect(from.asked).toHaveLength(3 + seriesStageCount);
  expect(unknown.cache.held.size).toBe(0);
  await shown(unknown, solved);

  // The browser refuses its cache altogether.
  const refused = store({
    ...fakeCache(),
    open: () => Promise.reject(Error('保存先を開けません')),
  });
  const { result, failed } = await run(refused);
  expect(failed).toContain('保存先を開けません');
  await shown(refused, result);
});

test('skins another tab wrote for other inputs are never shown beside older rows', async () => {
  const cache = fakeCache();
  const [mine, other] = [store(cache), store(cache)];
  const { result } = await run(mine);
  const own = result.variants[0]!.series.rows.at(-1)!;
  const shown = (await mine.skin('shrink30', 'own', own, 'tension'))!;
  expect(await shown.detail(0)).toBeDefined();

  // The same analysis on the same meshes, with a softer material: every displacement doubles.
  const soft = service();
  await other.clear();
  const { result: later } = await run(other, {
    ...soft,
    post: async (path, body) => {
      const row = (await soft.post(path, body)) as StepAnswer;
      if (path !== 'audit') return row;
      const softer = (r: StepAnswer) => r.cases.forEach((c) => (c.disp *= 2));
      softer(row);
      row.trials?.forEach(softer);
      return row;
    },
  });
  const theirs = later.variants[0]!.series.rows.at(-1)!;
  expect(theirs.mesh).toBe(own.mesh);
  expect(await other.skin('shrink30', 'own', theirs, 'tension')).toBeDefined();
  expect(await mine.skin('shrink30', 'own', own, 'tension')).toBeUndefined();
  const base = result.reference.rows.at(-1)!;
  const moved = base.trials!.find((t) => !t.balanced)!;
  expect(await mine.skin('reference', 'shrink30', moved, 'tension')).toBeUndefined();
  // The detail of a skin already on the screen is not taken from the other tab's either.
  expect(await shown.detail(0)).toBeUndefined();
});

test('independent pair versions require the kernel and no installed model', () => {
  const pair = {
    cad: { ...answer.cad, 'cadquery-ocp': '7.8' },
    solver: answer.solver,
    programs: answer.programs,
  };
  expect(solverVersions(pair, 'pair').programs).toBe(pair.programs);
  expect(() => solverVersions(pair)).toThrow('版');
  for (const bad of [
    answer,
    { ...pair, model: 'm' },
    { ...pair, cad: answer.cad },
    { ...pair, programs: '' },
    { ...pair, solver: {} },
  ])
    expect(() => solverVersions(bad, 'pair')).toThrow('版');
});
