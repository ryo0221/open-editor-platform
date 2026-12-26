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
  const { record: start, base } = bracketDesignFixture();
  const volumes = designVolumes();
  it('scout', async () => {
    const { writeFileSync } = await import('node:fs');
    const { lBracketCad } = await import('@editor-platform/simulation-core');
    const { applyCadOperation, mm, faceRef } = await import('@editor-platform/cad-core');
    const { solveElastic } = await import('@editor-platform/geometry-fem');
    const grid: number[][] = JSON.parse(process.env.SCOUT!);
    const out: unknown[] = [];
    for (const [t, rib, r, rho, local = 0, minSize = 0, peak = 0, mode = 0] of grid as number[][] as [number, number, number, number, number?, number?, number?, number?][]) {
      const row: Record<string, unknown> = { values: [t, rib, r, rho, local, minSize, peak, mode] };
      out.push(row);
      try {
        let cad = lBracketCad({ t, rib, r });
        if (mode === 3) {
          // A rib that runs to the wall's top and the base's end, with a land of `land` mm there.
          const land = Number(process.env.SCOUT_LAND ?? 4);
          cad = JSON.parse(JSON.stringify(cad));
          const prof = cad.profiles.find((q) => q.id === 'rib-profile')!;
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (prof.shape as any).vertices = [
            { id: 'rib-corner', u: mm(t), v: mm(t) },
            { id: 'rib-foot', u: mm(60), v: mm(t) },
            { id: 'rib-foot-land', u: mm(60), v: mm(t + land) },
            { id: 'rib-top-land', u: mm(t + land), v: mm(50) },
            { id: 'rib-top', u: mm(t), v: mm(50) },
          ];
        }
        const before = cad.bodies.find((b) => b.id === 'bracket')!.resultFeatureId;
        if (rho > 0) {
          const first = await shapeOf(cad);
          const tp = first.topology!;
          const edges = tp.edges.filter((e) => {
            const [x, y, z] = e.centroid;
            const names = e.faces.map((f) => JSON.stringify(tp.faces[f]!.name));
            const ribFaces = names.filter((n) => n.includes('rib-body')).length;
            const inside = x >= t - 0.1 && z >= t - 0.1 && Math.abs(y - 20) <= rib / 2 + 0.1;
            const onSide = Math.abs(Math.abs(y - 20) - rib / 2) < 0.01;
            if (mode === 1) return inside && (ribFaces === 1 || (ribFaces === 2 && onSide));
            if (mode === 2 || mode === 3) return ribFaces === 1 && onSide && x >= t - 0.1 && z >= t - 0.1;
            return ribFaces === 1 && inside;
          });
          row.edges = edges.length;
          cad = applyCadOperation(cad, {
            type: 'detailBody',
            bodyId: 'bracket',
            placementFeatureId: 'root-placement',
            feature: {
              id: 'root',
              name: 'Rib root',
              type: 'fillet',
              inputFeatureIds: [before],
              args: {
                radius: mm(rho),
                edges: edges.map((e) => ({
                  kind: 'edge' as const,
                  featureId: before,
                  name: e.faces.map((f) => tp.faces[f]!.name!).sort((p, q) => (JSON.stringify(p) < JSON.stringify(q) ? -1 : 1)) as never,
                  hint: { centroid: e.centroid, size: e.length },
                })),
              },
            },
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
          } as any);
        }
        const shape = await shapeOf(cad);
        row.geometry = shape.evaluation.status;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        row.geometryIssues = JSON.stringify((shape.evaluation as any).issues ?? (shape.evaluation as any).features ?? '').slice(0, 400);
        writeFileSync(process.env.SCOUT_OUT!, JSON.stringify(out, null, 1));
        if (shape.evaluation.status !== 'ok' || !shape.topology) continue;
        row.faces = shape.topology.faces.length;
        const result = cad.bodies.find((b) => b.id === 'bracket')!.resultFeatureId;
        const a0 = bracketDesignFixture('demo').base.analysis;
        const hash = cadContentHash(cad);
        const fix = (ref: { featureId: string; hint: { centroid: number[]; size: number } }, load: boolean) => ({
          ...ref,
          featureId: result,
          hint: load ? { centroid: [t / 2, 20, 50], size: t * 40 } : ref.hint,
        });
        const locals = local
          ? shape.topology.faces
              .filter((f) => JSON.stringify(f.name).startsWith('["blend') && JSON.stringify(f.name).includes('rib-body'))
              .map((f) => ({ target: { kind: 'face' as const, ref: faceRef(result, f.name!, f.centroid, f.area) }, size: local }))
          : [];
        row.locals = locals.length;
        const rows: unknown[] = [];
        row.rows = rows;
        if (peak) {
          const analysis = {
            ...a0,
            source: { ...a0.source, contentHash: hash },
            mesh: { ...a0.mesh, minSize: minSize || a0.mesh.minSize, local: locals, refinePeak: true },
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            constraints: a0.constraints.map((c: any) => ({ ...c, targets: c.targets.map((x: any) => ({ ...x, ref: fix(x.ref, false) })) })),
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            loads: a0.loads.map((c: any) => ({ ...c, targets: c.targets.map((x: any) => ({ ...x, ref: fix(x.ref, true) })) })),
            studies: a0.studies.map((s) => ({ ...s, convergence: { ...s.convergence, levels: peak, judgement: 2 } })),
          } as typeof a0;
          const t0 = Date.now();
          const run = await runStudy(analysis, cad, hash, 'static', shape.topology, {
            ...env(),
            ...(process.env.SCOUT_LIFT ? { remote: { name: 'local', limits: { nodes: 400000, elements: 300000 }, solve: async (input: never) => solveElastic(input) } } : {}),
          });
          row.status = run.status; row.failure = run.failure;
          run.levels.forEach((lv, k) => rows.push({ k, size: lv.settings?.size, status: run.status.status, peakEdge: (lv as any).peakEdge, failure: run.failure, nodes: lv.nodes, metrics: lv.metrics, trace: lv.trace?.slice(0, 4), fillet: 0, ms: Date.now() - t0 }));
          if (!run.levels.length) rows.push({ k: 0, failure: run.failure });
          writeFileSync(process.env.SCOUT_OUT!, JSON.stringify(out, null, 1));
          continue;
        }
        for (let k = 0; k < Number(process.env.SCOUT_LEVELS ?? 4); k++) {
          const f = Math.SQRT1_2 ** k;
          const analysis = {
            ...a0,
            source: { ...a0.source, contentHash: hash },
            mesh: { ...a0.mesh, size: a0.mesh.size * f, minSize: (minSize || a0.mesh.minSize) * f, local: locals.map((l) => ({ ...l, size: l.size * f })) },
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            constraints: a0.constraints.map((c: any) => ({ ...c, targets: c.targets.map((x: any) => ({ ...x, ref: fix(x.ref, false) })) })),
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            loads: a0.loads.map((c: any) => ({ ...c, targets: c.targets.map((x: any) => ({ ...x, ref: fix(x.ref, true) })) })),
            studies: a0.studies.map((s) => ({ ...s, convergence: { ...s.convergence, levels: 1 } })),
          } as typeof a0;
          const t0 = Date.now();
          const run = await runStudy(analysis, cad, hash, 'static', shape.topology, {
            ...env(),
            ...(process.env.SCOUT_LIFT ? { remote: { name: 'local', limits: { nodes: 400000, elements: 300000 }, solve: async (input: never) => solveElastic(input) } } : {}),
          });
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const fl = run.fields as any;
          const lv = run.levels[0];
          let fillet = 0;
          if (fl?.vonMises) {
            const n = fl.mesh.nodes as Float64Array, vm = fl.vonMises as Float64Array;
            for (let j = 0; j < vm.length; j++) {
              const x = n[3 * j]!, y = n[3 * j + 1]!, z = n[3 * j + 2]!;
              if (Math.abs(y - 20) > rib / 2 + 3 + rho && x >= t - 0.5 && z >= t - 0.5 && x <= t + r + 0.5 && z <= t + r + 0.5) fillet = Math.max(fillet, vm[j]!);
            }
          }
          rows.push({ k, size: analysis.mesh.size, status: run.status.status, failure: run.failure, nodes: lv?.nodes, metrics: lv?.metrics, trace: lv?.trace?.slice(0, 4), fillet, ms: Date.now() - t0 });
          writeFileSync(process.env.SCOUT_OUT!, JSON.stringify(out, null, 1));
        }
      } catch (e) {
        row.error = String(e).slice(0, 300);
        writeFileSync(process.env.SCOUT_OUT!, JSON.stringify(out, null, 1));
      }
    }
  }, 7_200_000);
});
