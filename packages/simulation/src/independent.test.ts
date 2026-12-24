import { it, expect } from 'vitest';
import { optimizationFixture, runCheckNames } from '@editor-platform/simulation-core';
import { independentInputs, independentAssessment } from './independent';
import type { StudyRun } from './run';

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
  const result = () =>
    independentAssessment(doc, study, run, {
      yieldMPa: 300,
      tensileMPa: 480,
      required: 2,
      applicable: true,
      source: 'synthetic',
      conditions: '20 C',
    });
  expect(result().yield.factor).toBe(3);
  expect(result().brittle.factor).toBe(4);
  const first = run.levels[0]!;
  first.boundaryAudit!.deviation = 0.01;
  expect(result().yield.factor).toBeUndefined();
  first.boundaryAudit!.deviation = 0;
  run.levels[2]!.trace![4] = 140;
  expect(result().brittle.factor).toBeUndefined();
  run.levels[2]!.trace![4] = 120;
  first.checks.pop();
  expect(result().yield.factor).toBeUndefined();
});
