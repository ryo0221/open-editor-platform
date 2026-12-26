import { DisplayStore } from './display-store';
import { applyCadOperation, cadContentHash, type CadDocument } from '@editor-platform/cad-core';
import type { CadMesh } from '@editor-platform/cad-kernel-occt';
import {
  generationCad,
  type DesignEvaluation,
  type DesignRecord,
  type ResolvedDesignInputs,
} from '@editor-platform/simulation-core';
import type { GenerationViewSource } from '@editor-platform/simulation/design-compare';
import type { ResultSource } from '@editor-platform/simulation';
import { analysisKernel, currentKernelBuild, sourceKernelPort } from './source-kernel';

type Missing = { missing: string };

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

/** A hand-made example: every evaluation it holds says so itself. */
const isExample = (record: DesignRecord) =>
  record.generations.every((g) => g.evaluations.every((e) => e.provenance === 'synthetic'));

/**
 * The Playground's 3D material for a design record. A shape is the base version with the
 * generation's dimensions (`generationCad`), drawn only when its content hash is the
 * generation's, by the same kernel port as the analysed shape: the build the version names and
 * the Host's asset bytes. Fields of solved evaluations are the ones kept here at solve time
 * under the evaluation's input hash; they live in memory, so after a reload a generation is
 * evaluated again to be shown.
 *
 * One source is one store. The Host makes another for another record or another version of it,
 * and the view tells the two apart by identity.
 */
