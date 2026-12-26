import { expect, test } from 'vitest';
import { optimizationFixture } from '@editor-platform/simulation-core';
import { resultStore } from './result-archive';
import { fakeCache } from './result-cache.fixture';
import { stepLoadCases } from './load-cases';
import { stepControlInput } from './independent';
import { stepSeriesGrid, stepSeriesVariants, type SeriesShape } from './step-series';
import { solverVersions, stepSeriesStore, stepSeriesStoreOptions } from './step-series-store';
import {
  outward,
  solveWorkBounds,
  soundWorkBounds,
  widthPercent,
  workBoundsScope,
  workBoundsStage,
  type WorkBoundsAnswer,
} from './work-bounds';

const { doc } = optimizationFixture();
const mesh = stepSeriesGrid[workBoundsStage]!;
const editor = (modulus = 196000) =>
  ({
    builds: { kernel: 'STEP sha256:base', solver: 'NGSolve 6.2.2608', mesher: 'Gmsh 4.15.1' },
    material: { youngsModulus: modulus, poissonsRatio: 0.3 },
    loads: [{ kind: 'force', force: [620, 0, 0] }],
    constraints: [{ kind: 'fixed' }],
    levels: [
      {
        settings: { size: 2.5 },
        boundaryAudit: { placement: { rotation: [0, 0, 0, 1], translation: [0, 0, 0] } },
      },
    ],
  }) as unknown as Parameters<typeof solveWorkBounds>[1];
const versions = solverVersions({
  cad: { cadquery: '2.8.0' },
  solver: { ngsolve: '6.2.2608', gmsh: '4.15.1' },
  programs: 'p',
  model: 'm',
});

/** Bounds as the solver answers them; the works are those of the reference at 2.0 mm. */
const works = [
  [0.3745, 0.37465],
  [1.51192, 1.51306],
  [1.54211, 1.54342],
  [21.22109, 21.24628],
  [20.14086, 20.1621],
] as const;
const answer = (hash = 'sha256:reference'): WorkBoundsAnswer => ({
  hash,
  mesh: 'mesh',
  original: 'mesh',
  cadVolume: 5000,
  ...mesh,
  solver: '6.2.2608',
  mesher: '4.15.1',
  workBounds: {
    scope: workBoundsScope,
    volume: 4990,
    elements: 10702,
    unknowns: 200000,
    iterations: 70,
    guard: 1e-9,
    cases: stepLoadCases.map(({ id, force, moment }, i) => {
      const kind = force.some((x) => x) ? ('displacement' as const) : ('rotation' as const);
      const size = Math.hypot(...force, ...moment);
      const work = works[i]!;
      return {
        id,
        work,
        mean: { kind, bounds: [work[0] / size, work[1] / size] },
        residual: 1e-10,
        closure: 1e-9,
        rounding: 5e-13,
      };
    }),
  },
});

test('takes only the bounds that were asked for, with the scope this code knows', () => {
  const sound = (edit: (a: WorkBoundsAnswer) => void) => {
    const a = structuredClone(answer());
    edit(a);
    return soundWorkBounds(a, 'sha256:reference', mesh);
  };
  type Writable = { -readonly [K in keyof WorkBoundsAnswer['workBounds']]: unknown };
  const set = (values: Partial<Writable>) => (a: WorkBoundsAnswer) =>
    void Object.assign(a.workBounds, values);
  const one = (values: object) => (a: WorkBoundsAnswer) =>
    void Object.assign(a.workBounds.cases[3]!, values);
  expect(sound(() => {})).toBe(true);
  const refused = [
    (a: WorkBoundsAnswer) => (a.hash = 'sha256:other'),
    (a: WorkBoundsAnswer) => (a.size = 2.5),
    (a: WorkBoundsAnswer) => (a.mesh = ''),
    // A solver that claims more, or less, is not the one the screen describes.
    set({ scope: { ...workBoundsScope, geometry: 'curved' } }),
    set({ scope: { ...workBoundsScope, excluded: ['shape'] } }),
    set({ scope: undefined }),
    set({ cases: answer().workBounds.cases.slice(1) }),
    set({ cases: [...answer().workBounds.cases].reverse() }),
    one({ work: [21.3, 21.2] }),
    one({ work: [NaN, 21.2] }),
    one({ mean: null }),
    one({ mean: { kind: 'rotation', bounds: [21.22109 / 620, 21.24628 / 620] } }),
    // The mean has to be this work over this load.
    one({ mean: { kind: 'displacement', bounds: [0.03, 0.04] } }),
    // Rounding that the guard does not cover ten times over.
    one({ rounding: 2e-10 }),
    one({ closure: undefined }),
  ];
  for (const [i, edit] of refused.entries()) expect(sound(edit), String(i)).toBe(false);
  expect(soundWorkBounds(undefined as unknown as WorkBoundsAnswer, '', mesh)).toBe(false);
});

