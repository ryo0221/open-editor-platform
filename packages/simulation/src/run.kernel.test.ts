import { assembleStiffness, elasticStress, prepareElastic } from '@editor-platform/geometry-fem';

import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { compareBoundaries, trend } from './assessment';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StrengthPanel } from './strength-panel';
import { reanalysis } from './reanalysis';
import { type MappingRow } from '@editor-platform/simulation-core';
import { boxTetMesh, localFaces } from '@editor-platform/geometry-fem';
import {
  inspectCadWall,
  inspectThickness,
  simplifyFacets,
  fitFacets,
  type FacetShell,
  type Vec3,
  f01Empty,
} from '@editor-platform/cad-core';
import { topologyResult, selectShell, materialShell } from './reconstruction';
import type { ElasticInput } from '@editor-platform/geometry-fem';
import { insertFacetSolid } from '@editor-platform/cad-core';
import {
  optimizeCad,
  optimizationFixture,
  simulationContentHash,
  optimizationProposal,
  bestOptimizationPoint,
} from '@editor-platform/simulation-core';
import { evaluateOptimizationCandidate } from './optimization';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import {
  applyCadOperation,
  cadContentHash,
  topologyRefOf,
  type CadDocument,
  type CadTopologyRef,
  type CadTopologyTable,
} from '@editor-platform/cad-core';
import { evaluateCad, importStep } from '@editor-platform/cad-kernel-occt';
import { meshSurfaceReport, type FemMesherModule } from '@editor-platform/fem-mesher';
import {
  aeroStudy,
  simulationFixture,
  type SimulationDocument,
} from '@editor-platform/simulation-core';
import { beforeAll, describe, expect, it } from 'vitest';
import { cadKernelBuild } from '../../../scripts/cad-kernel/build.mjs';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createSimulationJobs } from '../../../scripts/dev/simulation-host.mjs';
import {
  computeEquilibriumTolerance,
  computeJobInp,
  computeModalTolerance,
  referenceComputeLimits,
  solveModalOnHost,
  solveOnHost,
  type SimulationComputeDescriptor,
} from './compute';
import { defaultModalStudy, defaultThermalStudy } from './conditions';
import { runStudy, type RunEnvironment } from './run';

