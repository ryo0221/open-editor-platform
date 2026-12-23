import { it, expect } from 'vitest';
import { EditorSession } from '@editor-platform/editor-core';
import {
  CadCoordinator,
  cadContentHash,
  fixtureKernel,
  f12Holes,
  type CadEvaluation,
} from '@editor-platform/cad-core';
import {
  simulationFixture,
  createOptimizationArtifact,
  convergenceLevelSettings,
  simulationContentHash,
  simulationInputHash,
  runCheckNames,
  optimizationCandidate,
  optimizeCad,
  prepareOptimization,
  bestOptimizationPoint,
  reconstructMaterial,
  simulationTargets,
  type OptimizationRequest,
  type OptimizationPlan,
  type SimulationRunRecord,
} from './index';

function fixture(binary = false) {
  const { cad: plate, doc } = simulationFixture();
  const cad = binary ? f12Holes() : plate;
  if (binary) {
    doc.source.bodyId = 'part';
    for (const { target } of simulationTargets(doc))
      target.ref.featureId = cad.bodies.find((b) => b.id === 'part')!.resultFeatureId;
  }
  doc.source.contentHash = cadContentHash(cad);
  const base = {
    cad,
    analysis: doc,
    designMesh: { contentHash: 'mesh', elements: 4 },
    analysisId: 'model',
    analysisVersion: 'v2',
  };
  const plan: OptimizationPlan = {
    schemaVersion: 1,
    cad: { ...doc.source },
    analysis: { artifactId: 'model', versionId: 'v2', contentHash: simulationContentHash(doc) },
    studyId: doc.studies[0].id,
    minimize: 'max-displacement',
    limits: [{ metric: 'max-von-mises', max: 20 }],
    search: binary
      ? {
          kind: 'binary',
          featureId: 'holes',
          meshHash: 'mesh',
          elements: 4,
          remove: 1,
          regions: [
            { toolId: 'a', elements: [0] },
            { toolId: 'b', elements: [1] },
          ],
        }
      : {
          kind: 'pattern',
          seed: 42,
          samples: 3,
          rounds: 2,
          variables: [
            { parameterId: 'W', unit: 'mm', min: 70, max: 100 },
            { parameterId: 'T', unit: 'mm', min: 4, max: 8 },
          ],
        },
  };
  return { base, plan };
}
function success(r: OptimizationRequest) {
  const run: SimulationRunRecord = {
    id: 'result',
    studyId: r.studyId,
    status: 'verified',
    reasons: [],
    inputs: {
      simulationHash: simulationInputHash(r.analysis),
      cadContentHash: r.contentHash,
      kernelBuild: 'k',
      mesherBuild: 'm',
      solverBuild: 's',
    },
    checks: runCheckNames.map((name) => ({ name, pass: true, detail: 'ok' })),
    levels: convergenceLevelSettings(r.analysis.mesh, 3).map(({ size }) => ({
      size,
      nodes: 100,
      elements: 200,
      metrics: { 'max-displacement': r.values[0] + 1, 'max-von-mises': 12, 'reaction-force': 500 },
    })),
  };
  return { status: 'success' as const, run };
}
it('replays a seeded study and accepts two dimensions in one undo step', async () => {
  const { base, plan } = fixture();
  const run = () => optimizeCad(plan, base, async (batch) => batch.map(success));
  const result = await run();
  expect(await run()).toEqual(result);
  const artifact = await createOptimizationArtifact('Plate', null, result, base);
  expect(artifact.versions[0].content).toEqual(result);
  const best = bestOptimizationPoint(result)!;
  expect(best.values[0]).toBe(70);
  expect(optimizationCandidate(plan, base, best.values).contentHash).toBe(best.contentHash);
  const session = new EditorSession(base.cad);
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
  const index = result.points.indexOf(best);
  const prepared = await prepareOptimization(result, index, base, coordinator);
  if (prepared.status !== 'ready') throw Error(prepared.status);
  coordinator.apply(prepared.ticket);
  expect(cadContentHash(session.content)).toBe(best.contentHash);
  await coordinator.undo();
  expect(session.content).toEqual(base.cad);
  best.contentHash = 'tampered';
  await expect(prepareOptimization(result, index, base, coordinator)).rejects.toThrow(
    'optimization-point',
  );
});
it('rejects reference, mismapped and unconverged results even with a verified label', async () => {
  const { base, plan } = fixture();
  const result = await optimizeCad(plan, base, async (batch) => {
    const replies = batch.map(success);
    replies[0].run.status = 'reference';
    replies[1].run.checks[0].pass = false;
    replies[2].run.levels[2].metrics['max-von-mises'] = 18;
    return replies;
  });
  expect(result.points.map((p) => p.status)).toEqual(['unavailable', 'unavailable', 'unavailable']);
  expect(bestOptimizationPoint(result)).toBeUndefined();
});
it('keeps Host outcomes separate and stops after cancellation', async () => {
  const { base, plan } = fixture();
  const result = await optimizeCad(plan, base, async () => [
    { status: 'retryable' },
    { status: 'infeasible' },
    { status: 'cancelled' },
  ]);
  expect(result.points.map((p) => p.status)).toEqual(['retryable', 'infeasible', 'cancelled']);
});
it('reconstructs binary regions as CAD cuts and rejects overlapping regions', async () => {
  const { base, plan } = fixture(true);
  const result = await optimizeCad(plan, base, async (batch) => batch.map(success));
  expect(result.points.map((p) => p.status)).toEqual(['success', 'success']);
  const best = bestOptimizationPoint(result)!;
  const { cad } = optimizationCandidate(plan, base, best.values);
  expect(cad.features.find((f) => f.id === 'holes')?.inputFeatureIds).toEqual([
    'part-placement',
    'b-placement',
  ]);
  if (plan.search.kind === 'binary') plan.search.regions[1].elements = [0];
  await expect(optimizeCad(plan, base, async () => [])).rejects.toThrow('ambiguous-region');
});

it('drops Host metadata and refuses a different mesh, input hash or limit violation', async () => {
  const { base, plan } = fixture(true);
  const result = await optimizeCad({ ...plan, ...{ jobId: 'private' } }, base, async (batch) => {
    const replies = batch.map(success);
    replies[0].run.inputs.simulationHash = 'other';
    for (const level of replies[1].run.levels) level.metrics['max-von-mises'] = 30;
    return replies;
  });
  expect(result).not.toHaveProperty('jobId');
  expect(result.points.map((p) => p.status)).toEqual(['unavailable', 'success']);
  expect(bestOptimizationPoint(result)).toBeUndefined();
  base.designMesh.contentHash = 'changed';
  expect(() => optimizationCandidate(plan, base, [1, 0])).toThrow('unsupported-reconstruction');
});

it('projects a density field onto verified cuts and reports inaccessible voids', async () => {
  const { base, plan } = fixture(true);
  const study = await optimizeCad(plan, base, async (batch) => batch.map(success));
  const field = { meshHash: 'mesh', density: [0.1, 1, 1, 0.5], converged: true };
  const result = reconstructMaterial(study, base, field);
  expect(result.candidate.values).toEqual([1, 0]);
  expect(result.meanDensityError).toBeCloseTo(0.15);
  expect(() => reconstructMaterial(study, base, { ...field, converged: false })).toThrow(
    'topology-field',
  );
});
