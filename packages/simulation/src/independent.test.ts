import { it, expect } from 'vitest';
import { optimizationFixture, runCheckNames } from '@editor-platform/simulation-core';
import {
  assemblyBinding,
  independentInputs,
  independentAssessment,
  stepControlInput,
} from './independent';
import type { StudyRun } from './run';

it('invalidates saved assembly conditions when only the active actions change', () => {
  const { doc } = optimizationFixture();
  const study = doc.studies[0]!;
  if (study.kind !== 'linear-static') throw Error();
  doc.loads.push({ ...doc.loads[0]!, id: 'other-load' });
  doc.constraints.push({ ...doc.constraints[0]!, id: 'other-support' });
  const saved = assemblyBinding(doc, study);
  expect(assemblyBinding(doc, structuredClone(study))).toBe(saved);
  expect(assemblyBinding(doc, { ...study, loadIds: ['other-load'] })).not.toBe(saved);
  expect(assemblyBinding(doc, { ...study, constraintIds: ['other-support'] })).not.toBe(saved);
});

it('preserves the edited study and tightens only loose convergence settings', () => {
  const { doc } = optimizationFixture();
  const study = doc.studies[0]!;
  study.convergence.levels = 2;
  study.convergence.tolerance = 0.01;
  doc.loads.push({ kind: 'gravity', acceleration: [1, 2, -9810], id: 'weight', name: 'weight' });
  study.loadIds.push('weight');
  const copy = independentInputs(doc, study.id);
  expect(copy.loads).toEqual(doc.loads);
  expect(copy.constraints).toEqual(doc.constraints);
  expect(copy.studies[0]!.loadIds).toEqual(study.loadIds);
  expect(copy.studies[0]!.convergence).toMatchObject({ levels: 3, tolerance: 0.01 });
  expect(study.convergence.levels).toBe(2);
  expect(() => independentInputs(doc, 'missing')).toThrow();
});

