import {
  resolveKernelBuild,
  WorkerKernelPort,
  type CadCatalogBuild,
  type CadMesh,
} from '@editor-platform/cad-kernel-occt';
import KernelWorker from '@editor-platform/cad-kernel-occt/worker?worker';
import {
  designCandidate,
  type DesignEvaluation,
  type DesignRecord,
  type ResolvedDesignInputs,
} from '@editor-platform/simulation-core';
import type { GenerationViewSource } from '@editor-platform/simulation/design-compare';
import type { ResultSource } from '@editor-platform/simulation';
import { cadKernel, cadKernels } from '../model';

type Missing = { missing: string };
const absolute = (b: CadCatalogBuild): CadCatalogBuild => ({
  ...b,
  moduleUrl: new URL(b.moduleUrl, location.href).href,
  wasmUrl: new URL(b.wasmUrl, location.href).href,
});

/**
 * Fields made by hand over a shape's own display mesh, for a hand-made evaluation: a bending
 * shape along the longest side, scaled to the evaluation's largest displacement and stress. Not
 * a solution of anything: shown as 合成, and only for evaluations that are themselves synthetic.
 */
export function syntheticDesignFields(
  mesh: CadMesh,
  evaluation: DesignEvaluation,
): ResultSource | Missing {
  const displacement = evaluation.measures['max-displacement'].value;
  const stress = evaluation.measures['max-von-mises'].value;
  if (displacement === null || stress === null) return { missing: 'no-fields' };
  const count = mesh.positions.length / 3;
  const nodes = new Float64Array(count * 3);
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let n = 0; n < count; n++)
    for (let k = 0; k < 3; k++) {
      const v = mesh.positions[n * 3 + k] + mesh.origin[k];
      nodes[n * 3 + k] = v;
      lo[k] = Math.min(lo[k], v);
      hi[k] = Math.max(hi[k], v);
    }
  const size = hi.map((v, k) => v - lo[k]);
  const along = size.indexOf(Math.max(...size));
  const across = size.indexOf(Math.min(...size));
  const moved = new Float64Array(count * 3);
  const magnitude = new Float64Array(count);
  const mises = new Float64Array(count);
  for (let n = 0; n < count; n++) {
    // 0 at the held end, 1 at the loaded end.
    const s = size[along] > 0 ? (nodes[n * 3 + along] - lo[along]) / size[along] : 0;
    magnitude[n] = displacement * s * s;
    moved[n * 3 + across] = -magnitude[n];
    mises[n] = stress * (1 - s);
  }
  return {
    origin: '合成',
    nodes,
    tets: new Uint32Array(),
    triangles: mesh.indices,
    displacement: moved,
    scalars: [
      { id: 'von-mises', label: 'ミーゼス応力', unit: 'MPa', values: mises },
      { id: 'displacement', label: '変位', unit: 'mm', values: magnitude },
    ],
  };
}

/**
 * The Playground's 3D material for a design record. A shape is made again from the base version
 * and the generation's values and shown only when its content hash is the generation's. Fields
 * of solved evaluations are the ones kept here at solve time under the evaluation's input hash;
 * they live in memory, so after a reload a generation is evaluated again to be shown.
 */
export function designViewSource(
  record: DesignRecord,
  resolved: ResolvedDesignInputs,
  options: {
    synthetic?: boolean;
    /** The bytes of the base version's imported shapes, by hash: the kernel needs them to rebuild. */
    assets?(sha256: string): Uint8Array | undefined;
  } = {},
): GenerationViewSource & {
  keepFields(evaluationId: string, inputHash: string, fields: ResultSource): void;
  dispose(): void;
} {
  const kept = new Map<string, { inputHash: string; fields: ResultSource }>();
  const shapes = new Map<string, Promise<CadMesh | Missing>>();
  const ports = new Set<WorkerKernelPort>();
  const bodyId = resolved.base.analysis.source.bodyId;
  const generation = (id: string) => record.generations.find((g) => g.id === id);
  function shape(generationId: string): Promise<CadMesh | Missing> {
    const g = generation(generationId);
    if (!g) return Promise.resolve({ missing: 'failed' });
    if (!g.cadContentHash) return Promise.resolve({ missing: 'shape-not-made' });
    const made = designCandidate(record, resolved.base, generationId);
    // The candidate must be the generation's own CAD content, or nothing is drawn for it.
    if (!made.ok || made.request.contentHash !== g.cadContentHash)
      return Promise.resolve({ missing: 'not-reproduced' });
    if (!cadKernel) return Promise.resolve({ missing: 'kernel-build-unavailable' });
    const catalog = {
      ...cadKernels,
      current: absolute(cadKernel),
      retained: cadKernels.retained?.map(absolute),
    };
    const exact = resolveKernelBuild(catalog, made.request.cad.kernelProfile);
    // The hand-made example names the fixture kernel: it is drawn by this Host's kernel, as an
    // example. A real record is drawn only by the build it names.
    const build =
      exact.mode === 'exact' ? exact.build : options.synthetic ? catalog.current : undefined;
    if (!build) return Promise.resolve({ missing: 'kernel-build-unavailable' });
    let meshes: CadMesh[] = [];
    const hash = made.request.contentHash;
    const port = new WorkerKernelPort({
      spawn: () => new KernelWorker() as never,
      build,
      ...(options.assets ? { assets: options.assets } : {}),
      onMeshes: (h, m) => {
        if (h === hash) meshes = m;
      },
    });
    ports.add(port);
    return port
      .evaluate({
        requestId: `design-view-${hash}`,
        generation: 1,
        baseHash: '',
        candidateHash: hash,
        document:
          exact.mode === 'exact'
            ? made.request.cad
            : {
                ...made.request.cad,
                kernelProfile: { ...made.request.cad.kernelProfile, buildHash: build.buildHash },
              },
      })
      .then(
        (): CadMesh | Missing =>
          meshes.find((m) => m.bodyId === bodyId && !m.beforeFailure && !m.lod) ?? {
            missing: 'not-reproduced',
          },
        (): Missing => ({ missing: 'failed' }),
      )
      .finally(() => {
        port.dispose();
        ports.delete(port);
      });
  }
  const shapeOf = (generationId: string) => {
    let made = shapes.get(generationId);
    if (!made) shapes.set(generationId, (made = shape(generationId)));
    return made;
  };
  return {
    synthetic: options.synthetic,
    shape: ({ generationId }) => shapeOf(generationId),
    async fields({ generationId, evaluationId }) {
      const evaluation = generation(generationId)?.evaluations.find((e) => e.id === evaluationId);
      if (!evaluation) return { missing: 'failed' };
      if (evaluation.provenance === 'synthetic') {
        const mesh = await shapeOf(generationId);
        return 'missing' in mesh
          ? { missing: 'no-fields' }
          : syntheticDesignFields(mesh, evaluation);
      }
      const held = kept.get(evaluationId);
      if (!held) return { missing: 'no-fields' };
      // Fields of another mesh or load never stand in for this evaluation's.
      return held.inputHash === evaluation.inputHash ? held.fields : { missing: 'input-changed' };
    },
    keepFields: (evaluationId, inputHash, fields) =>
      void kept.set(evaluationId, { inputHash, fields }),
    dispose() {
      for (const port of ports) port.dispose();
      ports.clear();
      kept.clear();
    },
  };
}
