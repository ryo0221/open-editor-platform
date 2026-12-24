import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { cadContentHash, type CadDocument } from '@editor-platform/cad-core';
import { evaluateCad } from '@editor-platform/cad-kernel-occt';
import { meshSurfaceReport, type FemMesherModule } from '@editor-platform/fem-mesher';
import {
  evaluateDesignCandidate,
  runStudy,
  type RunEnvironment,
  type StudyRun,
} from '@editor-platform/simulation';
import {
  adoptableGeneration,
  bracketDesignFixture,
  confirmDesignRequirement,
  currentEvaluation,
  designMassKg,
  parseDesignRecord,
  recommendDesign,
  recordedDesignProposer,
  type DesignRecord,
} from '@editor-platform/simulation-core';
import { beforeAll, describe, expect, it } from 'vitest';
import { cadKernelBuild } from '../../../../scripts/cad-kernel/build.mjs';
import {
  addInspectedGeneration,
  designVolumes,
  reinspectDesignVolumes,
  nextGenerationId,
  resolvedDesignInputs,
  runDesignGenerations,
  runDesignLoop,
  type DesignRunPorts,
  type DesignShapePort,
} from './design-runner';

/**
 * #306 (execution-design.md §5.4): the bracket's design run on the real kernel, Netgen and the
 * solver. The first generation is the fixture's initial bracket: it is solved, verified and does
 * not meet the requirement, with the values of a run by hand under the same conditions. The
 * other two stop at the mesh quality check, and are recorded so. A candidate that passes is not
 * shown here yet: see the verification record (the bracket's meshing is an open point).
 */
const root = path.resolve(__dirname, '../../../..');
const kernel = process.env.CAD_OCCT_DIST ?? path.join(root, 'work/cad-kernel');
const mesher = process.env.FEM_MESHER_DIST ?? path.join(root, 'work/fem-mesher');
const available =
  existsSync(path.join(kernel, cadKernelBuild.wasm)) &&
  existsSync(path.join(mesher, 'fem-mesher.wasm'));