it('requires all checks on every mesh, unchanged boundary and convergence of both stresses', () => {
  const { doc } = optimizationFixture();
  const study = doc.studies[0]!;
  if (study.kind !== 'linear-static') throw Error();
  study.convergence.levels = 3;
  const run = {
    studyId: study.id,
    status: { status: 'verified' },
    levels: [4, 2, 1].map((h, i) => ({
      elements: i + 2,
      nodes: i + 8,
      settings: { facetToleranceMm: 0 },
      trace: [0, 0, 0, h, 120, 0, 0],
      metrics: { 'max-von-mises': 100, 'max-displacement': 0.001 },
      boundaryAudit: { deviation: 0 },
      checks: runCheckNames.map((name) => ({ name, pass: true })),
    })),
  } as unknown as StudyRun;
  const result = (cracked = false) =>
    independentAssessment(doc, study, run, {
      cracked,
      yieldMPa: 300,
      tensileMPa: 480,
      required: 2,
      applicable: true,
      source: 'synthetic',
      conditions: '20 C',
    });
  expect(result(true).yield.factor).toBeUndefined();
  expect(result(true).brittle.factor).toBeUndefined();
  expect(result().yield.factor).toBe(3);
  expect(result().brittle.factor).toBe(4);
  const control = result();
  expect(() => stepControlInput(control)).toThrow(/基準STEP/);
  const placement = { rotation: [0, 0, 1, 0], translation: [1, -3, 8] };
  const positioned = structuredClone(control);
  positioned.levels.at(-1)!.boundaryAudit!.placement = placement;
  expect(stepControlInput(positioned)).toMatchObject({
    placement,
    loads: control.loads,
    actions: [
      { kind: 'fixed', faces: [[1, -13, 18, 400]] },
      { kind: 'force', faces: [[-59, -13, 18, 400]], value: [620, 0, 0] },
    ],
  });
  const fixedInput = result().input;
  expect(result().display.provenance).toBe('missing');
  run.displayInputHash = fixedInput;
  run.levels[2]!.boundaryAudit!.referenceHash = 'fine';
  run.displaySource = {
    origin: 'NGSolve',
    sampling: { location: 'element-side-p2', frameId: 'fine' },
    nodes: new Float64Array(3),
    triangles: new Uint32Array(),
    tets: new Uint32Array(),
    scalars: [],
  };
  expect(result().display.provenance).toBe('solver');
  for (const key of ['loadIds', 'constraintIds'] as const) {
    const before = study[key];
    study[key] = [];
    expect(result().display.provenance).toBe('missing');
    study[key] = before;
  }
  run.levels[2]!.boundaryAudit!.referenceHash = 'coarse';
  expect(result().display.provenance).toBe('missing');
  delete run.displaySource;
  delete run.displayInputHash;

  run.supportOverride = {
    kind: 'sin2-cylindrical-spring',
    localAxis: 'Z',
    peakNPerMm3: 50000,
  };
  expect(result().input).not.toBe(fixedInput);
  expect(result().supportOverride).toEqual(run.supportOverride);
  const fixed = doc.constraints[0]!;
  if (fixed.kind !== 'fixed') throw Error();
  fixed.targets.push(structuredClone(fixed.targets[0]!));
  study.convergence.tolerance = 0.02;
  run.levels[0]!.trace![4] = 122.42;
  expect(result().brittle.factor).toBeUndefined();
  run.levels[2]!.trace![4] = 0;
  expect(result().changes[1]).toBeNull();
  run.levels[2]!.trace![4] = 120;
  study.convergence.tolerance = 0.01;
  run.levels[0]!.trace![4] = 130;
  expect(result().brittle.factor).toBeUndefined();
  expect(result().holds).toContain('複数円筒面の分布ばね支持で連続2段の収束未確認');
  run.levels[0]!.trace![4] = 120;
  expect(result().brittle.factor).toBe(4);
  fixed.targets.pop();
  delete run.supportOverride;
  const first = run.levels[0]!;
  first.boundaryAudit!.deviation = 0.01;
  expect(result().yield.factor).toBeUndefined();
  first.boundaryAudit!.deviation = 0;
  run.levels[2]!.trace![4] = 140;
  expect(result().brittle.factor).toBeUndefined();
  run.levels[2]!.trace![4] = 120;
  doc.bodies = [{ bodyId: 'other', materialId: doc.materialId }];
  doc.bonds = [{ id: 'joint', name: 'joint', tolerance: 0.01, on: [], follower: [] }];
  expect(result().yield.factor).toBeUndefined();
  const domain = {
    bulk: { vm: 100, principal: 120, minimum: -100 },
    seam: { vm: 75, principal: 80, minimum: -1 },
  };
  const balanced = {
    owners: [0, 1],
    forceN: [
      [500, 0, 0],
      [-500, 0, 0],
    ],
    areaMm2: 64,
    tractionImbalanceN: 0,
    displacementJumpMm: 0,
    quadraturePoints: 42,
  };
  for (const level of run.levels)
    level.boundaryAudit!.joint = {
      peaks: [{ vm: 75, principal: 80, resultant: balanced }],
      domains: [domain, domain],
      hash: 'second',
      area: 64,
      nodes: 10,
      face: 2,
      vm: 75,
      principal: 80,
    };
  expect(result().joint?.yield.factor).toBe(4);
  expect(result().joint?.brittle.factor).toBe(6);
  const joint = run.levels[2]!.boundaryAudit!.joint!;
  const peak = joint.peaks![0]!;
  peak.resultant = {
    ...balanced,
    forceN: [
      [500, 0, 0],
      [500, 0, 0],
    ],
  };
  expect(result().joint?.yield.factor).toBeUndefined();
  peak.resultant = { ...balanced, displacementJumpMm: 1e-4 };
  expect(result().joint?.yield.factor).toBeUndefined();
  delete peak.resultant;
  expect(result().joint?.yield.factor).toBeUndefined();
  peak.resultant = balanced;
  run.levels[2]!.trace![5] = -100;
  expect(result().joint?.brittle.factor).toBe(6);
  run.levels[2]!.trace![5] = 0;
  joint.domains = [domain];
  expect(result().joint?.brittle.factor).toBeUndefined();
  joint.domains = [domain, domain];
  for (const k of ['vm', 'principal'] as const) {
    joint[k] += 5;
    expect(result().joint?.yield.factor).toBeUndefined();
    expect(result().brittle.factor).toBeUndefined();
    joint[k] -= 5;
  }
  joint.hash = 'stale';
  expect(result().joint?.brittle.factor).toBeUndefined();
  joint.hash = 'second';
  doc.bodies.push({ bodyId: 'third', materialId: doc.materialId });
  doc.bonds.push({ ...doc.bonds[0]!, id: 'other' });
  for (const l of run.levels) {
    const j = l.boundaryAudit!.joint!;
    j.domains = [domain, domain, domain];
    j.hashes = ['second', 'third'];
    j.peaks = [
      { vm: 75, principal: 80, resultant: balanced },
      { vm: 10, principal: 20, resultant: balanced },
    ];
  }
  expect(result().joint?.brittle.factor).toBe(6);
  joint.peaks![1]!.principal = 25;
  expect(result().joint?.brittle.factor).toBeUndefined();
  joint.peaks![1]!.principal = 20;
  doc.bodies[1]!.materialId = 'soft';
  expect(result().yield.factor).toBeUndefined();
  doc.materials.push({ ...doc.materials[0]!, id: 'soft', name: 'Soft' });
  for (const l of run.levels) {
    const stress = { vm: 75, principal: 80, minimum: -10 };
    const soft = { vm: 50, principal: 60, minimum: -5 };
    l.boundaryAudit!.joint!.domains = [
      { bulk: stress, seam: stress },
      { bulk: stress, seam: stress },
      { bulk: soft, seam: soft },
    ];
  }
  const mixed = (strength: number, cracked = false) =>
    independentAssessment(doc, study, run, {
      required: 2,
      source: 'test',
      conditions: 'test',
      applicable: true,
      yieldMPa: 300,
      tensileMPa: 480,
      others: {
        soft: {
          source: 'test',
          conditions: 'test',
          applicable: true,
          cracked,
          yieldMPa: strength,
          tensileMPa: 180,
        },
      },
    });
  expect(mixed(100).yield.factor).toBe(2);
  expect(mixed(100).brittle.factor).toBe(3);
  expect(mixed(99).yield.result).toBe('指定基準未達');
  expect(mixed(101).yield.result).toBe('指定基準内');
  expect(mixed(100, true).yield.factor).toBeUndefined();
  joint.domains![2]!.seam = { vm: 55, principal: 60, minimum: -5 };
  expect(mixed(100).yield.factor).toBeUndefined();
  doc.bodies[1]!.materialId = doc.materialId;
  first.checks.pop();
  expect(result().yield.factor).toBeUndefined();
});

