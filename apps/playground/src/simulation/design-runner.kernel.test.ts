import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { cadContentHash, importedPartDocument, type CadDocument } from '@editor-platform/cad-core';
import { evaluateCad, importStep } from '@editor-platform/cad-kernel-occt';
import { meshSurfaceReport, type FemMesherModule } from '@editor-platform/fem-mesher';
import {
  evaluateDesignCandidate,
  runStudy,
  type RunEnvironment,
  type StudyRun,
} from '@editor-platform/simulation';
import {
  adoptableGeneration,
  bracketDemo,
  bracketDesignFixture,
  bracketSafety3,
  confirmDesignRequirement,
  currentEvaluation,
  designMassKg,
  generationCad,
  lBracket,
  parseDesignRecord,
  recommendDesign,
  recordedDesignProposer,
  ruleDesignProposer,
  type DesignRecord,
  type ProposerInput,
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
 * second stops at the mesh quality check and the third is held (its mesh levels disagree); both
 * are recorded so. A passing candidate is shown by the demo test below (#310).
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
  // #395: these are the regressions of judgement 1, the one their values were recorded under.
  const { record: start, base } = bracketDesignFixture('strict', 1);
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
    // G1: Netgen leaves an element below the quality limit, more optimisation passes included;
    // the mesh made again with a slower growth of the same sizes has none (#343), and both levels
    // are solved. They do not agree on the stress, so it is held: no safety factor is kept, and it
    // passes nothing.
    const g1 = of('G1');
    expect(g1).toMatchObject({ status: 'held', verdict: 'hold' });
    expect(g1.reasons).toEqual([expect.stringMatching(/^convergence: max-von-mises changed/)]);
    expect(g1.run?.status).toBe('reference');
    expect(g1.measures['yield-safety-factor'].value).toBeNull();
    // G2: its first mesh has such an element too; the mesh made again with more passes has none
    // (#343). Its two levels do not agree on the stress either: held, the displacement and the
    // mass kept.
    const g2 = of('G2');
    expect(g2).toMatchObject({ status: 'held', verdict: 'hold' });
    expect(g2.reasons).toEqual([expect.stringMatching(/^convergence: max-von-mises changed/)]);
    expect(g2.run?.status).toBe('reference');
    expect(g2.measures['yield-safety-factor'].value).toBeNull();
    expect(g2.measures['max-displacement'].value).toBeGreaterThan(0.09);
    expect(g2.measures['max-displacement'].value).toBeLessThan(0.11);
    // Nothing is made up and nothing is adopted.
    for (const id of ['G1', 'G2'])
      expect(adoptableGeneration(record, resolved, id)).toMatchObject({ ok: false });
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
    // What the proposer predicted is not a result: the evaluation is the solver's. Here the two
    // mesh levels do not agree on the stress, so G1 is held: no safety factor, and it passes
    // nothing.
    expect(currentEvaluation(record, resolved, 'G0')).toMatchObject({ verdict: 'fail' });
    const e1 = currentEvaluation(record, resolved, 'G1')!;
    expect(e1).toMatchObject({ status: 'held', verdict: 'hold' });
    expect(e1.reasons).toEqual([expect.stringMatching(/^convergence: max-von-mises changed/)]);
    expect(e1.measures['yield-safety-factor'].value).toBeNull();
    expect(recommendDesign(record, resolved)).toEqual({ generationId: null, reason: 'no-passing' });
  }, 1_200_000);
  // #310: the integration demo on the real kernel, Netgen and the solver, with the rule proposer
  // (no AI is called). The requirement is the demo's: a safety factor of 2 and its ranges. The
  // initial bracket falls short, the first proposal passes, and the loop stops for a kept reason.
  // A generation whose mesh levels do not agree is held, not passed. The recommended shape is
  // written as STEP and read back: its volume and mounting dimensions are the record's.
  it('goes from the confirmed demo requirement to a recommended shape read back from STEP', async () => {
    const demo = bracketDesignFixture('demo', 1);
    let record: DesignRecord = confirmDesignRequirement(
      demo.record,
      'user',
      '2026-12-25T00:00:00Z',
    );
    const kept = designVolumes();
    const resolvedNow = () => resolvedDesignInputs(record, demo.base, kept);
    record = await addInspectedGeneration(
      record,
      resolvedNow(),
      shapes,
      { id: 'G0', parent: null, origin: 'initial', values: [4, 3, 2] },
      kept,
    );
    let serial = 0;
    const ports = {
      read: () => ({ record, resolved: resolvedNow() }),
      save: async (next: DesignRecord) => {
        expect(parseDesignRecord(structuredClone(next)).issues).toEqual([]);
        record = next;
        return true;
      },
      solve: async (
        request: Parameters<DesignRunPorts['solve']>[0],
        _signal: AbortSignal,
        say: Parameters<DesignRunPorts['solve']>[2],
      ) => {
        const shape = await shapeOf(request.cad);
        if (shape.evaluation.status !== 'ok' || !shape.topology) throw Error('candidate-geometry');
        return (
          await evaluateDesignCandidate(request, shape.topology, { ...env(), checkpoint: say })
        ).run;
      },
      id: () => `D${++serial}`,
      now: () => '2026-12-25T00:00:00Z',
    } satisfies DesignRunPorts;
    const end = await runDesignLoop(
      { ...ports, shapes, volumes: kept },
      { origin: 'rule-proposal', name: 'rule', propose: ruleDesignProposer() },
      'DEMO-1',
      new AbortController().signal,
    );
    expect(end).toEqual({
      status: 'finished',
      attempted: ['G0', 'G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7'],
      stop: 'generation-limit',
    });
    expect(record.stop).toMatchObject({ reason: 'generation-limit' });
    expect(record.rejectedProposals).toEqual([]);
    const of = (id: string) => currentEvaluation(record, resolvedNow(), id)!;
    const value = (id: string, metric: 'mass' | 'max-displacement' | 'yield-safety-factor') =>
      of(id).measures[metric].value!;
    // G0, the initial bracket: solved and verified, and short of the safety factor of 2.
    expect(record.generations.map((g) => [g.id, g.parent, g.origin])).toEqual([
      ['G0', null, 'initial'],
      ['G1', 'G0', 'rule-proposal'],
      ['G2', 'G1', 'rule-proposal'],
      ['G3', 'G1', 'rule-proposal'],
      ['G4', 'G3', 'rule-proposal'],
      ['G5', 'G4', 'rule-proposal'],
      ['G6', 'G4', 'rule-proposal'],
      ['G7', 'G4', 'rule-proposal'],
    ]);
    expect(of('G0')).toMatchObject({ status: 'evaluated', provenance: 'solved', verdict: 'fail' });
    expect(value('G0', 'yield-safety-factor')).toBeLessThan(bracketDemo.safetyFactor);
    // G1, the first proposal: thicker by a quarter of each range. Solved, verified, passing.
    expect(record.generations[1]!.values).toEqual([6, 4, 2.5]);
    expect(record.generations[1]!.proposal).toMatchObject({ proposer: 'rule' });
    expect(of('G1')).toMatchObject({ status: 'evaluated', provenance: 'solved', verdict: 'pass' });
    expect(of('G1').run?.status).toBe('verified');
    expect(value('G1', 'yield-safety-factor')).toBeGreaterThan(2.3);
    expect(value('G1', 'yield-safety-factor')).toBeLessThan(2.6);
    expect(value('G1', 'max-displacement')).toBeGreaterThan(0.09);
    expect(value('G1', 'max-displacement')).toBeLessThan(0.13);
    expect(value('G1', 'mass')).toBeCloseTo(
      designMassKg(
        record.generations[1]!.geometry.volumeMm3!,
        record.requirement.material.densityKgM3,
      ),
      9,
    );
    expect(value('G1', 'mass')).toBeGreaterThan(value('G0', 'mass'));
    // G2 and G3, the lighter proposals from G1. G2's two mesh levels do not agree on the stress:
    // held, without a safety factor. G3, a smaller step, is verified and passes, lighter than G1.
    const held = (id: string) => {
      expect(of(id)).toMatchObject({ status: 'held', verdict: 'hold' });
      expect(of(id).reasons).toEqual([
        expect.stringMatching(/^convergence: max-von-mises changed/),
      ]);
      expect(of(id).measures['yield-safety-factor'].value).toBeNull();
    };
    const passing = (id: string) => {
      expect(of(id)).toMatchObject({ status: 'evaluated', provenance: 'solved', verdict: 'pass' });
      expect(of(id).run?.status).toBe('verified');
      expect(value(id, 'yield-safety-factor')).toBeGreaterThanOrEqual(bracketDemo.safetyFactor);
    };
    held('G2');
    passing('G3');
    expect(value('G3', 'mass')).toBeLessThan(value('G1', 'mass'));
    // G4, lighter again from G3: verified and still passing, just over the safety factor of 2.
    passing('G4');
    expect(value('G4', 'mass')).toBeLessThan(value('G3', 'mass'));
    expect(value('G4', 'yield-safety-factor')).toBeLessThan(2.2);
    // G5, G6 and G7, lighter than G4 by shorter and shorter steps. G5 is held: it could not be
    // verified, which is not a step without improvement, so the loop goes on. G6 and G7 are
    // verified and short of the safety factor. With G7 the record has the 8 generations the
    // requirement allows, and the loop stops there.
    held('G5');
    for (const id of ['G6', 'G7']) {
      expect(of(id)).toMatchObject({ status: 'evaluated', provenance: 'solved', verdict: 'fail' });
      expect(of(id).run?.status).toBe('verified');
      expect(value(id, 'yield-safety-factor')).toBeLessThan(bracketDemo.safetyFactor);
    }
    expect(record.generations).toHaveLength(record.requirement.limits.generations);
    for (const id of ['G2', 'G5'])
      expect(adoptableGeneration(record, resolvedNow(), id)).toMatchObject({ ok: false });
    // The passing generations may be adopted, and the lightest of them, G4, is recommended.
    expect(adoptableGeneration(record, resolvedNow(), 'G0')).toMatchObject({ ok: false });
    for (const id of ['G1', 'G3', 'G4'])
      expect(adoptableGeneration(record, resolvedNow(), id)).toMatchObject({ ok: true });
    expect(recommendDesign(record, resolvedNow())).toMatchObject({ generationId: 'G4' });

    // The recommended shape as a STEP file, read back by the editor's own reader.
    const best = generationCad(record, demo.base.cad, 'G4');
    if (!best.ok) throw Error(best.reason);
    const written = await evaluateCad(oc, best.cad, best.contentHash, { step: true });
    const loaded = importStep(oc, written.step!, build);
    if (loaded.status !== 'ok') throw Error(JSON.stringify(loaded));
    const { body, source, brep } = loaded.report;
    if (body.kind !== 'solid') throw Error('expected a solid');
    const volume = record.generations[4]!.geometry.volumeMm3!;
    expect(loaded.report.scaleToMm).toBe(1);
    expect(Math.abs(body.volumeMm3 - volume) / volume).toBeLessThan(1e-6);
    const { length, width, height, holeDiameter, holeX, holeY } = lBracket;
    const near = (a: number[], b: number[]) => Math.hypot(...a.map((x, i) => x - b[i]!)) < 1e-3;
    expect(near(body.bounds[0], [0, 0, 0])).toBe(true);
    expect(near(body.bounds[1], [length, width, height])).toBe(true);
    // The read-back solid as a CAD body: the mount face and both bolt holes are where they were.
    const ref = (of: { sha256: string; byteLength: number }) => ({
      sha256: of.sha256,
      byteLength: of.byteLength,
    });
    const again = importedPartDocument(
      best.cad.kernelProfile,
      { name: 'bracket', kind: 'solid', product: { id: '', description: '' } } as never,
      {
        source: { id: 's', kind: 'source-step', ...ref(source), mediaType: 'model/step' },
        brep: { id: 'b', kind: 'normalized-brep', ...ref(brep), mediaType: 'model/x-occt-brep' },
      },
      { sourceUnit: loaded.report.sourceUnit, scaleToMm: loaded.report.scaleToMm },
    );
    const read = await evaluateCad(oc, again, cadContentHash(again), {
      assets: new Map([
        [source.sha256, written.step!],
        [brep.sha256, loaded.brep],
      ]),
    });
    expect(read.evaluation.status).toBe('ok');
    const table = read.meshes[0]!.topology!;
    const mountArea = length * width - 2 * Math.PI * (holeDiameter / 2) ** 2;
    // The mount face is the one lying in z = 0: its area is the footprint less the two holes.
    const mount = table.faces.filter((f) => Math.abs(f.centroid[2]) < 1e-6 && f.area > 100);
    expect(mount).toHaveLength(1);
    expect(Math.abs(mount[0]!.area - mountArea)).toBeLessThan(1e-3);
    const t = record.generations[4]!.values[0]!;
    for (const y of holeY)
      for (const z of [0, t]) {
        const rim = table.edges.filter((e) => near(e.centroid, [holeX, y, z]));
        expect(rim).toHaveLength(1);
        expect(Math.abs(rim[0]!.length - Math.PI * holeDiameter)).toBeLessThan(1e-3);
      }
  }, 2_400_000);
  // #344: the requirement of #302 as written (a safety factor of 3), with the rule proposer on the
  // real kernel, Netgen and the solver: short, short, passing, then lighter and still passing.
  it('reaches a safety factor of 3 and then a lighter bracket that still passes (#344)', async () => {
    const demo = bracketDesignFixture('safety3', 1);
    let record: DesignRecord = confirmDesignRequirement(
      demo.record,
      'user',
      '2026-12-25T00:00:00Z',
    );
    const kept = designVolumes();
    const resolvedNow = () => resolvedDesignInputs(record, demo.base, kept);
    record = await addInspectedGeneration(
      record,
      resolvedNow(),
      shapes,
      { id: 'G0', parent: null, origin: 'initial', values: [4, 3, 2] },
      kept,
    );
    let serial = 0;
    const ports = {
      read: () => ({ record, resolved: resolvedNow() }),
      save: async (next: DesignRecord) => {
        expect(parseDesignRecord(structuredClone(next)).issues).toEqual([]);
        record = next;
        return true;
      },
      solve: async (
        request: Parameters<DesignRunPorts['solve']>[0],
        _signal: AbortSignal,
        say: Parameters<DesignRunPorts['solve']>[2],
      ) => {
        const shape = await shapeOf(request.cad);
        if (shape.evaluation.status !== 'ok' || !shape.topology) throw Error('candidate-geometry');
        return (
          await evaluateDesignCandidate(request, shape.topology, { ...env(), checkpoint: say })
        ).run;
      },
      id: () => `D${++serial}`,
      now: () => '2026-12-25T00:00:00Z',
    } satisfies DesignRunPorts;
    const end = await runDesignLoop(
      { ...ports, shapes, volumes: kept },
      { origin: 'rule-proposal', name: 'rule', propose: ruleDesignProposer() },
      'SF3-1',
      new AbortController().signal,
    );
    expect(end).toEqual({
      status: 'finished',
      attempted: ['G0', 'G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7'],
      stop: 'generation-limit',
    });
    expect(record.rejectedProposals).toEqual([]);
    const of = (id: string) => currentEvaluation(record, resolvedNow(), id)!;
    const value = (id: string, metric: 'mass' | 'max-displacement' | 'yield-safety-factor') =>
      of(id).measures[metric].value!;
    // The requirement is #302's: 500 N, 0.5 mm at most, a safety factor of 3 at least.
    expect(record.requirement.loadCase.loads[0]!.forceN).toEqual([500, 0, 0]);
    expect(record.requirement.constraints.map((c) => [c.metric, c.bound, c.value])).toEqual([
      ['max-displacement', 'max', 0.5],
      ['yield-safety-factor', 'min', bracketSafety3.safetyFactor],
    ]);
    expect(record.generations.map((g) => [g.id, g.parent, g.origin])).toEqual([
      ['G0', null, 'initial'],
      ['G1', 'G0', 'rule-proposal'],
      ['G2', 'G1', 'rule-proposal'],
      ['G3', 'G2', 'rule-proposal'],
      ['G4', 'G3', 'rule-proposal'],
      ['G5', 'G3', 'rule-proposal'],
      ['G6', 'G3', 'rule-proposal'],
      ['G7', 'G3', 'rule-proposal'],
    ]);
    const verified = (id: string, verdict: 'pass' | 'fail') => {
      expect(of(id)).toMatchObject({ status: 'evaluated', provenance: 'solved', verdict });
      expect(of(id).run?.status).toBe('verified');
      expect(value(id, 'max-displacement')).toBeLessThan(0.5);
    };
    // G0 and G1 are solved, verified and short of the safety factor (about 1.0 and 2.3).
    verified('G0', 'fail');
    verified('G1', 'fail');
    expect(record.generations[1]!.values).toEqual([6, 3.5, 2.5]);
    expect(value('G1', 'yield-safety-factor')).toBeGreaterThan(2.1);
    expect(value('G1', 'yield-safety-factor')).toBeLessThan(2.5);
    // G2 follows what G0 and G1 measured to a little over the limit: verified, and it passes.
    verified('G2', 'pass');
    expect(value('G2', 'yield-safety-factor')).toBeGreaterThanOrEqual(3);
    expect(value('G2', 'yield-safety-factor')).toBeLessThan(4);
    // G3 is lighter than G2 by more than 5%, verified, and still passes: lighter after a pass.
    verified('G3', 'pass');
    expect(value('G3', 'yield-safety-factor')).toBeGreaterThanOrEqual(3);
    expect(value('G3', 'yield-safety-factor')).toBeLessThan(value('G2', 'yield-safety-factor'));
    expect(value('G3', 'mass')).toBeLessThan(value('G2', 'mass') * 0.95);
    for (const id of ['G2', 'G3'])
      expect(value(id, 'mass')).toBeCloseTo(
        designMassKg(
          record.generations.find((g) => g.id === id)!.geometry.volumeMm3!,
          record.requirement.material.densityKgM3,
        ),
        9,
      );
    // G4, lighter again: its two mesh levels do not agree on the stress, so it is held. That is
    // not a verified step without improvement, and the loop goes on from G3: G5, half the step,
    // is verified and short of the safety factor; G6, a quarter of it, is held again.
    const held = (id: string) => {
      expect(of(id)).toMatchObject({ status: 'held', verdict: 'hold' });
      expect(of(id).reasons).toEqual([
        expect.stringMatching(/^convergence: max-von-mises changed/),
      ]);
      expect(of(id).measures['yield-safety-factor'].value).toBeNull();
    };
    held('G4');
    verified('G5', 'fail');
    expect(value('G5', 'yield-safety-factor')).toBeLessThan(3);
    held('G6');
    // Two steps from G3 could not be verified: G7 changes one dimension alone (the rib, by an
    // eighth of its range). It is verified, just short of 3. The record then has the 8
    // generations the requirement allows, and the loop stops there.
    expect(record.generations[7]!.values).toEqual([6.897, 3.475, 2.725]);
    expect(record.generations[7]!.changes.map((c) => c.parameterId)).toEqual([
      record.variables[1]!.parameterId,
    ]);
    verified('G7', 'fail');
    expect(value('G7', 'yield-safety-factor')).toBeGreaterThan(2.9);
    expect(record.generations).toHaveLength(record.requirement.limits.generations);
    // The lightest passing generation is recommended, and only the passing ones may be adopted.
    expect(recommendDesign(record, resolvedNow())).toMatchObject({ generationId: 'G3' });
    for (const id of ['G2', 'G3'])
      expect(adoptableGeneration(record, resolvedNow(), id)).toMatchObject({ ok: true });
    for (const id of ['G0', 'G1', 'G4', 'G5', 'G6', 'G7'])
      expect(adoptableGeneration(record, resolvedNow(), id)).toMatchObject({ ok: false });
  }, 2_400_000);

  // #345: where a model's loop ended on the real solver. Its first proposal, 7 / 3 / 3, was
  // verified just short of 3; the next two changed the plate thickness alone, a little each
  // time, and both were held. The loop used to stop there. Held generations are not verified
  // steps without improvement, so it goes on; the proposer is told why they are held; and the
  // rule proposer, after two steps from one parent that could not be verified, changes another
  // dimension alone and reaches a verified pass.
  it('goes on after two held proposals and reaches a pass by another dimension (#345)', async () => {
    const demo = bracketDesignFixture('safety3', 1);
    let record: DesignRecord = confirmDesignRequirement(
      demo.record,
      'user',
      '2026-12-25T00:00:00Z',
    );
    const kept = designVolumes();
    const resolvedNow = () => resolvedDesignInputs(record, demo.base, kept);
    const seed: [string | null, DesignRecord['generations'][number]['origin'], number[]][] = [
      [null, 'initial', [4, 3, 2]],
      ['G0', 'manual', [7, 3, 3]],
      ['G1', 'manual', [7.25, 3, 3]],
      ['G1', 'manual', [7.4, 3, 3]],
    ];
    for (const [parent, origin, values] of seed)
      record = await addInspectedGeneration(
        record,
        resolvedNow(),
        shapes,
        { id: nextGenerationId(record), parent, origin, values },
        kept,
      );
    let serial = 0;
    const told: ProposerInput[] = [];
    const rule = ruleDesignProposer();
    const end = await runDesignLoop(
      {
        read: () => ({ record, resolved: resolvedNow() }),
        save: async (next: DesignRecord) => {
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
        id: () => `H${++serial}`,
        now: () => '2026-12-26T00:00:00Z',
        shapes,
        volumes: kept,
      },
      {
        origin: 'rule-proposal',
        name: 'rule',
        propose: (input, signal) => {
          told.push(structuredClone(input));
          return rule(input, signal);
        },
      },
      'HELD-1',
      new AbortController().signal,
    );
    const of = (id: string) => currentEvaluation(record, resolvedNow(), id)!;
    // The seeded generations as the solver finds them: short of 3 by about 1%, then held twice.
    expect(of('G1')).toMatchObject({ status: 'evaluated', verdict: 'fail' });
    expect(of('G1').measures['yield-safety-factor'].value!).toBeGreaterThan(2.9);
    for (const id of ['G2', 'G3'])
      expect(of(id)).toMatchObject({ status: 'held', verdict: 'hold' });
    // What the proposer is told of a held generation: the reason, the change of each measure
    // between the mesh levels beside its tolerance, and reference numbers without a verdict.
    const first = told[0]!.generations;
    expect(first.map((g) => g.state)).toEqual(['evaluated', 'evaluated', 'held', 'held']);
    for (const g of first.slice(2)) {
      expect(g).not.toHaveProperty('verdict');
      expect(g).not.toHaveProperty('measures');
      expect(g.hold!.reasons).toEqual([
        expect.stringMatching(/^convergence: max-von-mises changed/),
      ]);
      const stress = g.hold!.convergence.find((c) => c.metric === 'max-von-mises')!;
      expect(stress.tolerance).toBe(0.02);
      expect(stress.change!).toBeGreaterThan(0.02);
      expect(stress.change!).toBeLessThan(0.04);
      const displacement = g.hold!.convergence.find((c) => c.metric === 'max-displacement')!;
      expect(displacement.change!).toBeLessThanOrEqual(0.02);
      expect(g.hold!.reference['max-von-mises']).toBeGreaterThan(0);
      expect(g.hold!.reference).not.toHaveProperty('yield-safety-factor');
    }
    // G4: from G1 again, the rib alone (a quarter of its range), not the plate once more.
    expect(record.generations[4]).toMatchObject({
      id: 'G4',
      parent: 'G1',
      origin: 'rule-proposal',
      values: [7, 3.5, 3],
    });
    expect(of('G4')).toMatchObject({ status: 'evaluated', provenance: 'solved', verdict: 'pass' });
    expect(of('G4').run?.status).toBe('verified');
    expect(of('G4').measures['yield-safety-factor'].value!).toBeGreaterThanOrEqual(3);
    expect(of('G4').measures['max-displacement'].value!).toBeLessThan(0.5);
    // Two lighter steps from G4 are verified and fall short: that is no improvement twice, on
    // verified results, and the loop stops for that. G4 is recommended.
    expect(end).toEqual({
      status: 'finished',
      attempted: ['G0', 'G1', 'G2', 'G3', 'G4', 'G5', 'G6'],
      stop: 'no-improvement',
    });
    for (const id of ['G5', 'G6'])
      expect(of(id)).toMatchObject({ status: 'evaluated', provenance: 'solved', verdict: 'fail' });
    expect(recommendDesign(record, resolvedNow())).toMatchObject({ generationId: 'G4' });
    expect(adoptableGeneration(record, resolvedNow(), 'G4')).toMatchObject({ ok: true });
  }, 2_400_000);

  it('judges one bracket by both versions: verified by 1, held by 2 once its peak is refined (#395)', async () => {
    const judged = async (judgement: 1 | 2) => {
      const demo = bracketDesignFixture('safety3', judgement);
      let record: DesignRecord = confirmDesignRequirement(
        demo.record,
        'user',
        '2026-12-26T00:00:00Z',
      );
      const kept = designVolumes();
      const resolvedNow = () => resolvedDesignInputs(record, demo.base, kept);
      record = await addInspectedGeneration(
        record,
        resolvedNow(),
        shapes,
        { id: 'G0', parent: null, origin: 'initial', values: [4, 3, 2] },
        kept,
      );
      record = await addInspectedGeneration(
        record,
        resolvedNow(),
        shapes,
        { id: 'G1', parent: 'G0', origin: 'manual', values: [7, 3, 3] },
        kept,
      );
      let run: StudyRun | undefined;
      let serial = 0;
      const end = await runDesignGenerations(
        {
          read: () => ({ record, resolved: resolvedNow() }),
          save: async (next: DesignRecord) => {
            expect(parseDesignRecord(structuredClone(next)).issues).toEqual([]);
            record = next;
            return true;
          },
          solve: async (request, _signal, say) => {
            const shape = await shapeOf(request.cad);
            if (shape.evaluation.status !== 'ok' || !shape.topology)
              throw Error('candidate-geometry');
            const solved = (
              await evaluateDesignCandidate(request, shape.topology, { ...env(), checkpoint: say })
            ).run;
            run = solved;
            return solved;
          },
          id: () => `P${judgement}-${++serial}`,
          now: () => '2026-12-26T00:00:00Z',
        },
        { requestId: `R${judgement}`, mode: 'resume' },
        new AbortController().signal,
      );
      expect(end.status).toBe('finished');
      return { evaluation: currentEvaluation(record, resolvedNow(), 'G1')!, run: run! };
    };
    const size = (run: StudyRun) => run.levels.map((l) => l.trace![3]!);
    const stress = (run: StudyRun) => run.levels.map((l) => l.metrics['max-von-mises']!);
    const report = (name: string, run: StudyRun, reasons: string[]) =>
      process.stdout.write(
        JSON.stringify({
          name,
          nodes: run.levels.map((l) => l.nodes),
          size: size(run),
          stress: stress(run),
          reasons,
        }) + '\n',
      );

    // Version 1, as the example and its recordings were judged: the two levels agree, and the
    // result says beside its numbers that the mesh at the peak was the same on both.
    const old = await judged(1);
    report('judgement 1', old.run, old.evaluation.reasons);
    expect(old.evaluation.status).toBe('evaluated');
    expect(old.run.status.status).toBe('verified');
    expect(size(old.run)[1]).toBeCloseTo(size(old.run)[0]!, 6);
    expect(old.evaluation.reasons.some((r) => r.startsWith('peak-not-refined: '))).toBe(true);
    expect(old.evaluation.reasons.some((r) => r.startsWith('peak-at-sharp-edge: '))).toBe(true);
    expect(old.evaluation.measures['yield-safety-factor'].value).toBeCloseTo(275 / 92.774, 2);

    // Version 2: the second level refines the face under the first one's peak, within the mesh
    // quality limits and the browser's size limit. The stress there keeps rising, so the result
    // is held by the same 2%, and no safety factor is read from it.
    const now = await judged(2);
    report('judgement 2', now.run, now.evaluation.reasons);
    expect(now.run.failure).toBeUndefined();
    expect(now.run.levels).toHaveLength(2);
    expect(size(now.run)[1]!).toBeLessThan(size(now.run)[0]! * 0.7);
    expect(now.run.levels[1]!.nodes).toBeLessThan(30_000);
    expect(stress(now.run)[0]).toBeCloseTo(stress(old.run)[0]!, 6);
    expect(stress(now.run)[1]!).toBeGreaterThan(stress(now.run)[0]! * 1.02);
    expect(now.evaluation).toMatchObject({ status: 'held', verdict: 'hold' });
    expect(now.evaluation.reasons.some((r) => r.startsWith('convergence: max-von-mises'))).toBe(
      true,
    );
    expect(now.evaluation.measures['yield-safety-factor'].value).toBeNull();
    // The two are different analyses: a result of version 1 is not a result of version 2.
    expect(now.evaluation.run!.inputs.simulationHash).not.toBe(
      old.evaluation.run!.inputs.simulationHash,
    );
  }, 1_200_000);

  it('explores from a held bracket under judgement 2, holds each one and stops for it (#395)', async () => {
    // A new run is judged by version 2 (the fixture's default).
    const demo = bracketDesignFixture('safety3');
    let record: DesignRecord = confirmDesignRequirement(
      demo.record,
      'user',
      '2026-12-26T00:00:00Z',
    );
    const kept = designVolumes();
    const resolvedNow = () => resolvedDesignInputs(record, demo.base, kept);
    record = await addInspectedGeneration(
      record,
      resolvedNow(),
      shapes,
      { id: 'G0', parent: null, origin: 'initial', values: [4, 3, 2] },
      kept,
    );
    let serial = 0;
    const runs: StudyRun[] = [];
    const ports = {
      read: () => ({ record, resolved: resolvedNow() }),
      save: async (next: DesignRecord) => {
        expect(parseDesignRecord(structuredClone(next)).issues).toEqual([]);
        record = next;
        return true;
      },
      solve: async (
        request: Parameters<DesignRunPorts['solve']>[0],
        _signal: AbortSignal,
        say: Parameters<DesignRunPorts['solve']>[2],
      ) => {
        const shape = await shapeOf(request.cad);
        if (shape.evaluation.status !== 'ok' || !shape.topology) throw Error('candidate-geometry');
        const run = (
          await evaluateDesignCandidate(request, shape.topology, { ...env(), checkpoint: say })
        ).run;
        runs.push(run);
        return run;
      },
      id: () => `V2-${++serial}`,
      now: () => '2026-12-26T00:00:00Z',
    } satisfies DesignRunPorts;
    const end = await runDesignLoop(
      { ...ports, shapes, volumes: kept },
      { origin: 'rule-proposal', name: 'rule', propose: ruleDesignProposer() },
      'V2-1',
      new AbortController().signal,
    );
    const rows = record.generations.map((g) => {
      const e = currentEvaluation(record, resolvedNow(), g.id);
      return [g.id, g.values, e?.status, e?.verdict, e?.reasons];
    });
    process.stdout.write(
      JSON.stringify({
        end,
        rows,
        runs: runs.map((r) => ({
          failure: r.failure,
          nodes: r.levels.map((l) => l.nodes),
          size: r.levels.map((l) => l.trace?.[3]),
          stress: r.levels.map((l) => l.metrics['max-von-mises']),
        })),
      }) + '\n',
    );
    // The initial bracket is held: its second level refined the peak and the stress rose by
    // more than 2%. Whether it is safe is not decided: the rule proposer moves one dimension
    // alone to look for a shape that can be verified (the plate, to 8 mm and then to 11 mm).
    // Those are held for the same reason, and three unverified in a row stop the run.
    expect(end).toEqual({
      status: 'finished',
      attempted: ['G0', 'G1', 'G2'],
      stop: 'not-verified',
    });
    expect(record.generations.map((g) => g.values)).toEqual([
      [4, 3, 2],
      [8, 3, 2],
      [11, 3, 2],
    ]);
    expect(record.rejectedProposals).toEqual([]);
    for (const [k, id] of ['G0', 'G1', 'G2'].entries()) {
      const e = currentEvaluation(record, resolvedNow(), id)!;
      expect(e).toMatchObject({ status: 'held', verdict: 'hold' });
      expect(e.reasons[0]).toMatch(/^convergence: max-von-mises changed/);
      expect(e.reasons.some((r) => r.startsWith('peak-at-sharp-edge: '))).toBe(true);
      expect(e.measures['yield-safety-factor'].value).toBeNull();
      const [coarse, fine] = runs[k]!.levels;
      expect(fine!.trace![3]!).toBeLessThan(coarse!.trace![3]! * 0.7);
      expect(fine!.nodes).toBeLessThan(30_000);
    }
    expect(recommendDesign(record, resolvedNow())).toEqual({
      generationId: null,
      reason: 'no-passing',
    });
  }, 2_400_000);
});