test('a force and a moment together have a work and no mean', () => {
  const { force } = stepLoadCases[0];
  const loads = [{ id: 'mixed', label: '', force, moment: [0, 6200, 0] as const }];
  const a = answer();
  const [first] = a.workBounds.cases;
  const mixed = (mean: typeof first.mean) => ({
    ...a,
    workBounds: { ...a.workBounds, cases: [{ ...first!, id: 'mixed', mean }] },
  });
  expect(soundWorkBounds(mixed(null), a.hash, mesh, loads)).toBe(true);
  expect(soundWorkBounds(mixed(first!.mean), a.hash, mesh, loads)).toBe(false);
});

function service() {
  const asked: string[] = [];
  const post = async (path: string, body: unknown) => {
    const b = body as { variant: SeriesShape; hash: string; workBounds?: true };
    asked.push(path + ' ' + (b.variant ?? b.hash));
    if (path === 'variant')
      return { hash: 'sha256:' + b.variant, bytes: 'step', boundMm: 0, correspondence: {} };
    expect(b).toMatchObject({ workBounds: true, displacementOrder: 3, ...mesh });
    return answer(b.hash);
  };
  return { asked, post };
}
const never = new AbortController().signal;

test('kept bounds come back without a request, and not for another material', async () => {
  const cache = fakeCache();
  const store = stepSeriesStore(doc, 'study', resultStore(stepSeriesStoreOptions, cache.open));
  const run = async (from: ReturnType<typeof service>, of = editor()) => {
    const input = stepControlInput(of);
    const kept = await store.load(input, versions);
    const stages = store.stages(input, versions, kept, (reason) => {
      throw Error(reason);
    });
    return { kept, report: await solveWorkBounds(from.post, of, never, () => {}, stages) };
  };
  const first = service();
  const { report } = await run(first);
  const shapes = ['reference', ...Object.keys(stepSeriesVariants)];
  expect(first.asked).toEqual(shapes.flatMap((s) => ['variant ' + s, 'audit sha256:' + s]));
  const again = service();
  const restored = await run(again);
  expect(again.asked).toEqual([]);
  expect(restored.report).toEqual(report);
  // Bounds are no stage of the series: they neither count as one nor stand in for one.
  expect(restored.kept).toMatchObject({ found: 0, rows: new Map() });
  const other = service();
  await run(other, editor(200000));
  expect(other.asked.filter((a) => a.startsWith('audit'))).toHaveLength(3);
});

test('the saved form says what the bounds hold for and that no judgement uses them', async () => {
  const report = await solveWorkBounds(service().post, editor(), never, () => {});
  const saved = JSON.parse(JSON.stringify(report));
  expect(saved).toMatchObject({
    schema: 'step-work-bounds@1',
    usedInJudgement: false,
    scope: {
      geometry: 'straight-tetrahedra',
      excluded: ['shape', 'maximum-displacement', 'maximum-stress', 'safety-factor'],
    },
  });
  expect(saved.shapes).toHaveLength(3);
  expect(saved.shapes[0].cases[0]).toMatchObject({ residual: 1e-10, rounding: 5e-13 });
});

test('refuses an answer that is not sound instead of showing it', async () => {
  const { post } = service();
  const wrong = async (path: string, body: unknown) =>
    path === 'variant' ? post(path, body) : answer('sha256:other');
  await expect(solveWorkBounds(wrong, editor(), never, () => {})).rejects.toThrow('上下限の応答');
});

test('shown digits only ever widen a range', () => {
  expect(outward([0.03422756, 0.03426819])).toEqual(['0.0342275', '0.0342682']);
  expect(outward([2.4385801e-4, 2.4404199e-4])).toEqual(['0.000243858', '0.000244042']);
  expect(outward([21.2210901, 21.2462801])).toEqual(['21.2210', '21.2463']);
  expect(outward([1234567.2, 1234567.8])).toEqual(['1.23456e+6', '1.23457e+6']);
  expect(widthPercent([1, 1.0011801])).toBe('0.119');
});