it('pairs only matching meshes and blocks strength on displacement error or an invalid reference', () => {
  const { doc } = optimizationFixture();
  const study = doc.studies[0]!;
  if (study.kind !== 'linear-static') throw Error();
  study.convergence.levels = 3;
  study.convergence.tolerance = 0.02;
  const make = (limit: number, disp: number) =>
    ({
      studyId: study.id,
      status: { status: 'verified' },
      levels: [4, 2, 1].map((h, i) => ({
        elements: 10 + i,
        nodes: 14 + i,
        settings: { facetToleranceMm: limit },
        trace: [0, 0, 0, h, 120, 0, 0],
        metrics: { 'max-von-mises': 100, 'max-displacement': disp },
        boundaryAudit: {
          limit,
          deviation: limit * 0.99,
          referenceHash: limit + '-' + i,
          originalMesh: '0-' + i,
          volume: 100 - limit,
        },
        checks: runCheckNames.map((name) => ({ name, pass: true })),
      })),
    }) as unknown as StudyRun;
  const run = make(0, 1),
    small = make(0.1, 1.01);
  run.boundaryTrials = [
    { limit: 0.1, run: small },
    { limit: 0.3, run: make(0.3, 1.03) },
    { limit: 0.05, error: 'mesh failed' },
    { limit: 0.3, shear: true, run: make(0.3, 1.001) },
  ];
  const rows = () =>
    independentAssessment(doc, study, run, {
      yieldMPa: 275,
      tensileMPa: 340,
      required: 2.5,
      source: 'synthetic',
      conditions: '20 C',
      applicable: true,
    }).comparisons!;
  expect(rows()[0]!.assessment?.yield.factor).toBe(2.75);
  expect(rows()[1]!.assessment?.boundary?.pass).toEqual({
    vonMises: true,
    principal: true,
    displacement: false,
  });
  expect(rows()[1]!.assessment?.yield.factor).toBeUndefined();
  expect(rows()[1]!.assessment?.holds).toContain('変位の境界誤差超過');
  expect(rows()[3]!.assessment?.yield.factor).toBe(2.75);
  expect(rows()[2]!.error).toBe('mesh failed');
  small.levels[1]!.boundaryAudit!.originalMesh = 'stale';
  expect(rows()[0]!.assessment).toBeUndefined();
  run.levels[2]!.trace![4] = 160;
  expect(rows()[1]!.assessment).toBeUndefined();
});
