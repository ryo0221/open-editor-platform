import {
  inspectCadWall,
  applyCadOperation,
  cadContentHash,
  insertFacetSolid,
} from '@editor-platform/cad-core';
import { independentInputs } from './independent';
import { reanalysis } from './reanalysis';
/**
 * R3e-4c: the browser Worker that runs one study (docs/cad/r3-analysis.md: heavy work in a
 * Worker). It loads the CAD kernel build and the Netgen build, each verified by its SHA-256,
 * runs `runStudy` and posts its progress and the run. Hosts start it with Vite's `?worker`.
 */
import { evaluateCad, FeatureCache, loadVerifiedBuild } from '@editor-platform/cad-kernel-occt';
import { meshSurfaceReport, type FemMesherModule } from '@editor-platform/fem-mesher';
import { topologyResult } from './reconstruction';
import { FrdError, type ElasticInput } from '@editor-platform/geometry-fem';
import {
  ComputeHostError,
  computeEquilibriumTolerance,
  computeModalTolerance,
  solveBondedModalOnHost,
  solveBondedOnHost,
  solveModalOnHost,
  solveOnHost,
  solveTransientOnHost,
  computeTransientBalance,
  computeTransientResidual,
  solveShellModalOnHost,
  solveShellOnHost,
  solveAeroOnHost,
  solveCrashOnHost,
} from './compute';
import { RunRefusal, runStudy } from './run';
import type { AeroJob, GpuLike } from '@editor-platform/geometry-cfd';
import {
  aeroSolverBuild,
  simulationSolverBuild,
  type FemMesherBuild,
  type StudyCancelRequest,
  type StudyRunMessage,
  type StudyRunRequest,
} from './run-protocol';

// Typed locally: a webworker lib reference would change DOM globals for the whole program.
const scope = self as unknown as {
  postMessage(message: StudyRunMessage): void;
  onmessage: ((event: MessageEvent<StudyRunRequest | StudyCancelRequest>) => void) | null;
};

/** The Netgen module from verified bytes: a build whose Wasm is not `buildHash` never runs. */
export async function loadVerifiedMesher(build: FemMesherBuild): Promise<FemMesherModule> {
  const bytes = new Uint8Array(
    await (await fetch(build.wasmUrl, { credentials: 'same-origin' })).arrayBuffer(),
  );
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hex = Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
  if (`sha256:${hex}` !== build.buildHash) throw new Error('mesher-build-hash');
  const { default: create } = (await import(/* @vite-ignore */ build.moduleUrl)) as {
    default: (options: { wasmBinary: Uint8Array }) => Promise<FemMesherModule>;
  };
  return create({ wasmBinary: bytes });
}

const abort = new AbortController();
/** A Host call with its failures as the run's `host` refusals. */
async function hostCall<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (e) {
    if (e instanceof ComputeHostError && e.reason !== 'cancelled')
      throw new RunRefusal('host', `${e.reason}: ${e.message}`);
    if (e instanceof FrdError) throw new RunRefusal('host', e.message);
    throw e;
  }
}