export function designViewSource(
  record: DesignRecord,
  resolved: ResolvedDesignInputs,
  options: {
    /** The record is the hand-made example: said on every pane. */
    synthetic?: boolean;
    /** The bytes of the base version's imported shapes, by hash, as the analysis Host holds them. */
    assets?(sha256: string): Uint8Array | undefined;
    /** The fields the Host kept from the runs it solved, by evaluation (`designFieldStore`). */
    fields?(evaluationId: string): { inputHash: string; fields: ResultSource } | undefined;
    /** #373: the stored fields of exactly this evaluation and input, when the Host has them. */
    restore?(
      evaluationId: string,
      inputHash: string,
    ): Promise<{ inputHash: string; fields: ResultSource } | undefined>;
  } = {},
): GenerationViewSource & {
  keepFields(evaluationId: string, inputHash: string, fields: ResultSource): void;
  dispose(): void;
} {
  const kept = new DisplayStore<{ inputHash: string; fields: ResultSource }>();
  const shapes = new DisplayStore<CadMesh>();
  const pending = new Map<string, Promise<CadMesh | Missing>>();
  let disposed = false;
  const ports = new Set<ReturnType<typeof sourceKernelPort>>();
  const bodyId = resolved.base.analysis.source.bodyId;
  // The example names the fixture's kernel, which no Host has: it alone is drawn by this Host's
  // current build, as an example. A record with any solved evaluation is never drawn that way.
  const example = !!options.synthetic && isExample(record);
  const generation = (id: string) => record.generations.find((g) => g.id === id);
  function shape(generationId: string): Promise<CadMesh | Missing> {
    const made = generationCad(record, resolved.base.cad, generationId);
    if (!made.ok)
      return Promise.resolve({
        missing: made.reason === 'shape-not-made' ? made.reason : 'not-reproduced',
      });
    return meshOf(made.cad, made.contentHash);
  }
  /** The analysed body of one CAD content, drawn by the kernel build the content names. */
  function meshOf(cad: CadDocument, hash: string): Promise<CadMesh | Missing> {
    const made = { cad };
    const exact = analysisKernel(made.cad);
    const build = 'build' in exact ? exact.build : example ? currentKernelBuild() : undefined;
    if (!build)
      return Promise.resolve({
        missing: 'code' in exact ? exact.code : 'kernel-build-unavailable',
      });
    let meshes: CadMesh[] = [];
    const port = sourceKernelPort({
      build,
      assets: options.assets,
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
          'build' in exact
            ? made.cad
            : {
                ...made.cad,
                kernelProfile: { ...made.cad.kernelProfile, buildHash: build.buildHash },
              },
      })
      .then(
        (evaluation): CadMesh | Missing =>
          // The whole CAD has to be made, as it was when the generation was inspected: with a
          // feature that failed (an imported shape whose bytes are not here, say) the body
          // drawn would not be known to be that generation's.
          evaluation.status !== 'ok'
            ? { missing: 'failed' }
            : (meshes.find((m) => m.bodyId === bodyId && !m.beforeFailure && !m.lod) ?? {
                missing: 'not-reproduced',
              }),
        (): Missing => ({ missing: 'failed' }),
      )
      .finally(() => {
        port.dispose();
        ports.delete(port);
      });
  }
  const shapeOf = (generationId: string): Promise<CadMesh | Missing> => {
    if (disposed) return Promise.resolve({ missing: 'no-fields' });
    const stored = shapes.get(generationId);
    if (stored) return Promise.resolve(stored);
    let made = pending.get(generationId);
    if (!made) {
      made = shape(generationId)
        .then((result): CadMesh | Missing => {
          if (disposed) return { missing: 'no-fields' };
          if (!('missing' in result)) shapes.set(generationId, result);
          return result;
        })
        .finally(() => pending.delete(generationId));
      pending.set(generationId, made);
    }
    return made;
  };
  // #374: the parent with one dimension alone as the generation has it. Not a recorded shape, so
  // there is no hash to check it against; it is only ever compared with the parent's shape.
  const variants = new DisplayStore<CadMesh>();
  const variantOf = async (generationId: string, parameterId: string) => {
    if (disposed) return { missing: 'no-fields' };
    const g = generation(generationId);
    const change = g?.changes.find((c) => c.parameterId === parameterId);
    if (!g || g.parent === null || !change) return { missing: 'no-change' };
    // The only change: the generation itself is that shape, and it is hash-checked.
    if (g.changes.length === 1) return shapeOf(generationId);
    const key = JSON.stringify([generationId, parameterId]);
    const stored = variants.get(key);
    if (stored) return stored;
    const parent = generationCad(record, resolved.base.cad, g.parent);
    if (!parent.ok) return { missing: 'not-reproduced' };
    let cad: CadDocument;
    try {
      cad = applyCadOperation(parent.cad, {
        type: 'setDimensions',
        dimensions: [{ parameterId, value: change.to }],
      });
    } catch {
      return { missing: 'failed' };
    }
    const mesh = await meshOf(cad, cadContentHash(cad));
    if (!disposed && !('missing' in mesh)) variants.set(key, mesh);
    return mesh;
  };
  return {
    synthetic: example,
    shape: ({ generationId }) => shapeOf(generationId),
    variant: ({ generationId, parameterId }) => variantOf(generationId, parameterId),
    async fields({ generationId, evaluationId }) {
      if (disposed) return { missing: 'no-fields' };
      const evaluation = generation(generationId)?.evaluations.find((e) => e.id === evaluationId);
      if (!evaluation) return { missing: 'failed' };
      if (evaluation.provenance === 'synthetic') {
        const mesh = await shapeOf(generationId);
        return 'missing' in mesh
          ? { missing: 'no-fields' }
          : syntheticDesignFields(mesh, evaluation);
      }
      const held =
        kept.get(evaluationId) ??
        options.fields?.(evaluationId) ??
        (await options.restore?.(evaluationId, evaluation.inputHash).catch(() => undefined));
      if (disposed) return { missing: 'no-fields' };
      if (!held) return { missing: 'no-fields' };
      // Fields of another mesh or load never stand in for this evaluation's.
      return held.inputHash === evaluation.inputHash ? held.fields : { missing: 'input-changed' };
    },
    keepFields(evaluationId, inputHash, fields) {
      if (disposed) return;
      kept.delete(evaluationId);
      kept.set(evaluationId, { inputHash, fields });
    },
    dispose() {
      disposed = true;
      shapes.clear();
      variants.clear();
      pending.clear();
      for (const port of ports) port.dispose();
      ports.clear();
      kept.clear();
    },
  };
}