// Independent direct factorization of the same assembled stiffness matrix.
// The production stress recovery, loads, residual and equilibrium are retained.
function direct(input: ElasticInput) {
  const { force, prescribed, loadChecks, constrainedNodes } = prepareElastic(input);
  const K = assembleStiffness(input.mesh, input.material);
  const dir = mkdtempSync(path.join(tmpdir(), 'ref-')),
    free = new Uint8Array(force.length).fill(1);
  try {
    for (const [i, v] of prescribed) {
      if (v !== 0) throw Error('nonzero constraint');
      free[i] = 0;
    }
    for (const [k, v] of Object.entries({
      force,
      free,
      values: K.values,
      cols: K.pattern.cols,
      rowPtr: K.pattern.rowPtr,
    }))
      writeFileSync(path.join(dir, k), v);
    const res = spawnSync('python3', [path.resolve('scripts/fem-mesher/check-solve.py'), dir], {
      env: { ...process.env, OPENBLAS_NUM_THREADS: '1' },
    });
    if (res.status !== 0) throw Error(res.stderr.toString() + ' ' + res.signal);
    const u = new Float64Array(Uint8Array.from(readFileSync(path.join(dir, 'u'))).buffer),
      balance = K.multiply(u).map((x, i) => x - force[i]);
    const reaction = balance.map((x, i) => (free[i] ? 0 : x));
    const residual = Math.sqrt(
      balance.reduce((s, x, i) => s + (free[i] ? x * x : 0), 0) /
        force.reduce((s, x) => s + x * x, 0),
    );
    const total = (v: Float64Array) =>
      [0, 1, 2].map((k) => v.reduce((s, x, i) => (i % 3 === k ? s + x : s), 0)) as Vec3;
    if (process.env.CAD_VERIFY)
      process.stderr.write(
        JSON.stringify({ nodes: u.length / 3, residual, reaction: total(reaction) }) + '\n',
      );
    return {
      displacement: u,
      ...elasticStress(input.mesh, input.material, u),
      reaction,
      appliedTotal: total(force),
      reactionTotal: total(reaction),
      loadChecks,
      constrainedNodes,
      iterations: 1,
      residual,
      converged: residual < input.solver.tolerance,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const root = path.resolve(__dirname, '../../..');
const dist = (a: number[], b: number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
const kernel = process.env.CAD_OCCT_DIST ?? path.join(root, 'work/cad-kernel');
const mesher = process.env.FEM_MESHER_DIST ?? path.join(root, 'work/fem-mesher');
const hasCcx = /Version \d/.test(`${spawnSync('ccx', ['-v'], { encoding: 'utf8' }).stdout ?? ''}`);
const available =
  existsSync(path.join(kernel, cadKernelBuild.wasm)) &&
  existsSync(path.join(mesher, 'fem-mesher.wasm'));

describe.skipIf(!available)('a study run with the kernel and Netgen (R3e-3)', () => {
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

  const env = (): RunEnvironment => ({
    builds: { kernel: cadKernelBuild.wasmSha256, mesher: 'fem-mesher', solver: 'geometry-fem' },
    surface: async (cad, request) =>
      (await evaluateCad(oc, cad, cadContentHash(cad), { analysisSurface: request }))
        .analysisSurface!,
    mesh: (surface, settings) => meshSurfaceReport(fem, surface, settings),
  });
  /** The body's table from a display evaluation, as the editor holds it. */
  const tableOf = async (cad: CadDocument, bodyId: string): Promise<CadTopologyTable> => {
    const r = await evaluateCad(oc, cad, cadContentHash(cad));
    return r.meshes.find((m) => m.bodyId === bodyId)!.topology;
  };
  /**
   * The fixture's face names are placeholders: the targets are picked again on the evaluated
   * table, by the face whose centroid is the fixture's (as a click in the viewport would).
   */
  const plate = async () => {
    const { cad, doc } = simulationFixture();
    doc.source.contentHash = cadContentHash(cad);
    const table = await tableOf(cad, 'plate');
    const repick = (t: { kind: 'face' | 'edge'; ref: CadTopologyRef }) => {
      const c = t.ref.hint!.centroid;
      let best = -1;
      table.faces.forEach((f, i) => {
        if (f.name && (best < 0 || dist(f.centroid, c) < dist(table.faces[best]!.centroid, c)))
          best = i;
      });
      return { ...t, ref: topologyRefOf(table, 'face', best, t.ref.featureId) };
    };
    for (const x of [...doc.loads, ...doc.constraints])
      if ('targets' in x) x.targets = x.targets.map(repick);
    // Level 1 is size 10, min 2: the 30 000-node browser limit (cad-r3-performance) takes no finer.
    doc.mesh = { ...doc.mesh, size: 10 * Math.SQRT2, minSize: 2 * Math.SQRT2, grading: 1.5 };
    doc.studies[0]!.convergence.levels = 2;
    // A thin plate is ill-conditioned for the Jacobi PCG: the fixture's 10 000 iterations stop short.
    doc.studies[0]!.solver = { tolerance: 1e-8, maxIterations: 200_000 };
    doc.studies[0]!.convergence.tolerance = 0.05;
    return { cad, doc, table };
  };

  it.skipIf(!process.env.CAD_ROUNDED_DIR)(
    'reads all volume-compensated SIMP variants with the editor STEP reader',
    () => {
      const fixtures: Record<string, number> = process.env.CAD_AUTO_ROUND
        ? {
            '1440': 19104.372229797067,
            '390': 19104.372229797067,
            aj0: 960,
            aj1: 2500,
            bj0: 960,
            bj1: 2500,
          }
        : Object.fromEntries(
            ['bar', 'tight', 'fine', 'coarse'].map((name) => [name, 19104.372229797067]),
          );
      for (const [name, expected] of Object.entries(fixtures)) {
        const bytes = readFileSync(path.join(process.env.CAD_ROUNDED_DIR!, name + '.step'));
        const loaded = importStep(oc, new Uint8Array(bytes), 'sha256:' + cadKernelBuild.wasmSha256);
        if (loaded.status !== 'ok') throw Error(JSON.stringify(loaded));
        const { body, source } = loaded.report;
        if (body.kind !== 'solid') throw Error('expected a solid');
        expect(source.sha256).toBe('sha256:' + createHash('sha256').update(bytes).digest('hex'));
        expect(loaded.report.scaleToMm).toBe(1);
        expect(Math.abs(body.volumeMm3 - expected)).toBeLessThan(0.01);
        if (process.env.CAD_VERIFY)
          process.stderr.write(JSON.stringify({ name, source, body }) + '\n');
      }
    },
    180000,
  );
  it.skipIf(!process.env.CAD_ZOOM_INPUT)(
    'locates every rejected tet on the saved sharp SIMP body',
    async () => {
      const { result, next } = JSON.parse(readFileSync(process.env.CAD_ZOOM_INPUT!, 'utf8'));
      const table = await tableOf(result, 'output');
      const diagnostics = [];
      for (const [facetToleranceMm, count] of [
        [null, 402], // Original Netgen output before conditioning
        [0, 312], // Coplanar edge flips, no boundary displacement
        [0.1, 16],
      ] as const) {
        const mesh = { ...next.mesh, facetToleranceMm };
        if (facetToleranceMm === null) delete mesh.facetToleranceMm;
        const trial = await runStudy(
          { ...next, mesh },
          result,
          cadContentHash(result),
          'static',
          table,
          env(),
        );
        expect(trial.failure?.code).toBe('mesh-quality');
        const bad = trial.failure!.badElements!;
        expect(bad).toHaveLength(count);
        expect(bad.every((e) => e.radiusRatio < 0.05 || e.dihedralDeg < 2)).toBe(true);
        const related = bad.flatMap((e) => e.faces);
        expect(related.length).toBeGreaterThan(0);
        expect(
          related.every(
            (f) =>
              f.name?.[0].startsWith('facet:') &&
              f.areaMm2 > 0 &&
              f.edgeMm !== null &&
              f.edgeMm > 0,
          ),
        ).toBe(true);
        diagnostics.push({ facetToleranceMm, bad });
        if (process.env.CAD_VERIFY)
          process.stderr.write(
            JSON.stringify({
              facetToleranceMm,
              rejected: bad.length,
              linked: bad.filter((e) => e.faces.length).length,
            }) + '\n',
          );
      }
      if (process.env.CAD_QUALITY_OUTPUT)
        writeFileSync(process.env.CAD_QUALITY_OUTPUT, JSON.stringify(diagnostics), { flag: 'wx' });
    },
    600000,
  );
  it.skipIf(!process.env.CAD_ZOOM_INPUT)(
    'continues the saved SIMP solid at the migrated peak',
    async () => {
      const { result, next } = JSON.parse(readFileSync(process.env.CAD_ZOOM_INPUT!, 'utf8'));
      const reference = process.env.CAD_ZOOM_MESH
        ? JSON.parse(readFileSync(process.env.CAD_ZOOM_MESH, 'utf8'))
        : undefined;
      const saved = JSON.parse(JSON.stringify(result));
      const restored = JSON.parse(JSON.stringify(next)) as SimulationDocument;
      restored.mesh.facetToleranceMm = reference ? 0 : 0.3;
      if (!reference) restored.mesh.refinePeak = true;
      restored.studies[0].convergence.levels = 3;
      const runtime = env();
      const trial = await runStudy(
        restored,
        saved,
        cadContentHash(saved),
        'static',
        await tableOf(saved, 'output'),
        {
          ...runtime,
          reference,
          builds: {
            ...runtime.builds,
            mesher: reference ? 'tetgen-0.8.4' : runtime.builds.mesher,
            solver: 'geometry-fem/SuperLU',
          },
          remote: {
            name: 'local SciPy',
            limits: { nodes: 75000, elements: 40000 },
            solve: async (input) => direct(input),
          },
        },
      );
      if (process.env.CAD_VERIFY)
        process.stderr.write(
          JSON.stringify({ ...trial, fields: undefined, mapping: undefined }) + '\n',
        );
      expect(trial.failure, JSON.stringify(trial.failure)).toBeUndefined();
      expect(trial.levels).toHaveLength(3);
      for (const l of trial.levels) {
        expect(l.checks.every((c) => c.pass)).toBe(true);
        expect(l.metrics['reaction-force']).toBeCloseTo(500, 4);
        expect(l.boundaryAudit?.volume).toBeCloseTo(19104.372229797067, 5);
        if (!reference) {
          expect(l.boundaryAudit?.deviation).toBeGreaterThan(0);
          expect(l.boundaryAudit?.deviation).toBeLessThanOrEqual(0.3);
          continue;
        }
        expect(l.boundaryAudit?.misesEdge).toBeDefined();
        expect(l.boundaryAudit?.principalEdge).toBeDefined();
        expect(l.boundaryAudit?.deviation).toBe(0);
        expect(l.checks.find((c) => c.name === 'quality')?.detail).toContain(
          'constrained reference',
        );
      }
    },
    1800000,
  );

  it('optimizes an axial bar on fresh OCCT tables and Netgen meshes and replays the verified minimum', async () => {
    const { cad, doc } = optimizationFixture();
    const base = { cad, analysis: doc, analysisId: 'analysis', analysisVersion: 'v1' };
    const result = await optimizeCad(
      {
        schemaVersion: 1,
        cad: doc.source,
        analysis: {
          artifactId: 'analysis',
          versionId: 'v1',
          contentHash: simulationContentHash(doc),
        },
        studyId: 'static',
        minimize: 'max-displacement',
        limits: [],
        search: {
          kind: 'pattern',
          seed: 42,
          samples: 1,
          rounds: 1,
          variables: [{ parameterId: 'L', min: 54, max: 66, unit: 'mm' }],
        },
      },
      base,
      async (batch) => {
        const replies = [];
        for (const item of batch) {
          const started = performance.now();
          const table = await tableOf(item.cad, 'bar');
          const reply = await evaluateOptimizationCandidate(item, table, env());
          if (reply.status === 'success' && process.env.CAD_STUDY_TIMINGS === '1')
            process.stderr.write(
              JSON.stringify({
                values: item.values,
                ms: performance.now() - started,
                levels: reply.run.levels,
              }) + '\n',
            );
          expect(reply.status).toBe('success');
          replies.push(reply);
        }
        return replies;
      },
    );
    expect(result.points).toHaveLength(3);
    const point = bestOptimizationPoint(result)!;
    expect(point.values).toEqual([54]);
    const { req } = optimizationProposal(result, result.points.indexOf(point), base);
    expect(req.contentHash).toBe(point.contentHash);
    if (point.status === 'success') {
      const metrics = point.run.levels.at(-1)!.metrics;
      expect(metrics['reaction-force']).toBeCloseTo(500, 4);
      expect(metrics['max-displacement']! / ((500 * 54) / (400 * 210000))).toBeCloseTo(1, 1);
    }
  }, 600000);

  it('compares exact tension and a notched thin bar with independent boundary trials', async () => {
    const { doc, cad } = optimizationFixture();
    doc.materials.find((m) => m.id === doc.materialId)!.poissonsRatio = 0;
    doc.studies[0].convergence = {
      levels: 3,
      metrics: ['max-displacement', 'max-von-mises'],
      tolerance: 0.02,
    };
    const smooth = await runStudy(
      doc,
      cad,
      cadContentHash(cad),
      'static',
      await tableOf(cad, 'bar'),
      env(),
    );
    expect(smooth.status.status, JSON.stringify(smooth.status)).toBe('verified');
    for (const l of smooth.levels) expect(l.metrics['max-von-mises']).toBeCloseTo(500 / 400, 4);
    const mat = doc.materials.find((m) => m.id === doc.materialId)!;
    expect(smooth.levels[2].metrics['max-displacement']).toBeCloseTo(
      (1.25 * 60) / mat.youngsModulus,
      7,
    );
    const mesh = boxTetMesh({ type: 'tet4', size: [60, 20, 4], divisions: [6, 2, 1] });
    const selected = selectShell(mesh, Array(72).fill(1), new Set(), 4800, {
      threshold: 0.5,
      fraction: 1,
      iterations: 1,
    });
    const shell = selected.shell;
    for (const p of shell.vertices) if (p[2] === 4 && p[0] === 30 && p[1] === 10) p[2] = 3;
    const built = applyCadOperation(cad, insertFacetSolid(shell, 'thin')),
      hash = cadContentHash(built);
    const table = await tableOf(built, 'thin');
    const rows: MappingRow[] = ['fix-left', 'tip-load'].map((owner, i) => ({
      owner,
      path: owner,
      kind: 'face',
      status: 'resolved',
      analysis: [i],
      stage: 'mesh',
    }));
    const next = reanalysis(
      { ...doc.source, bodyId: 'thin', contentHash: hash },
      doc,
      'static',
      rows,
      selected.origins,
      table,
      'thin-placement',
    );
    next.mesh.minSize = 1;
    next.mesh.size = 8;
    const results = [];
    for (const facetToleranceMm of [0, 0.1, 0.3]) {
      results.push(
        await runStudy(
          { ...next, mesh: { ...next.mesh, facetToleranceMm } },
          built,
          hash,
          'static',
          table,
          env(),
        ),
      );
    }
    const report = compareBoundaries(results, 0.02);
    if (process.env.CAD_VERIFY)
      process.stderr.write(
        JSON.stringify({ thin: report.map((r) => [r.status, r.levels.map((l) => l.metrics)]) }) +
          '\n',
      );
    for (const r of report) {
      expect(r.levels.length, JSON.stringify(r.reason)).toBe(3);
      expect(r.levels[2].metrics['reaction-force']).toBeCloseTo(500, 3);
    }
    expect(cadContentHash(built)).toBe(hash);
  }, 900000);
  it('checks OCCT section thickness across the threshold and keeps oblique exits unknown', async () => {
    const inspect = async (s: FacetShell) => {
      const doc = applyCadOperation(f01Empty(), insertFacetSolid(s, 'section'));
      const copy = JSON.parse(JSON.stringify(doc));
      const result = await evaluateCad(oc, copy, cadContentHash(copy));
      expect(result.evaluation.status).toBe('ok');
      return result.meshes.find((m) => m.bodyId === 'section' && !m.lod)!;
    };
    const plate = materialShell(
      boxTetMesh({ type: 'tet4', size: [10, 10, 2], divisions: [1, 1, 1] }),
      Array(6).fill(1),
      0.5,
    );
    const flat = await inspect(plate);
    const rows = [];
    for (const threshold of [1.99, 2, 2.01]) {
      const report = inspectCadWall(flat, threshold);
      const broad = report.regions.filter((r) => Math.abs(r.areaMm2 - 50) < 1e-6);
      expect(broad).toHaveLength(4);
      expect(report.regions.reduce((n, r) => n + r.samples, 0)).toBe(report.samples);
      for (const region of broad) {
        expect(region.lowerBoundMm).toBeCloseTo(2, 6);
        expect(region.sampleMinimum).toBeCloseTo(2, 6);
        expect(region.reason).toBe(threshold > 2 ? 'thin' : 'bounded');
        expect(region.samples).toBeGreaterThan(4);
      }
      rows.push({ threshold, broad });
    }
    for (const p of plate.vertices) if (p[0] === 10 && p[2] === 2) p[2] += 6;
    const slope = inspectCadWall(await inspect(plate), 2);
    const unknown = slope.regions.filter((r) => r.reason === 'no-opposite');
    expect(unknown.length).toBeGreaterThan(0);
    expect(unknown.every((r) => r.lowerBoundMm === null && slope.unverified.includes(r.face))).toBe(
      true,
    );
    if (process.env.CAD_VERIFY)
      process.stderr.write(JSON.stringify({ sections: rows, unknown }) + '\n');
  }, 180000);
  it('samples a dent outside triangle centres and a curved wall on OCCT output', async () => {
    const mesh = boxTetMesh({ type: 'tet4', size: [10, 10, 2], divisions: [2, 2, 1] });
    const dent = materialShell(mesh, Array(24).fill(1), 0.5);
    for (const p of dent.vertices) if (p[0] === 5 && p[1] === 5 && p[2] === 2) p[2] = 1.5;
    const wall = async (s: FacetShell, minimum: number) => {
      const part = applyCadOperation(f01Empty(), insertFacetSolid(s, 'wall'));
      const { evaluation, meshes } = await evaluateCad(oc, part, cadContentHash(part));
      expect(evaluation.status).toBe('ok');
      return inspectCadWall(meshes.find((m) => m.bodyId === 'wall' && !m.lod)!, minimum);
    };
    // The bottom centre and all coarse top centroids miss the 0.24 mm V groove.
    const groove = materialShell(
      boxTetMesh({ type: 'tet4', size: [10, 10, 2], divisions: [4, 1, 1] }),
      Array(24).fill(1),
      0.5,
    );
    for (const p of groove.vertices) {
      if (p[0] === 2.5) p[0] = 4.88;
      if (p[0] === 7.5) p[0] = 5.12;
      if (p[0] === 5 && p[2] === 2) p[2] = 1.5;
    }
    const narrow = await wall(groove, 1.6);
    expect(narrow.regions.every((r) => Number.isInteger(r.cadFace))).toBe(true);
    const top = narrow.tessellation.vertices.filter((p) => p[2] > 1);
    expect(Math.min(...top.map((p) => p[2]))).toBeCloseTo(1.5, 5);
    expect(narrow.thin.length + narrow.unverified.length).toBeGreaterThan(0);
    expect(narrow.unverifiedAreaMm2).toBeGreaterThan(0);
    expect(inspectThickness(dent, 1.6).thin).toHaveLength(0);
    const measured = await wall(dent, 1.6);
    expect(measured.minimumHit!.distance).toBeCloseTo(1.5, 1);
    expect(measured.regions.some((r) => r.reason === 'thin' || r.reason === 'depth')).toBe(true);
    expect(measured.thin.length).toBeGreaterThan(0);
    const grid = boxTetMesh({ type: 'tet4', size: [9, 9, 2], divisions: [3, 3, 1] });
    const curved = materialShell(grid, Array(54).fill(1), 0.5);
    for (const p of curved.vertices) if (p[2] === 2 && p[0] % 9 && p[1] % 9) p[2] -= 0.2;
    curved.fit = [0.4, 10];
    const actual = await wall(curved, 1.9);
    expect(actual.minimumHit!.distance).toBeGreaterThan(1.65);
    expect(actual.minimumHit!.distance).toBeLessThan(1.9);
    if (process.env.CAD_VERIFY)
      process.stderr.write(
        JSON.stringify({ dent: measured.minimumHit, curved: actual.minimumHit }) + '\n',
      );
  }, 180000);

  it('keeps a tunnel, cavity and overhang through reduction and OCCT reload', async () => {
    const mesh = boxTetMesh({ type: 'tet4', size: [42, 42, 4], divisions: [42, 42, 4] });
    const density = Array.from({ length: 42 * 42 * 4 * 6 }, (_, e) => {
      const cell = Math.floor(e / 6),
        x = cell % 42,
        y = Math.floor(cell / 42) % 42,
        z = Math.floor(cell / 1764);
      const hole = x >= 5 && x < 9 && y >= 5 && y < 9;
      const cavity = x >= 20 && x < 24 && y >= 20 && y < 24 && z > 0 && z < 3;
      return hole || cavity || (x >= 39 && z < 3) ? 0 : 1;
    });
    // Boundary of the occupied cells, with an analytic volume. Cancel
    // internal faces before applying the same reducer as the SIMP path.
    const free = new Map<string, Vec3>();
    density.forEach((keep, e) => {
      if (!keep) return;
      for (const ids of localFaces) {
        const face = ids.map((k) => mesh.elements[4 * e + k]) as Vec3;
        const key = face
          .slice()
          .sort((a, b) => a - b)
          .join();
        if (!free.delete(key)) free.set(key, face);
      }
    });
    const index = new Map<number, number>();
    const triangles = [...free.values()].map(
      (face) =>
        face.map((n) => {
          if (!index.has(n)) index.set(n, index.size);
          return index.get(n)!;
        }) as Vec3,
    );
    const source = {
      triangles,
      vertices: [...index.keys()].map(
        (n) => Array.from(mesh.nodes.slice(n * 3, n * 3 + 3)) as Vec3,
      ),
    };
    const locked = new Set<number>();
    source.vertices.forEach(([x], i) => {
      if (x === 0) locked.add(i);
    });
    const reduced = simplifyFacets(source, locked, 8192, 0, 0.00001);
    expect(reduced.before).toBeGreaterThan(8192);
    expect(reduced.topology).toEqual({ shells: 2, handles: 1 });
    expect(reduced.originalTopology).toEqual(reduced.topology);
    expect(reduced.protectedFaces).toBe(42 * 4 * 2);
    expect(() => simplifyFacets(source, locked, 8192, 0, 0.00001, 1.01)).toThrow(
      'simplification-tolerance: wall',
    );
    for (const candidate of [source, reduced.shell]) {
      const inspection = inspectThickness(candidate, 1.01);
      expect(inspection.minimumHit?.distance).toBeCloseTo(1, 6);
      expect(inspection.thin.length).toBeGreaterThan(0);
    }
    expect(reduced.maxDeviation).toBe(0);
    expect(reduced.delta).toBeLessThan(1e-6);
    const cad = applyCadOperation(f01Empty(), insertFacetSolid(reduced.shell, 'overhang'));
    const saved = JSON.parse(JSON.stringify(cad));
    const output = await evaluateCad(oc, saved, cadContentHash(saved), {
      analysisSurface: { bodyId: 'overhang', deflectionMm: 0.1, clampDeflection: true },
    });
    if (output.evaluation.status !== 'ok') throw Error(output.evaluation.code);
    const surface = output.analysisSurface;
    if (!surface || !('surface' in surface)) throw Error('missing analysis surface');
    const report = meshSurfaceReport(fem, surface.surface, {
      type: 'tet10',
      size: 3,
      minSize: 0.5,
      grading: 1.5,
    });
    expect(report.mesh.elements.length).toBeGreaterThan(0);
    const solid = output.evaluation.bodies.overhang;
    if (solid?.kind !== 'solid') throw Error('missing solid');
    expect(solid.volumeMm3).toBeCloseTo(density.reduce<number>((a, b) => a + b, 0) / 6, 5);
    if (process.env.CAD_VERIFY)
      process.stderr.write(
        JSON.stringify({
          before: reduced.before,
          topology: reduced.topology,
          protectedFaces: reduced.protectedFaces,
          after: reduced.after,
          volume: solid.volumeMm3,
          tets: report.mesh.elements.length / 10,
        }) + '\n',
      );
  }, 900000);
  it('sews a curved over-budget shell after constrained reduction', async () => {
    const mesh = boxTetMesh({ type: 'tet4', size: [45, 45, 1], divisions: [45, 45, 1] });
    for (let i = 0; i < mesh.nodes.length; i += 3) {
      const x = mesh.nodes[i] - 22,
        y = mesh.nodes[i + 1] - 22;
      mesh.nodes[i + 2] += 0.0003 * (x * x + y * y);
    }
    const result = selectShell(mesh, Array(45 * 45 * 6).fill(1), new Set(), 2025, {
      threshold: 0.5,
      fraction: 1,
      iterations: 1,
      simplify: true,
      deviation: 0.005,
      volumeTolerance: 1,
    });
    expect(result.reduction?.before).toBe(8460);
    expect(result.reduction?.maxDeviation).toBeGreaterThan(0);
    const built = applyCadOperation(f01Empty(), insertFacetSolid(result.shell, 'curved'));
    const hash = cadContentHash(built),
      saved = JSON.parse(JSON.stringify(built));
    expect(cadContentHash(saved)).toBe(hash);
    const { evaluation } = await evaluateCad(oc, saved, hash);
    if (evaluation.status !== 'ok') throw Error(evaluation.code);
    const body = evaluation.bodies.curved;
    if (body.kind !== 'solid') throw Error('solid');
    expect(Math.abs(body.volumeMm3 - 2025)).toBeLessThan(1);
    if (process.env.CAD_VERIFY)
      process.stderr.write(
        JSON.stringify({ reduction: result.reduction, actual: body.volumeMm3 }) + '\n',
      );
  }, 900000);
  it('classifies voids and disjoint regions and regenerates fitted solids', async () => {
    const box = (size: number, offset: number) => {
      const mesh = boxTetMesh({ type: 'tet4', size: [size, size, size], divisions: [1, 1, 1] });
      const s = materialShell(mesh, Array(6).fill(1), 0.5);
      for (const p of s.vertices) for (let k = 0; k < 3; k++) p[k] += offset;
      return s;
    };
    const combine = (inner: boolean) => {
      const a = box(10, 0),
        b = box(2, inner ? 4 : 12);
      for (const t of b.triangles) {
        if (inner) t.reverse();
        a.triangles.push(t.map((j) => j + a.vertices.length) as Vec3);
      }
      a.vertices.push(...b.vertices);
      return a;
    };
    async function check(s: FacetShell, volumes: number[]) {
      const input = f01Empty();
      const op = insertFacetSolid(s, 'part');
      const built = applyCadOperation(input, op),
        doc = JSON.parse(JSON.stringify(built));
      expect(cadContentHash(doc)).toBe(cadContentHash(built));
      const { evaluation, meshes } = await evaluateCad(oc, doc, cadContentHash(doc));
      if (evaluation.status !== 'ok') throw Error(JSON.stringify(evaluation));
      expect(Object.keys(evaluation.bodies)).toHaveLength(volumes.length);
      volumes.forEach((vol, i) => {
        const id = i ? 'part-' + i : 'part';
        const body = evaluation.bodies[id];
        if (body?.kind !== 'solid') throw Error('solid');
        expect(body.volumeMm3).toBeCloseTo(vol, 4);
        const table = meshes.find((m) => m.bodyId === id && !m.lod)!.topology;
        expect(table.faces.every((f) => f.name)).toBe(true);
        const wall = inspectCadWall(meshes.find((m) => m.bodyId === id && !m.lod)!, 2.1);
        if (vol === 200) expect(wall.minimumHit?.distance).toBeCloseTo(2, 5);
        if (vol === 992) expect(wall.minimumHit?.distance).toBeCloseTo(4, 5);
        if (s.fit) expect(wall.samples).toBeGreaterThan(0);
      });
    }
    // Two sloping roofs. The centre of their shared edge passes (14.42 degrees)
    // but the high end reaches 21.97 degrees. Keep the closed faceted source.
    const roof = materialShell(
      boxTetMesh({ type: 'tet4', size: [20, 10, 4], divisions: [2, 1, 1] }),
      Array(12).fill(1),
      0.5,
    );
    for (const p of roof.vertices)
      if (p[2] === 4)
        p[2] = [
          [5.3, 4.9, 3.3],
          [4.1, 5.7, 3.4],
        ][p[1] / 10][p[0] / 10];
    const verifyRoof = (shape: FacetShell) =>
      expect(() => fitFacets(shape, 1, 300)).toThrow('fit-normal: 3,5 t=1');
    verifyRoof(roof);
    await check(roof, [(50 * (15.9 + 15.1 + 11.6 + 14)) / 3]);
    verifyRoof(JSON.parse(JSON.stringify(roof)));
    await check(combine(true), [992]);
    await check(combine(false), [1000, 8]);
    const plateMesh = boxTetMesh({ type: 'tet4', size: [10, 10, 2], divisions: [5, 5, 1] });
    const plate = materialShell(plateMesh, Array(150).fill(1), 0.5);
    const reduced = simplifyFacets(plate, new Set(), 100);
    await check(reduced.shell, [200]);
    const thickness = inspectThickness(reduced.shell, 2.1);
    expect(thickness.thin.length).toBeGreaterThan(0);
    expect(thickness.thin.every((i) => Math.abs(thickness.values[i]! - 2) < 1e-8)).toBe(true);
    const flat = box(10, 0);
    flat.fit = [1e-6, 1e-6];
    await check(flat, [1000]);
    const cyl: FacetShell = {
      vertices: [
        [0, 0, 0],
        [0, 0, 10],
      ],
      triangles: [],
      fit: [0.1, 20],
    };
    const n = 32;
    for (let i = 0; i < n; i++) {
      const t = (i * Math.PI * 2) / n,
        x = 5 * Math.cos(t),
        y = 5 * Math.sin(t);
      cyl.vertices.push([x, y, 0], [x, y, 10]);
      const a = 2 + 2 * i,
        b = 2 + 2 * ((i + 1) % n);
      cyl.triangles.push([0, b, a], [1, a + 1, b + 1], [a, b, b + 1], [a, b + 1, a + 1]);
    }
    expect(() => fitFacets(cyl, 0.001, 20)).toThrow('fit-tolerance');
    await check(cyl, [250 * Math.PI]);
    const tilted = structuredClone(cyl);
    tilted.vertices = tilted.vertices.map(([x, y, z]) => [
      3 + x,
      4 + 0.8 * y - 0.6 * z,
      2 + 0.6 * y + 0.8 * z,
    ]);
    expect(fitFacets(tilted, 0.1, 20).kind).toBe('cylinder');
    await check(tilted, [250 * Math.PI]);
    const folded = box(10, 0);
    for (const p of folded.vertices)
      if (p[2] === 10) {
        p[0] += 2;
        if (p[1] === 10 && p[0] > 10) p[2] += 0.2;
      }
    folded.fit = [0.1, 10];
    const restored = fitFacets(folded, ...folded.fit);
    expect(fitFacets(JSON.parse(JSON.stringify(folded)), ...folded.fit)).toEqual(restored);
    expect(restored.kind).toBe('patches');
    expect(restored.seams?.gap).toBeLessThan(1e-8);
    expect(restored.seams!.angleBoundDeg).toBeGreaterThanOrEqual(
      restored.seams!.maxAngleDeg - 1e-8,
    );
    expect(restored.seams?.ridge).toBeGreaterThan(0);
    await check(folded, [restored.volume]);
    const grid = boxTetMesh({ type: 'tet4', size: [9, 9, 3], divisions: [3, 3, 1] });
    const patch = materialShell(grid, Array(54).fill(1), 0.5);
    for (const p of patch.vertices) if (p[2] === 3 && p[0] % 9 && p[1] % 9) p[2] += 0.3;
    patch.fit = [0.4, 10];
    const fit = fitFacets(patch, ...patch.fit);
    expect(fit.kind).toBe('spline');
    expect(fit.faces.length).toBe(patch.triangles.length);
    await check(patch, [fit.volume]);
  }, 240000);

  it('transfers merged faces, exact edge chains and multiple saved output bodies', async () => {
    const { doc, cad } = optimizationFixture();
    const mesh = boxTetMesh({ type: 'tet10', size: [60, 20, 20], divisions: [1, 1, 1] });
    const { shell, origins } = selectShell(mesh, Array(6).fill(1), new Set(), 24000, {
      threshold: 0.5,
      fraction: 1,
      iterations: 1,
    });
    const rows: MappingRow[] = ['fix-left', 'tip-load'].map((owner, i) => ({
      owner,
      path: owner,
      kind: 'face',
      status: 'resolved',
      analysis: [i],
      stage: 'mesh',
    }));
    shell.fit = [0.01, 0.1];
    const fitted = applyCadOperation(cad, insertFacetSolid(shell, 'part'));
    const table = await tableOf(fitted, 'part');
    const source = { ...doc.source, bodyId: 'part', contentHash: cadContentHash(fitted) };
    const transfer = (mapping: MappingRow[]) =>
      reanalysis(source, doc, 'static', mapping, origins, table, 'part-placement', {
        mesh,
        shell,
        names: fitFacets(shell, ...shell.fit!).faces,
        tables: new Map(),
      });
    const merged = transfer(rows);
    expect(merged.constraints[0].targets).toHaveLength(1);
    const edge = transfer([rows[0], { ...rows[1], kind: 'edge', analysis: [5] }]);
    expect(edge.loads[0]).toMatchObject({ targets: [{ kind: 'edge' }] });
    const again = await runStudy(edge, fitted, source.contentHash, 'static', table, env());
    expect(again.levels.length, JSON.stringify(again.failure)).toBe(2);
    expect(again.levels[1].metrics['reaction-force']).toBeCloseTo(500, 3);
    delete shell.fit;
    const n = shell.vertices.length;
    shell.vertices.push(...shell.vertices.map(([x, y, z]): Vec3 => [x, y + 30, z]));
    shell.triangles.push(...shell.triangles.map((t) => t.map((i) => i + n) as Vec3));
    const multi = applyCadOperation(cad, insertFacetSolid(shell, 'pair'));
    const hash = cadContentHash(multi);
    const tables = new Map([['pair-1', await tableOf(multi, 'pair-1')]]);
    const pair = await tableOf(multi, 'pair');
    const next = reanalysis(
      { ...source, bodyId: 'pair', contentHash: hash },
      doc,
      'static',
      rows,
      [...origins, ...origins],
      pair,
      'pair-placement',
      { mesh, shell, tables },
    );
    expect(next.bodies?.map((x) => x.bodyId)).toEqual(['pair-1']);
    expect(next.constraints[0].targets.filter((x) => x.body === 'pair-1')).toHaveLength(2);
    const multiRun = await runStudy(next, multi, hash, 'static', pair, env(), tables);
    expect(multiRun.levels.length, JSON.stringify(multiRun.failure)).toBe(2);
    expect(multiRun.levels[1].metrics['reaction-force']).toBeCloseTo(500, 3);
  }, 300000);
  it('rechecks split face loads on a reconstructed bar without analysing the overlapping source', async () => {
    const { cad, doc } = optimizationFixture();
    const mesh = boxTetMesh({ type: 'tet4', size: [60, 20, 20], divisions: [3, 1, 1] });
    const field = selectShell(mesh, Array(18).fill(1), new Set(), 24000, {
      threshold: 0.5,
      fraction: 1,
      iterations: 1,
    });
    const result = applyCadOperation(cad, insertFacetSolid(field.shell, 'output'));
    const table = await tableOf(result, 'output');
    const source = {
      ...doc.source,
      versionId: 'v2',
      bodyId: 'output',
      contentHash: cadContentHash(result),
    };
    const mapping: MappingRow[] = ['fix-left', 'tip-load'].map((owner, i) => ({
      owner,
      path: owner,
      kind: 'face',
      status: 'resolved',
      analysis: [i],
      stage: 'mesh',
    }));
    const transfer = (rows: MappingRow[]) =>
      reanalysis(source, doc, 'static', rows, field.origins, table, 'output-placement');
    expect(() => transfer([])).toThrow('missing-target');
    expect(() => transfer([{ ...mapping[0], status: 'ambiguous' }, mapping[1]])).toThrow(
      'ambiguous-target',
    );
    const next = transfer(mapping);
    expect(next.constraints[0].targets.length).toBe(2);
    expect(next.bodies).toBeUndefined();
    const again = await runStudy(next, result, cadContentHash(result), 'static', table, env());
    // Split targets transfer correctly, but peak stress is mesh sensitive at the fixed end.
    expect(again.status.status).toBe('reference');
    expect(again.status.reasons).toEqual([expect.stringContaining('convergence: max-von-mises')]);
    expect(again.levels).toHaveLength(2);
    expect(again.levels.every((level) => level.checks.every((c) => c.pass))).toBe(true);
    const adaptive = structuredClone(next);
    adaptive.studies[0].convergence.levels = 3;
    adaptive.mesh.refinePeak = true;
    const refined = await runStudy(
      adaptive,
      result,
      cadContentHash(result),
      'static',
      table,
      env(),
    );
    expect(refined.levels.length, JSON.stringify(refined.failure)).toBe(3);
    expect(trend(refined.levels).drift).toHaveLength(2);
    // Exercise the actual panel and its downloadable evidence with the solver output.
    const markup = renderToStaticMarkup(
      createElement(StrengthPanel, { doc: adaptive, run: refined, id: 'static', tolerance: 0.02 }),
    );
    expect(markup).toContain('ピーク移動');
    expect(markup).toContain('判定保留');
    const encoded = markup.match(/data:application\/json;charset=utf-8,([^"]+)/);
    expect(encoded).not.toBeNull();
    const snapshot = JSON.parse(decodeURIComponent(encoded![1]));
    expect(snapshot.growth.steps).toEqual(['moved', 'moved']);
    expect(snapshot.holds).toContain('unresolved-peak');
    expect(snapshot.result.factor).toBeUndefined();
    expect(snapshot.comparison[0].levels).toEqual(JSON.parse(JSON.stringify(refined.levels)));
    if (process.env.CAD_VERIFY)
      process.stderr.write(JSON.stringify({ splitPanel: snapshot }) + '\n');
    if (process.env.CAD_VERIFY)
      process.stderr.write(
        JSON.stringify({
          split: refined.levels.map((l) => [l.metrics, l.trace?.slice(0, 7)]),
          trend: trend(refined.levels),
        }) + '\n',
      );
    const undone = await runStudy(next, cad, cadContentHash(cad), 'static', table, env());
    expect(undone.status.status).toBe('failed');
  }, 300000);
  it(
    'reconstructs a verified axial bar from Netgen densities into a separate OCCT solid',
    async () => {
      const { cad, doc } = optimizationFixture();
      const table = await tableOf(cad, 'bar');
      let input: ElasticInput | undefined;
      const run = await runStudy(doc, cad, cadContentHash(cad), 'static', table, {
        ...env(),
        onStaticInput: (v) => {
          input = v;
        },
      });
      expect(run.status.status, JSON.stringify(run.status.reasons)).toBe('verified');
      const start = performance.now();
      const field = topologyResult(input!, {
        fraction: 0.8,
        threshold: 0.5,
        iterations: 150,
        automatic: true,
        tolerance: 0.01,
      });
      const solveMs = performance.now() - start;
      expect(field.history.at(-1)!).toBeLessThan(field.history[0]);
      expect(field.shell, field.diagnostic).toBeDefined();
      const op = insertFacetSolid(field.shell!, 'output');
      const result = applyCadOperation(cad, op);
      const { evaluation, meshes } = await evaluateCad(oc, result, cadContentHash(result));
      if (evaluation.status !== 'ok') throw Error(evaluation.code);
      const b = evaluation.bodies.output;
      if (b?.kind !== 'solid') throw Error('no solid');
      expect(b.volumeMm3).toBeGreaterThan(0);
      expect(b.volumeMm3).toBeLessThan(60 * 20 * 20);

      if (!field.shell) throw Error(field.diagnostic);
      const raw = selectShell(
        input!.mesh,
        field.density,
        new Set(field.preserve),
        field.designVolume,
        { ...field.options, automatic: false },
      );
      expect(raw.fraction).toBeCloseTo(0.909, 2);
      expect(Math.abs(b.volumeMm3 / 24000 - 0.8)).toBeLessThanOrEqual(0.01);
      if (process.env.CAD_VERIFY)
        process.stderr.write(
          JSON.stringify({
            threshold: field.threshold,
            shell: field.fraction,
            volume: b.volumeMm3,
            raw: raw.fraction,
            facets: field.shell.triangles.length,
          }) + '\n',
        );
      const target = meshes.find((m) => m.bodyId === 'output' && !m.lod)!.topology;
      const next = reanalysis(
        { ...doc.source, versionId: 'v2', bodyId: 'output', contentHash: cadContentHash(result) },
        doc,
        'static',
        run.mapping,
        field.origins,
        target,
        'output-placement',
      );
      expect(next.runs).toBeUndefined();
      const again = await runStudy(next, result, cadContentHash(result), 'static', target, env());
      if (process.env.CAD_VERIFY)
        process.stderr.write(
          JSON.stringify({ levels: again.levels, status: again.status, failure: again.failure }) +
            '\n',
        );
      expect(again.status.status, JSON.stringify([again.failure, again.status.reasons])).toBe(
        'verified',
      );
      expect(again.levels).toHaveLength(2);
      expect(again.levels[1].elements).toBeGreaterThan(again.levels[0].elements);
      for (const level of again.levels) {
        expect(level.checks.every((c) => c.pass)).toBe(true);
        expect(level.checks.find((c) => c.name === 'quality')?.detail).toContain('facet remesh');
        expect(level.metrics['reaction-force']).toBeCloseTo(500, 3);
        expect(level.metrics['max-von-mises']).toBeGreaterThan(0);
        expect(level.metrics['max-displacement']).toBeGreaterThan(0);
      }
      for (const metric of ['max-displacement', 'max-von-mises'] as const)
        expect(again.status.changes[metric]).toBeLessThanOrEqual(0.02);
      const trials = [again];
      for (const facetToleranceMm of [0, 0.1]) {
        const trial = await runStudy(
          { ...next, mesh: { ...next.mesh, facetToleranceMm } },
          result,
          cadContentHash(result),
          'static',
          target,
          env(),
        );
        trials.push(trial);
      }
      if (process.env.CAD_EXACT === '1') {
        const shell = field.shell;
        const protectedFaces = shell.triangles.flatMap((t, i) =>
          [0, 60].some((x) => t.every((j) => shell.vertices[j][0] === x)) ? [i] : [],
        );
        expect(protectedFaces).toHaveLength(112);
        // Follow the observed third-level maximum of this fixed sharp fixture.
        const follow = process.env.CAD_FOLLOW_PEAK === '1';
        const prepared = spawnSync('python3', ['scripts/fem-mesher/reference.py'], {
          input: JSON.stringify({
            ...shell,
            protected: protectedFaces,
            peak: [7.9954135932686246, 5.111162504703987, 5.907221996190574],
            sizes: [0.52, 0.28],
            followPeak: follow ? [7.9220604773, 5.503537766, 5.497738489] : undefined,
          }),
          maxBuffer: 16 * 1024 * 1024,
          encoding: 'utf8',
        });
        expect(prepared.status, prepared.stderr).toBe(0);
        const reference = JSON.parse(prepared.stdout);
        if (process.env.CAD_EXACT_OUTPUT) {
          writeFileSync(process.env.CAD_EXACT_OUTPUT, prepared.stdout, { flag: 'wx' });
          writeFileSync(
            process.env.CAD_EXACT_OUTPUT + '.input.json',
            JSON.stringify({ result, next }),
            { flag: 'wx' },
          );
        }
        const saved = JSON.parse(JSON.stringify(result));
        const restored = JSON.parse(JSON.stringify(next)) as SimulationDocument;
        restored.mesh.facetToleranceMm = 0;
        restored.studies[0].convergence.levels = follow ? 4 : 3;
        const runtime = env();
        const exact = await runStudy(
          restored,
          saved,
          cadContentHash(saved),
          'static',
          await tableOf(saved, 'output'),
          {
            ...runtime,
            reference,
            builds: { ...runtime.builds, mesher: 'tetgen-0.8.4', solver: 'geometry-fem/SuperLU' },
            remote: {
              name: 'local SciPy',
              limits: { nodes: 30000, elements: 20000 },
              solve: async (input) => direct(input),
            },
          },
        );
        if (process.env.CAD_VERIFY)
          process.stderr.write(
            JSON.stringify({ ...exact, fields: undefined, mapping: undefined }) + '\n',
          );
        expect(exact.failure, JSON.stringify(exact.failure)).toBeUndefined();
        expect(exact.levels).toHaveLength(follow ? 4 : 3);
        for (const l of exact.levels) {
          expect(l.checks.every((c) => c.pass)).toBe(true);
          expect(l.boundaryAudit?.deviation).toBe(0);
          expect(l.boundaryAudit?.volume).toBeCloseTo(b.volumeMm3, 5);
          expect(l.metrics['reaction-force']).toBeCloseTo(500, 4);
          expect(l.checks.find((c) => c.name === 'quality')?.detail).toContain(
            'constrained reference',
          );
        }
        expect(exact.status.status).toBe('reference');
        expect(trend(exact.levels.slice(0, 3)).steps).toEqual(['refined', 'moved']);
        const adjusted = compareBoundaries(
          [{ ...exact, levels: exact.levels.slice(0, 3) }, again],
          0.02,
        )[1];
        expect(adjusted.relativeToReference.displacement).toBeCloseTo(0.009812, 4);
        expect(adjusted.stressDeltaMPa).toBeNull();
        expect(adjusted.principalReady).toBe(false);
      }
      const comparison = compareBoundaries(trials, 0.02);
      expect(comparison.every((c) => c.stressDeltaMPa === null)).toBe(true);
      expect(cadContentHash(result)).toBe(next.source.contentHash);
      if (process.env.CAD_VERIFY)
        process.stderr.write(
          JSON.stringify({ comparison: comparison.map((c) => [c.status, c.reason]) }) + '\n',
        );
      if (process.env.CAD_STUDY_TIMINGS === '1')
        process.stderr.write(
          JSON.stringify({
            solveMs,
            brepMs: performance.now() - start - solveMs,
            iterations: field.history.length - 1,
            elements: field.density.length,
            triangles: field.shell!.triangles.length,
            volume: b.volumeMm3,
          }) + '\n',
        );
    },
    process.env.CAD_EXACT ? 1800000 : 600000,
  );

  // VS4b (TS-2211, ST-608 #1): the plate's own analysis surface through the browser wind tunnel.
  it('runs a wind tunnel past the F02 plate on its kernel surface', async () => {
    const { cad, doc } = simulationFixture();
    doc.source.contentHash = cadContentHash(cad);
    const study = aeroStudy('tunnel');
    study.aero.browserCellMm = 5;
    study.solver.maxIterations = 400;
    doc.studies.push(study);
    const table = await tableOf(cad, 'plate');
    const run = await runStudy(doc, cad, cadContentHash(cad), 'tunnel', table, env());
    expect(run.failure, JSON.stringify(run.failure)).toBeUndefined();
    expect(run.status.status).toBe('reference');
    const [level] = run.levels;
    expect(level!.checks.every((c) => c.pass)).toBe(true);
    expect(level!.checks[0]!.detail).toMatch(/^1 closed body, \d+ triangles, lowest point 0 mm/);
    // The plate lies on the ground one cell thick: a drag pushing it downstream, not a value to
    // compare (the tunnel's numbers are checked on the sphere, TS-2201, and Ahmed, TS-2205).
    expect(level!.metrics['drag-coefficient']).toBeGreaterThan(0.3);
    expect(Number.isFinite(level!.metrics['lift-coefficient'])).toBe(true);
  }, 120_000);

  it('tracks the finite radius of the F02 bore in axial tension', async () => {
    const { cad, doc, table } = await plate();
    const force = doc.loads.find((l) => l.kind === 'force');
    if (!force || force.kind !== 'force') throw Error('missing end load');
    force.force = [500, 0, 0];
    doc.materials.find((m) => m.id === doc.materialId)!.poissonsRatio = 0;
    doc.mesh.refinePeak = true;
    doc.mesh.size = 18;
    doc.mesh.minSize = 4.5;
    doc.studies[0].convergence = {
      levels: 3,
      metrics: ['max-displacement', 'max-von-mises'],
      tolerance: 0.02,
    };
    const run = await runStudy(doc, cad, cadContentHash(cad), 'static', table, env());
    if (process.env.CAD_VERIFY)
      process.stderr.write(
        JSON.stringify({
          bore: run.levels.map((l) => [l.metrics, l.trace]),
          trend: trend(run.levels),
          failure: run.failure,
        }) + '\n',
      );
    expect(run.levels, JSON.stringify(run.failure)).toHaveLength(3);
    for (const l of run.levels) {
      expect(l.metrics['reaction-force']).toBeCloseTo(500, 3);
      expect(l.metrics['max-von-mises']).toBeGreaterThan(500 / (50 * 5));
    }
  }, 480000);
  it('bends the F02 plate: every check passes on both levels, the tip moves as a cantilever', async () => {
    const { cad, doc, table } = await plate();
    const steps: string[] = [];
    const run = await runStudy(doc, cad, cadContentHash(cad), 'static', table, {
      ...env(),
      checkpoint: (p) => void steps.push(`${p.level}:${p.step}`),
    });
    expect(run.failure, JSON.stringify(run.failure)).toBeUndefined();
    expect(run.levels).toHaveLength(2);
    for (const level of run.levels)
      for (const c of level.checks) expect(c.pass, `${c.name}: ${c.detail}`).toBe(true);
    expect(steps.slice(0, 5)).toEqual(['0:surface', '0:mesh', '0:mapping', '0:solve', '0:checks']);
    // Beam theory gives 500 × 80³ / (3 × 210 000 × 50 × 5³ / 12) = 0.780 mm; a plate 10 times as
    // wide as thick bends nearer the plate stiffness E t³ / 12 (1 − ν²), 9 % stiffer (0.710 mm);
    // the hole and shear add a little.
    const tip = run.levels[1]!.metrics['max-displacement'];
    expect(tip).toBeGreaterThan(0.71);
    expect(tip).toBeLessThan(0.85);
    expect(run.levels[1]!.metrics['reaction-force']).toBeCloseTo(500, 6);
    expect(run.levels[1]!.nodes).toBeGreaterThan(run.levels[0]!.nodes);
    expect(run.mapping.every((r) => r.status === 'resolved')).toBe(true);
    expect(run.fields!.kind === undefined && run.fields!.displacement.length).toBe(
      (run.fields as { mesh: { nodes: Float64Array } }).mesh.nodes.length,
    );
    expect(['verified', 'reference']).toContain(run.status.status);
  }, 600_000);

  it("finds the plate's natural modes on two levels, refused by a Host without modes (TS-1384, ST-199#2)", async () => {
    const { cad, doc, table } = await plate();
    // Two coarse levels (20 and 14.1 mm) within the browser's 10 000-node modal limit.
    doc.mesh = { ...doc.mesh, size: 20, minSize: 4 };
    const modal = { ...defaultModalStudy(doc), modes: 4 };
    doc.studies.push(modal);
    const steps: string[] = [];
    const run = await runStudy(doc, cad, cadContentHash(cad), modal.id, table, {
      ...env(),
      checkpoint: (p) => void steps.push(`${p.level}:${p.step}`),
    });
    expect(run.failure, JSON.stringify(run.failure)).toBeUndefined();
    expect(run.levels).toHaveLength(2);
    for (const level of run.levels) {
      expect(level.checks.map((c) => c.name).sort()).toEqual(
        ['mapping', 'mass', 'quality', 'orthogonality', 'solver'].sort(),
      );
      for (const c of level.checks) expect(c.pass, `${c.name}: ${c.detail}`).toBe(true);
    }
    expect(steps.slice(0, 5)).toEqual(['0:surface', '0:mesh', '0:mapping', '0:solve', '0:checks']);
    // A cantilever 80 long and 5 thick bends out of plane first: 1.875² / (2π L²) · t √(E / 12ρ)
    // = 653 Hz as a beam, 5 % stiffer as a plate (1 / √(1 − ν²)); the hole lowers it a little.
    const f1 = run.levels[1]!.metrics['first-frequency']!;
    expect(f1).toBeGreaterThan(600);
    expect(f1).toBeLessThan(720);
    const fields = run.fields!;
    expect(fields.kind).toBe('modal');
    if (fields.kind !== 'modal') return;
    expect(fields.modes).toHaveLength(4);
    expect(fields.modes[0]!.frequency).toBe(f1);
    for (let k = 1; k < 4; k++)
      expect(fields.modes[k]!.frequency).toBeGreaterThanOrEqual(fields.modes[k - 1]!.frequency);
    // Out of plane: the first mode moves the mass in z.
    expect(fields.modes[0]!.effectiveMass[2]).toBeGreaterThan(0.4);
    expect(fields.modes[0]!.shape.length).toBe(fields.mesh.nodes.length);
    expect(['verified', 'reference']).toContain(run.status.status);
    // A Host that solves no modal study (R3j-5c: `solveModal`) refuses it rather than send it.
    const remote = await runStudy(doc, cad, cadContentHash(cad), modal.id, table, {
      ...env(),
      remote: {
        name: 'Host',
        limits: referenceComputeLimits,
        solve: () => Promise.reject(new Error('not called')),
      },
    });
    expect(remote.failure?.code).toBe('host');
  }, 600_000);

  it('CR5a (TS-1555): an added mass on the tip face lowers the modes and counts in the mass check', async () => {
    const { cad, doc, table } = await plate();
    doc.mesh = { ...doc.mesh, size: 20, minSize: 4 };
    const modal = {
      ...defaultModalStudy(doc),
      modes: 2,
      convergence: { ...defaultModalStudy(doc).convergence, levels: 1 },
    };
    doc.studies.push(modal);
    const bare = await runStudy(doc, cad, cadContentHash(cad), modal.id, table, env());
    expect(bare.failure, JSON.stringify(bare.failure)).toBeUndefined();
    const mass = bare.levels[0]!.checks.find((c) => c.name === 'mass')!;
    const plateMass = Number(/for (\S+) t/.exec(mass.detail)![1]);
    // The plate's own mass again, on the face the fixture's force pulls.
    const force = doc.loads.find((l) => l.kind === 'force')!;
    const heavy = structuredClone(doc);
    heavy.schemaVersion = 2;
    heavy.masses = [
      {
        id: 'tip-mass',
        name: 'Tip mass',
        targets: 'targets' in force ? force.targets : [],
        mass: plateMass,
      },
    ];
    const run = await runStudy(heavy, cad, cadContentHash(cad), modal.id, table, env());
    expect(run.failure, JSON.stringify(run.failure)).toBeUndefined();
    for (const c of run.levels[0]!.checks) expect(c.pass, `${c.name}: ${c.detail}`).toBe(true);
    const check = run.levels[0]!.checks.find((c) => c.name === 'mass')!;
    expect(check.detail).toContain('t added');
    const meshMass = (d: string) => Number(/^mesh (\S+) t/.exec(d)![1]);
    expect(meshMass(check.detail)).toBeCloseTo(meshMass(mass.detail) + plateMass, 12);
    // A cantilever with its own mass at the tip: (βL / 1.875)² = (1.2479 / 1.8751)² = 0.443 of the
    // bare frequency (Euler–Bernoulli); the hole and the face's width move it a little.
    const ratio =
      run.levels[0]!.metrics['first-frequency']! / bare.levels[0]!.metrics['first-frequency']!;
    expect(ratio).toBeGreaterThan(0.4);
    expect(ratio).toBeLessThan(0.5);
  }, 600_000);

  it('conducts heat along the plate from a held end to a cooled end (TS-1389, ST-201#2)', async () => {
    const { cad, doc, table } = await plate();
    // The support's face (x = 0) held at 400 K; the loaded end (x = 80) cooled by 300 K air.
    const fixed = doc.constraints[0]!;
    const loaded = doc.loads[0]! as { targets: typeof fixed.targets };
    doc.constraints.push({
      id: 'hot',
      name: 'Hot end',
      kind: 'temperature',
      targets: fixed.targets,
      temperature: 400,
    });
    doc.loads.push({
      id: 'air',
      name: 'Air',
      kind: 'convection',
      targets: loaded.targets,
      coefficient: 0.1,
      ambient: 300,
    });
    const thermal = defaultThermalStudy(doc);
    doc.studies.push(thermal);
    const run = await runStudy(doc, cad, cadContentHash(cad), thermal.id, table, env());
    expect(run.failure, JSON.stringify(run.failure)).toBeUndefined();
    expect(run.levels).toHaveLength(2);
    for (const level of run.levels)
      for (const c of level.checks) expect(c.pass, `${c.name}: ${c.detail}`).toBe(true);
    // In one dimension q = (400 − 300) / (L / k + 1 / h) = 100 / (1.6 + 10) = 8.62 kW/m², so the
    // cooled end is at 300 + q / h = 386.2 K; the hole narrows the path and lowers it a little.
    const fields = run.fields!;
    if (fields.kind !== 'thermal') throw new Error('not thermal');
    const t = Array.from(fields.temperature);
    expect(Math.max(...t)).toBeCloseTo(400, 9);
    expect(Math.min(...t)).toBeGreaterThan(383);
    expect(Math.min(...t)).toBeLessThan(386.3);
    expect(run.levels[1]!.metrics['max-temperature']).toBeCloseTo(400, 9);
    expect(['verified', 'reference']).toContain(run.status.status);
    // Without a conductivity it is refused before meshing.
    delete doc.materials[0]!.conductivity;
    const none = await runStudy(doc, cad, cadContentHash(cad), thermal.id, table, env());
    expect(none.failure?.code).toBe('material-missing');
  }, 600_000);

  it('checks a pressure against ∫ p n dA and holds a roller on an axis plane', async () => {
    const { cad, doc, table } = await plate();
    const tip = doc.loads[0]!;
    const fixed = doc.constraints[0]!;
    const next: SimulationDocument = {
      ...doc,
      loads: [
        {
          id: 'push',
          name: 'Push',
          kind: 'pressure',
          targets: 'targets' in tip ? tip.targets : [],
          pressure: 2,
        },
      ],
      constraints: [
        { ...fixed, kind: 'roller' },
        { id: 'pin', name: 'Pin', kind: 'fixed', targets: fixed.targets },
      ],
      studies: [
        {
          ...doc.studies[0]!,
          loadIds: ['push'],
          constraintIds: [fixed.id, 'pin'],
          convergence: { ...doc.studies[0]!.convergence, levels: 1 },
        },
      ],
    };
    const run = await runStudy(next, cad, cadContentHash(cad), 'static', table, env());
    expect(run.failure).toBeUndefined();
    const load = run.levels[0]!.checks.find((c) => c.name === 'load')!;
    expect(load.pass, load.detail).toBe(true);
    // 2 MPa on the 50 × 5 end face: 500 N into the body.
    // The pressure's resultant carries the mesh's area error (0.5 % allowed).
    expect(Math.abs(run.levels[0]!.metrics['reaction-force']! / 500 - 1)).toBeLessThan(0.005);
    expect(run.status.status).toBe('reference');
  }, 600_000);

  it('refuses a force on faces and edges at once and a roller on a curved face', async () => {
    const { cad, doc, table } = await plate();
    const tip = doc.loads[0]!;
    const fixed = doc.constraints[0]!;
    if (!('targets' in tip) || !('targets' in fixed)) throw new Error('fixture');
    const featureId = tip.targets[0]!.ref.featureId;
    const one = {
      ...doc,
      studies: [{ ...doc.studies[0]!, convergence: { ...doc.studies[0]!.convergence, levels: 1 } }],
    };
    const mixed: SimulationDocument = {
      ...one,
      loads: [
        {
          ...tip,
          targets: [
            ...tip.targets,
            { kind: 'edge', ref: topologyRefOf(table, 'edge', 0, featureId) },
          ],
        },
      ],
    };
    const r1 = await runStudy(mixed, cad, cadContentHash(cad), 'static', table, env());
    expect(r1.failure).toMatchObject({ code: 'load-targets-mixed', level: 0 });
    // The hole's wall: the one face whose centroid is inside the plate, off its six planes.
    const wall = table.faces.findIndex(
      (f) =>
        f.centroid[0] > 1 &&
        f.centroid[0] < 79 &&
        f.centroid[1] > 1 &&
        f.centroid[1] < 49 &&
        f.centroid[2] > 1 &&
        f.centroid[2] < 4,
    );
    expect(wall).toBeGreaterThanOrEqual(0);
    const curved: SimulationDocument = {
      ...one,
      constraints: [
        fixed,
        {
          id: 'slide',
          name: 'Slide',
          kind: 'roller',
          targets: [{ kind: 'face', ref: topologyRefOf(table, 'face', wall, featureId) }],
        },
      ],
      studies: [{ ...one.studies[0]!, constraintIds: [fixed.id, 'slide'] }],
    };
    const r2 = await runStudy(curved, cad, cadContentHash(cad), 'static', table, env());
    expect(r2.failure).toMatchObject({ code: 'roller-direction', level: 0 });
  }, 600_000);

  it('refuses a mapping that does not resolve and a mesh over the browser limit', async () => {
    const { cad, doc, table } = await plate();
    const fixed = doc.constraints[0]!;
    const lost: SimulationDocument = {
      ...doc,
      constraints: [
        {
          ...fixed,
          targets: [
            {
              kind: 'face',
              ref: {
                ...('targets' in fixed ? fixed.targets[0]!.ref : ({} as never)),
                name: [['nope', 'side:9']],
              },
            },
          ],
        },
      ],
    };
    const r1 = await runStudy(lost, cad, cadContentHash(cad), 'static', table, env());
    expect(r1.failure).toMatchObject({ code: 'mapping', level: 0 });
    expect(r1.mapping.some((r) => r.status === 'missing')).toBe(true);
    const fine = { ...doc, mesh: { ...doc.mesh, size: 0.9, minSize: 0.5 } };
    const r2 = await runStudy(fine, cad, cadContentHash(cad), 'static', table, env());
    expect(r2.failure).toMatchObject({ code: 'mesh-too-large', level: 0 });
    expect(r2.failure!.detail).toMatch(/expected/);
    // Another table than the kernel's is refused.
    const r3 = await runStudy(
      doc,
      cad,
      cadContentHash(cad),
      'static',
      { ...table, faces: table.faces.slice(1) },
      env(),
    );
    expect(r3.failure).toMatchObject({ code: 'table-mismatch' });
  }, 600_000);

  /** The reference Host's job store on a local server (ccx on the server side, R3f-2). */
  const referenceHost = async () => {
    const limits = referenceComputeLimits;
    const jobs = createSimulationJobs({
      limits,
      toInp: async (value) => computeJobInp(value, limits),
    });
    const server = createServer((req, res) => void jobs.handle(req, res, () => res.end()));
    // Meshing blocks this thread (the server's too) for longer than the 5 s keep-alive: an idle
    // socket closed late would reset the next request. A real Host is another process.
    server.keepAliveTimeout = 600_000;
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const host: SimulationComputeDescriptor = {
      label: 'Reference Host (CalculiX)',
      destination: 'a local test server',
      solverBuild: 'calculix-2.21',
      limits,
      endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}/__simulation-host`,
    };
    return {
      host,
      remote: {
        name: host.label,
        limits: host.limits,
        equilibrium: computeEquilibriumTolerance,
        solve: (input: Parameters<typeof solveOnHost>[1]) =>
          solveOnHost(host, input, { pollMs: 50 }),
        orthogonality: computeModalTolerance,
        solveModal: (input: Parameters<typeof solveModalOnHost>[1]) =>
          solveModalOnHost(host, input, { pollMs: 50 }),
      },
      close: async () => {
        await jobs.close();
        server.close();
      },
    };
  };

  it.skipIf(!hasCcx)(
    'R3f-3: the same study on the reference Host agrees with the browser run and passes its checks above the browser limit',
    async () => {
      const { cad, doc, table } = await plate();
      const ref = await referenceHost();
      try {
        const steps: string[] = [];
        const browser = await runStudy(doc, cad, cadContentHash(cad), 'static', table, env());
        const onHost = await runStudy(doc, cad, cadContentHash(cad), 'static', table, {
          ...env(),
          builds: { ...env().builds, solver: ref.host.solverBuild },
          remote: ref.remote,
          checkpoint: (p) => void steps.push(`${p.step}${p.on ? `@${p.on}` : ''}`),
        });
        expect(onHost.failure, JSON.stringify(onHost.failure)).toBeUndefined();
        expect(steps).toContain('solve@Reference Host (CalculiX)');
        expect(onHost.builds.solver).toBe('calculix-2.21');
        onHost.levels.forEach((level, i) => {
          for (const c of level.checks) expect(c.pass, `${c.name}: ${c.detail}`).toBe(true);
          const mine = browser.levels[i]!.metrics;
          // Same mesh, same nodal data: the PCG stops at 1e-8, CalculiX solves directly.
          for (const m of ['max-displacement', 'reaction-force'] as const)
            expect(Math.abs(level.metrics[m]! / mine[m]! - 1), m).toBeLessThan(2e-3);
          // CalculiX extrapolates its stresses from the Gauss points before averaging them at the
          // nodes; at the hole's peak that differs from the exact nodal values by about 0.5 %.
          const vm = level.metrics['max-von-mises']! / mine['max-von-mises']! - 1;
          expect(Math.abs(vm), 'max-von-mises').toBeLessThan(0.02);
        });
        expect(onHost.levels[1]!.checks.find((c) => c.name === 'solver')!.detail).toContain(
          'direct solve by calculix-2.21',
        );
        // Finer than the browser takes (30 000 nodes): refused here, solved on the Host.
        const fine = {
          ...doc,
          mesh: { ...doc.mesh, size: 4, minSize: 1.5 },
          studies: [
            { ...doc.studies[0]!, convergence: { ...doc.studies[0]!.convergence, levels: 1 } },
          ],
        };
        const tooLarge = await runStudy(fine, cad, cadContentHash(cad), 'static', table, env());
        expect(tooLarge.failure?.code).toBe('mesh-too-large');
        const large = await runStudy(fine, cad, cadContentHash(cad), 'static', table, {
          ...env(),
          remote: ref.remote,
        });
        expect(large.failure, JSON.stringify(large.failure)).toBeUndefined();
        expect(large.levels[0]!.nodes).toBeGreaterThan(30_000);
        for (const c of large.levels[0]!.checks)
          expect(c.pass, `${c.name}: ${c.detail}`).toBe(true);
        expect(large.levels[0]!.metrics['reaction-force']).toBeCloseTo(500, 2);
      } finally {
        await ref.close();
      }
    },
    600_000,
  );

  // TS-1463 (ST-235#3): the plate's modes on the reference Host (R3j-5c).
  it.skipIf(!hasCcx)(
    "R3j-5c: the plate's modes on the reference Host agree with the browser, and above the browser's modal limit",
    async () => {
      const { cad, doc, table } = await plate();
      doc.mesh = { ...doc.mesh, size: 20, minSize: 4 };
      const modal = { ...defaultModalStudy(doc), modes: 4 };
      doc.studies.push(modal);
      const ref = await referenceHost();
      try {
        const browser = await runStudy(doc, cad, cadContentHash(cad), modal.id, table, env());
        const onHost = await runStudy(doc, cad, cadContentHash(cad), modal.id, table, {
          ...env(),
          builds: { ...env().builds, solver: ref.host.solverBuild },
          remote: ref.remote,
        });
        expect(onHost.failure, JSON.stringify(onHost.failure)).toBeUndefined();
        onHost.levels.forEach((level, i) => {
          for (const c of level.checks) expect(c.pass, `${c.name}: ${c.detail}`).toBe(true);
          const f = level.metrics['first-frequency']!;
          const mine = browser.levels[i]!.metrics['first-frequency']!;
          expect(Math.abs(f / mine - 1)).toBeLessThan(2e-3);
        });
        expect(onHost.levels[0]!.checks.find((c) => c.name === 'solver')!.detail).toMatch(
          /^eigensolve on Reference Host \(CalculiX\), frequencies from φᵀ K φ; largest \|φᵀ K φ \/ λ_CalculiX − 1\|/,
        );
        if (onHost.fields?.kind !== 'modal' || browser.fields?.kind !== 'modal')
          throw new Error('not a modal run');
        const browserModes = browser.fields.modes;
        // The first mode out of plane carries the same share of the mass in z.
        expect(
          Math.abs(onHost.fields.modes[0]!.effectiveMass[2] - browserModes[0]!.effectiveMass[2]),
        ).toBeLessThan(0.01);
        // Finer than the browser's 10 000-node modal limit: refused there, solved on the Host.
        const fine = {
          ...doc,
          mesh: { ...doc.mesh, size: 4, minSize: 1.5 },
          studies: [{ ...modal, convergence: { ...modal.convergence, levels: 1 } }],
        };
        const tooLarge = await runStudy(fine, cad, cadContentHash(cad), modal.id, table, env());
        expect(tooLarge.failure?.code).toBe('mesh-too-large');
        const large = await runStudy(fine, cad, cadContentHash(cad), modal.id, table, {
          ...env(),
          remote: ref.remote,
        });
        expect(large.failure, JSON.stringify(large.failure)).toBeUndefined();
        expect(large.levels[0]!.nodes).toBeGreaterThan(10_000);
        for (const c of large.levels[0]!.checks)
          expect(c.pass, `${c.name}: ${c.detail}`).toBe(true);
      } finally {
        await ref.close();
      }
    },
    600_000,
  );
});