scope.onmessage = async (event) => {
  const r = event.data;
  if (r?.type === 'cancel') return abort.abort();
  if (r?.type !== 'run') return;
  const host = r.compute;
  // VS4b: a wind tunnel's solver is the LBM in the browser, OpenFOAM on a Host that has one.
  const kind = r.doc.studies.find((s) => s.id === r.studyId)?.kind;
  const aero = kind === 'aero';
  const solver = aero
    ? (host?.aero?.solverBuild ?? (host ? 'none' : aeroSolverBuild))
    : kind === 'crash' && host
      ? (host.crash?.solverBuild ?? 'none')
      : host
        ? host.solverBuild
        : simulationSolverBuild;
  const gpu = (self as unknown as { navigator?: { gpu?: GpuLike } }).navigator?.gpu;
  // CR5f-5: the run's evaluations of the version (each body's analysis surface, the spot weld
  // rows) build its features once and read them from here after.
  const features = new FeatureCache();
  const assets = r.assets;
  try {
    const [oc, fem] = await Promise.all([
      loadVerifiedBuild(r.kernel),
      loadVerifiedMesher(r.mesher),
    ]);
    let reference: import('./facet-mesh').FacetReference | undefined;
    if (
      !r.independent &&
      r.mesher.referenceHash &&
      r.doc.mesh.facetToleranceMm === 0 &&
      kind === 'linear-static'
    ) {
      const response = await fetch('/fem-mesher/reference.json', { credentials: 'same-origin' });
      if (!response.ok) throw Error('reference-unavailable');
      const bytes = await response.arrayBuffer();
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
      if (
        Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('') !==
        r.mesher.referenceHash
      )
        throw Error('reference-digest');
      reference = {
        ...JSON.parse(new TextDecoder().decode(bytes)),
        sourceHash: r.mesher.referenceHash,
      };
    }
    let table = r.table;
    if (r.candidate) {
      const evaluated = await evaluateCad(oc, r.cad, r.cadContentHash, { features, assets });
      const body = evaluated.meshes.find(
        (m) => m.bodyId === r.doc.source.bodyId && !m.beforeFailure && !m.lod,
      );
      if (evaluated.evaluation.status !== 'ok' || !body) throw Error('candidate-geometry');
      table = body.topology;
    }
    let resolved: ElasticInput | undefined;
    const run = await runStudy(
      r.independent ? independentInputs(r.doc, r.studyId) : r.doc,
      r.cad,
      r.cadContentHash,
      r.studyId,
      table,
      {
        reference,
        independent: r.independent,
        onStaticInput: (input) => {
          if (r.topology) resolved = input;
        },
        builds: {
          kernel: r.kernel.buildHash,
          mesher: r.mesher.buildHash,
          solver,
        },
        ...(host
          ? {
              remote: {
                name: host.label,
                limits: host.limits,
                equilibrium: computeEquilibriumTolerance,
                solve: (input) =>
                  hostCall(() => solveOnHost(host, input, { signal: abort.signal })),
                solveShell: (input) =>
                  hostCall(() => solveShellOnHost(host, input, { signal: abort.signal })),
                solveBonded: (input) =>
                  hostCall(() => solveBondedOnHost(host, input, { signal: abort.signal })),
                orthogonality: computeModalTolerance,
                solveModal: (input) =>
                  hostCall(() => solveModalOnHost(host, input, { signal: abort.signal })),
                solveShellModal: (input) =>
                  hostCall(() => solveShellModalOnHost(host, input, { signal: abort.signal })),
                solveBondedModal: (input) =>
                  hostCall(() => solveBondedModalOnHost(host, input, { signal: abort.signal })),
                // VS11d-3: transient heat, replayed through the browser's equations.
                solveTransient: (input) =>
                  hostCall(() => solveTransientOnHost(host, input, { signal: abort.signal })),
                transientResidual: computeTransientResidual,
                transientBalance: computeTransientBalance,
                ...(host.aero
                  ? {
                      solveAero: (job: AeroJob) =>
                        hostCall(() => solveAeroOnHost(host, job, { signal: abort.signal })),
                    }
                  : {}),
                ...(host.crash
                  ? {
                      solveCrash: (model, settings, onTime) =>
                        hostCall(() =>
                          solveCrashOnHost(host, model, settings, {
                            signal: abort.signal,
                            ...(onTime ? { onTime } : {}),
                          }),
                        ),
                    }
                  : {}),
              },
            }
          : { aero: gpu ? { gpu } : {} }),
        surface: async (cad, request) => {
          const out = await evaluateCad(oc, cad, r.cadContentHash, {
            analysisSurface: request,
            features,
            assets,
          });
          if (!out.analysisSurface) throw new Error('analysis-surface-missing');
          return out.analysisSurface;
        },
        mesh: (surface, settings) => meshSurfaceReport(fem, surface, settings),
        // CR5b: the spot weld rows' points, from a display evaluation of the version.
        spotWelds: async (cad) => {
          const { evaluation, meshes } = await evaluateCad(oc, cad, r.cadContentHash, {
            features,
            assets,
          });
          return {
            rows: evaluation.status === 'ok' ? (evaluation.spotWelds ?? []) : [],
            tables: new Map(
              meshes.filter((m) => !m.lod && !m.beforeFailure).map((m) => [m.bodyId, m.topology]),
            ),
          };
        },
        checkpoint: (progress) => scope.postMessage({ type: 'progress', progress }),
      },
      r.bodyTables ? new Map(Object.entries(r.bodyTables)) : undefined,
    );
    const topology =
      r.topology && resolved && run.status.status === 'verified'
        ? topologyResult(resolved, r.topology)
        : undefined;
    if (topology?.shell) {
      const id = topology.bodyId;
      const op = insertFacetSolid(topology.shell, id);
      const cad = applyCadOperation(r.cad, op),
        hash = cadContentHash(cad);
      const { evaluation, meshes } = await evaluateCad(oc, cad, hash, { features, assets });
      if (evaluation.status !== 'ok' || op.type !== 'insertFeatures')
        throw Error('reconstruction-kernel');
      let volume = 0;
      for (const b of op.bodies ?? []) {
        const solid = evaluation.bodies[b.id];
        if (solid?.kind !== 'solid') throw Error('reconstruction-solid');
        volume += solid.volumeMm3;
      }
      if (topology.fit && Math.abs(volume - topology.fit.volume) > Math.max(1e-6, 1e-6 * volume))
        throw Error('fit-kernel-volume');
      topology.cadVolume = volume;
      topology.cadFraction = volume / topology.designVolume;
      topology.cadDelta = topology.cadFraction - topology.options.fraction;
      if (Math.abs(topology.cadDelta) > (topology.options.tolerance ?? 0.01))
        topology.diagnostic ??= 'OCCT 体積が許容差外です';
      try {
        const target = meshes.find((m) => m.bodyId === id && !m.beforeFailure && !m.lod);
        if (!target || !resolved) throw Error('select-body');
        const outputs = meshes.filter(
          (m) => !m.lod && !m.beforeFailure && op.bodies?.some((b) => b.id === m.bodyId),
        );
        if (topology.options.minimumWall)
          topology.cadWall = outputs.map((m) => inspectCadWall(m, topology.options.minimumWall!));
        topology.recheck = reanalysis(
          { ...r.doc.source, bodyId: id, versionId: 'pending', contentHash: hash },
          r.doc,
          r.studyId,
          run.mapping,
          topology.origins,
          target.topology,
          id + '-placement',
          {
            shell: topology.shell,
            names: topology.fit?.faces,
            tables: new Map(outputs.map((m) => [m.bodyId, m.topology])),
            mesh: resolved.mesh,
          },
        );
      } catch (e) {
        topology.transferError = (e as Error).message;
      }
    }
    scope.postMessage({ type: 'done', run, topology });
  } catch (e) {
    scope.postMessage({ type: 'error', message: e instanceof Error ? e.message : String(e) });
  } finally {
    features.release();
  }
};
