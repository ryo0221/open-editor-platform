import { runCheckNames } from '@editor-platform/simulation-core';
import { resultDisplay } from './results';
import { expect, test } from 'vitest';
import { pickSample, coincident, sampleAt } from './sample-probe';
import { stepSurface } from './step-surface';
import { refine, ownerIndex, surfaceIdentity } from './surface-page';
import { interfaceEvents } from './history-geometry';
import { readStudy, encodeStudy } from './study-archive';
const nodes = [0, 0, 0, 2, 0, 0, 0, 2, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0];
const fine = {
  nodes,
  owners: [32],
  triangles: [0, 3, 5, 3, 1, 4, 5, 4, 2, 3, 4, 5],
  displacement: nodes,
  mises: [1, 2, 3, 4, 5, 6],
  principal: [2, 4, 6, 8, 10, 12],
};
const full = stepSurface(fine, 'mesh')!;
test('restore only matching element-side pages including curvature samples', () => {
  const coarse = stepSurface(
    {
      ...fine,
      nodes: nodes.slice(0, 9),
      displacement: nodes.slice(0, 9),
      mises: [1, 2, 3],
      principal: [2, 4, 6],
      triangles: [0, 1, 2],
      preview: { id: 'id', count: 1, stride: 512 },
    },
    'mesh',
  )!;
  const detail = refine(coarse, full, 0);
  expect(detail.nodes).toEqual(full.nodes);
  expect(detail.triangles).toEqual(full.triangles);
  expect(ownerIndex(detail, 5)).toBe(0);
  expect(() => refine(coarse, stepSurface({ ...fine, owners: [9] }, 'mesh')!, 0)).toThrow();
  expect(() => refine(coarse, stepSurface(fine, 'another')!, 0)).toThrow();
  expect(coarse.nodes).toHaveLength(9);
});
test('probe follows the picked triangle and original section across deformation', () => {
  expect(sampleAt(full, 3, 1)).toEqual([2, 0, 0]);
  expect(pickSample(full, 0, [2, 0, 0], 1)).toBe(3);
  expect(pickSample(full, 0, [2, 0, 0], 1, { axis: 0, offset: 0.2, reverse: false })).toBe(0);
  expect(coincident({ ...full, nodes: Float64Array.from([...nodes, ...nodes]) }, 2)).toEqual([
    2, 8,
  ]);
});
test('timeline separates missing contact, pressure, sliding and cohesive tension', () => {
  const rows = [1, -1, -2, 0, -2, 0, -2, 1, 1].map((p, i) => ({
    normalMPa: [p],
    slip: [i === 2],
    damage: [i >= 7 ? (i - 6) / 2 : 0],
    opening: [p < 0 ? 0 : 1],
    masterTriangles: [i === 3 ? -1 : 0],
    growthArea: 0,
  }));
  expect(interfaceEvents(rows).map((e) => [e.index, e.label])).toEqual([
    [1, '初回押付け'],
    [2, '滑り開始'],
    [3, '対応喪失'],
    [4, '対応復帰・圧縮再確認'],
    [5, '離間'],
    [6, '再接触'],
    [7, '損傷開始'],
    [8, '損傷進展'],
    [8, '完全損傷'],
  ]);
});
test('archive checks integrity, binding, solver and mesh before restoring typed buffers', async () => {
  const entry = {
    binding: 'shape+loads',
    values: {
      yieldMPa: 275,
      tensileMPa: 340,
      required: 2.5,
      applicable: false,
      conditions: 'static',
      source: 'test',
    },
    run: {
      status: { status: 'reference', reasons: ['test'], changes: {} },
      displayInputHash: 'input',
      studyId: 'static',
      builds: { kernel: 'STEP test', solver: 'NGSolve test', mesher: 'Gmsh test' },
      displaySource: full,
      levels: [
        {
          nodes: 6,
          elements: 1,
          settings: { size: 2, minSize: 1, grading: 1.5, order: 2, local: [] },
          checks: runCheckNames.map((name) => ({ name, pass: true, detail: 'test' })),
          trace: [0, 0, 0, 0, 1, 2, 3],
          metrics: { 'reaction-force': 620, 'max-von-mises': 6, 'max-displacement': 1 },
          boundaryAudit: {
            referenceHash: 'mesh',
            deviation: 0,
            principalPoint: [0, 0, 0],
            displacementPoint: [1, 1, 1],
          },
        },
      ],
    },
  };
  const encode = () => encodeStudy(entry as unknown as Parameters<typeof encodeStudy>[0]);
  const data = await encode();
  expect((await readStudy(data, entry.binding)).run.displaySource?.nodes).toEqual(full.nodes);
  await expect(readStudy(await encode(), 'changed')).rejects.toThrow('解析条件');
  await expect(
    readStudy(new Response('corrupt', { headers: data.headers }), entry.binding),
  ).rejects.toThrow('破損');
  const corrupt = async (run: unknown, values: unknown) => {
    const blob = await encodeStudy({ binding: entry.binding, run, values } as Parameters<
      typeof encodeStudy
    >[0]);
    await expect(readStudy(blob, entry.binding)).rejects.toThrow();
  };
  await corrupt(
    { builds: { kernel: 'STEP 1', solver: 'NGSolve 1' }, displaySource: {}, levels: [] },
    undefined,
  );
  await corrupt(entry.run, undefined);
  for (const missing of [
    'status',
    'studyId',
    'displayInputHash',
    'builds',
    'displaySource',
    'levels',
  ])
    await corrupt({ ...entry.run, [missing]: undefined }, entry.values);
  for (const change of [
    { checks: undefined },
    { checks: [] },
    { settings: undefined },
    { settings: {} },
    { trace: undefined },
    { trace: [0] },
    { trace: [0, 0, 0, 0, NaN, 0, 0] },
    { nodes: 0 },
  ]) {
    const broken = { ...entry.run, levels: [{ ...entry.run.levels[0], ...change }] };
    await corrupt(broken, entry.values);
    await corrupt({ ...entry.run, balancedTrial: broken }, entry.values);
    await corrupt({ ...entry.run, boundaryTrials: [{ limit: 0.3, run: broken }] }, entry.values);
  }
  for (const bad of [
    {},
    { ...full, sampling: {} },
    { ...full, nodes: Float64Array.of(NaN) },
    { ...full, scalars: [] },
    { ...full, triangles: Uint32Array.of(99, 99, 99) },
    { ...full, displacement: Float64Array.of(1) },
  ])
    await corrupt({ ...entry.run, displaySource: bad }, entry.values);
  await expect(
    readStudy(await encode(), entry.binding, { studyId: 'other', inputHash: 'input' }),
  ).rejects.toThrow('スタディ');
  entry.run.levels[0].boundaryAudit.referenceHash = 'new';
  await expect(readStudy(await encode(), entry.binding)).rejects.toThrow('メッシュ');
  entry.run.builds.solver = 'other';
  await expect(readStudy(await encode(), entry.binding)).rejects.toThrow('解析器');
});

test('visible reverse windings keep source face IDs after section clipping', () => {
  const display = resultDisplay(full, 'von-mises', 0, [1, 6], { axis: 0, offset: 0.5 });
  const triangles = display.mesh.indices.length / 3;
  const map = display.sourceFaces!;
  expect(map.length).toBe(triangles);
  expect(map.slice(0, triangles / 2)).toEqual(map.slice(triangles / 2));
});

test('recycled midpoint slots never inherit another face selection', () => {
  const page = (first: number) => ({
    ...full,
    sampling: {
      ...full.sampling!,
      owners: Array(7090).fill(7),
      preview: { id: 'job', first, count: 7090, stride: 512 },
    },
  });
  expect(surfaceIdentity(page(0), 21270)).not.toEqual(surfaceIdentity(page(512), 21270));
  expect(surfaceIdentity(page(0), 0)).toEqual(surfaceIdentity(page(512), 0));
});