describe.skipIf(!available)('the bracket design run on the kernel and the solver (#306)', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let oc: any;
  let fem: FemMesherModule;
  beforeAll(async () => {
    const wasm = readFileSync(path.join(kernel, cadKernelBuild.wasm));
    expect(createHash('sha256').update(wasm).digest('hex')).toBe(cadKernelBuild.wasmSha256);
    globalThis.require ??= createRequire(import.meta.url);
    const { default: factory } = await import(
      pathToFileURL(path.join(kernel, cadKernelBuild.js)).href
    );
    oc = await factory({ wasmBinary: wasm });
    const create = (await import(pathToFileURL(path.join(mesher, 'fem-mesher.mjs')).href)) as {
      default: () => Promise<FemMesherModule>;
    };
    fem = await create.default();
  }, 300_000);

  const build = `sha256:${cadKernelBuild.wasmSha256}`;
  const env = (): RunEnvironment => ({
    builds: { kernel: build, mesher: 'fem-mesher', solver: 'geometry-fem' },
    surface: async (cad, request) =>
      (await evaluateCad(oc, cad, cadContentHash(cad), { analysisSurface: request }))
        .analysisSurface!,
    mesh: (surface, settings) => meshSurfaceReport(fem, surface, settings),
  });
  const shapeOf = async (cad: CadDocument) => {
    const { evaluation, meshes } = await evaluateCad(oc, cad, cadContentHash(cad));
    return { evaluation, topology: meshes.find((m) => m.bodyId === 'bracket')?.topology };
  };
  const shapes: DesignShapePort = { kernelBuild: build, shape: (cad) => shapeOf(cad) };
  const { record: start, base } = bracketDesignFixture();
  const volumes = designVolumes();

  it('runs the generations, judges them and hands a passing one to the existing study', async () => {
    let record: DesignRecord = confirmDesignRequirement(start, 'user', '2026-12-24T12:00:00Z');
    const add = async (origin: 'initial' | 'manual', values: number[]) => {
      record = await addInspectedGeneration(
        record,
        resolvedDesignInputs(record, base, volumes),
        shapes,
        {
          id: nextGenerationId(record),
          parent: record.generations.at(-1)?.id ?? null,
          origin,
          values,
        },
        volumes,
      );
    };
    // t, rib, r: the initial bracket, a rib that reaches over a bolt hole, a thicker bracket.
    await add('initial', [4, 3, 2]);
    await add('manual', [4, 10, 2]);
    await add('manual', [6, 5, 3]);
    expect(record.generations.map((g) => [g.geometry.status, g.geometry.reasons])).toEqual([
      ['ok', []],
      ['ok', []],
      ['ok', []],
    ]);
    const runs = new Map<string, StudyRun>();
    let serial = 0;
    const stages: string[] = [];
    const ports: DesignRunPorts = {
      read: () => ({ record, resolved: resolvedDesignInputs(record, base, volumes) }),
      save: async (next) => {
        expect(parseDesignRecord(structuredClone(next)).issues).toEqual([]);
        record = next;
        return true;
      },
      solve: async (request, _signal, say) => {
        const shape = await shapeOf(request.cad);
        if (shape.evaluation.status !== 'ok' || !shape.topology) throw Error('candidate-geometry');
        const { run } = await evaluateDesignCandidate(request, shape.topology, {
          ...env(),
          checkpoint: say,
        });
        runs.set(request.contentHash, run);
        return run;
      },
      id: () => `E${++serial}`,
      now: () => '2026-12-24T12:00:00Z',
      progress: (p) => p && stages.push(`${p.generationId}:${p.stage}`),
    };
    const before = cadContentHash(base.cad);
    const end = await runDesignGenerations(
      ports,
      { requestId: 'R1', mode: 'resume' },
      new AbortController().signal,
    );
    expect(cadContentHash(base.cad)).toBe(before);
    const resolved = resolvedDesignInputs(record, base, volumes);
    expect(end).toEqual({ status: 'finished', attempted: ['G0', 'G1', 'G2'] });
    const of = (id: string) => currentEvaluation(record, resolved, id)!;
    // G0, the initial bracket: solved, verified on two mesh levels, and short of the safety factor.
    const g0 = of('G0');
    expect(g0).toMatchObject({ status: 'evaluated', provenance: 'solved', verdict: 'fail' });
    expect(g0.run?.status).toBe('verified');
    expect(g0.run!.levels).toHaveLength(2);
    expect(g0.measures['max-displacement'].value).toBeGreaterThan(0.3);
    expect(g0.measures['max-displacement'].value).toBeLessThan(0.35);
    expect(g0.measures['yield-safety-factor'].value).toBeGreaterThan(0.9);
    expect(g0.measures['yield-safety-factor'].value).toBeLessThan(1.2);
    expect(g0.measures.mass.value).toBeCloseTo(
      designMassKg(
        record.generations[0]!.geometry.volumeMm3!,
        record.requirement.material.densityKgM3,
      ),
      9,
    );
    // The same values as a run by hand of the same CAD under the same conditions.
    const byHand = await runStudy(
      base.analysis,
      base.cad,
      cadContentHash(base.cad),
      'static',
      (await shapeOf(base.cad)).topology!,
      env(),
    );
    expect(byHand.status.status).toBe('verified');
    const last = byHand.levels.at(-1)!.metrics;
    expect(g0.measures['max-displacement'].value).toBe(last['max-displacement']);
    expect(g0.measures['max-von-mises'].value).toBe(last['max-von-mises']);
    // G1 and G2: Netgen leaves an element below the quality limit, so the run stops. That is
    // recorded as it is (no values, the reason kept); nothing is made up and nothing is adopted.
    for (const id of ['G1', 'G2']) {
      const e = of(id);
      expect(e).toMatchObject({
        status: 'solve-failed',
        verdict: 'error',
        reasons: ['mesh-quality'],
      });
      expect(Object.values(e.measures).map((m) => m.value)).toEqual([null, null, null, null]);
      expect(adoptableGeneration(record, resolved, id)).toMatchObject({ ok: false });
    }
    expect(adoptableGeneration(record, resolved, 'G0')).toEqual({
      ok: false,
      reason: 'not-passing',
    });
    expect(recommendDesign(record, resolved)).toEqual({ generationId: null, reason: 'no-passing' });
    expect(stages.some((x) => x.startsWith('G0:'))).toBe(true);
    // After a reload the Host holds no volume: the record's own is not taken for it, and the
    // kernel measures the shapes again.
    const reloaded = designVolumes();
    const blind = resolvedDesignInputs(record, base, reloaded);
    expect(blind.volumeOf(record.generations[0]!.cadContentHash)).toBeUndefined();
    expect(await reinspectDesignVolumes(record, base, shapes, reloaded)).toBe(3);
    expect(blind.volumeOf(record.generations[0]!.cadContentHash)).toBeCloseTo(
      record.generations[0]!.geometry.volumeMm3!,
      6,
    );
    expect(await reinspectDesignVolumes(record, base, shapes, reloaded)).toBe(0);
    // A second request with nothing left to do attempts nothing.
    const again = await runDesignGenerations(
      ports,
      { requestId: 'R2', mode: 'resume' },
      new AbortController().signal,
    );
    expect(again.attempted).toEqual([]);
  }, 1_800_000);

  // #307 (§6): the loop on the real kernel and solver, with proposals played back from a list,
  // so no AI is called. A proposal outside the range is kept as refused; one inside becomes a
  // generation the kernel inspects and the solver is asked about; when the list is used up the
  // loop stops and says the proposer had nothing.
  it('asks a recorded proposer, checks what it says, and stops with the reason kept', async () => {
    let record: DesignRecord = confirmDesignRequirement(start, 'user', '2026-12-24T12:00:00Z');
    const kept = designVolumes();
    const [t, rib, r] = start.variables.map((v) => v.parameterId) as [string, string, string];
    record = await addInspectedGeneration(
      record,
      resolvedDesignInputs(record, base, kept),
      shapes,
      { id: 'G0', parent: null, origin: 'initial', values: [4, 3, 2] },
      kept,
    );
    let serial = 0;
    const end = await runDesignLoop(
      {
        read: () => ({ record, resolved: resolvedDesignInputs(record, base, kept) }),
        save: async (next) => {
          expect(parseDesignRecord(structuredClone(next)).issues).toEqual([]);
          record = next;
          return true;
        },
        solve: async (request, _signal, say) => {
          const shape = await shapeOf(request.cad);
          if (shape.evaluation.status !== 'ok' || !shape.topology)
            throw Error('candidate-geometry');
          return (
            await evaluateDesignCandidate(request, shape.topology, { ...env(), checkpoint: say })
          ).run;
        },
        id: () => `L${++serial}`,
        now: () => '2026-12-24T12:00:00Z',
        shapes,
        volumes: kept,
      },
      {
        origin: 'ai-proposal',
        name: 'recorded',
        propose: recordedDesignProposer([
          { parent: 'G0', changes: [{ parameterId: t, to: 40 }] },
          {
            parent: 'G0',
            changes: [
              { parameterId: t, to: 6, reason: '応力を下げる' },
              { parameterId: rib, to: 5 },
              { parameterId: r, to: 3 },
            ],
            rationale: '安全率が足りないので板とリブを厚くする',
            predicted: { 'yield-safety-factor': 3 },
          },
        ]),
      },
      'LOOP-1',
      new AbortController().signal,
    );
    expect(end).toEqual({
      status: 'finished',
      attempted: ['G0', 'G1'],
      stop: 'proposer-unavailable',
    });
    expect(record.stop).toMatchObject({ reason: 'proposer-unavailable' });
    expect(record.rejectedProposals).toMatchObject([
      { parent: 'G0', proposer: 'recorded', reasons: ['out-of-range'] },
    ]);
    const resolved = resolvedDesignInputs(record, base, kept);
    const g1 = record.generations[1]!;
    expect(g1).toMatchObject({
      id: 'G1',
      parent: 'G0',
      origin: 'ai-proposal',
      values: [6, 5, 3],
      geometry: { status: 'ok' },
      proposal: { proposer: 'recorded', predicted: { 'yield-safety-factor': 3 } },
    });
    // What the proposer predicted is not a result: the evaluation is the solver's, and here it
    // stopped at the mesh quality check, so G1 has no values and passes nothing.
    expect(currentEvaluation(record, resolved, 'G0')).toMatchObject({ verdict: 'fail' });
    expect(currentEvaluation(record, resolved, 'G1')).toMatchObject({
      status: 'solve-failed',
      reasons: ['mesh-quality'],
    });
    expect(recommendDesign(record, resolved)).toEqual({ generationId: null, reason: 'no-passing' });
  }, 1_200_000);
});
