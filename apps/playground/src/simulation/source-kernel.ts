import type { CadDocument } from '@editor-platform/cad-core';
import {
  resolveKernelBuild,
  WorkerKernelPort,
  type CadCatalogBuild,
  type CadMesh,
} from '@editor-platform/cad-kernel-occt';
import KernelWorker from '@editor-platform/cad-kernel-occt/worker?worker';
import { cadKernel, cadKernels } from '../model';

/**
 * The exact kernel build the analysed version names, from the Host's catalog (current or
 * retained). A read-only substitute is not enough: an analysis measures the shape.
 */
export function analysisKernel(
  content: CadDocument,
): { build: CadCatalogBuild } | { code: string } {
  if (!cadKernel) return { code: 'kernel-build-unavailable' };
  const absolute = (b: CadCatalogBuild): CadCatalogBuild => ({
    ...b,
    moduleUrl: new URL(b.moduleUrl, location.href).href,
    wasmUrl: new URL(b.wasmUrl, location.href).href,
  });
  const r = resolveKernelBuild(
    { ...cadKernels, current: absolute(cadKernel), retained: cadKernels.retained?.map(absolute) },
    content.kernelProfile,
  );
  if (r.mode === 'exact') return { build: r.build };
  return { code: r.mode === 'reference' ? 'kernel-build-reference-only' : r.code };
}

/**
 * A kernel Worker of this Host for one saved CAD version: the build that version names, the
 * bytes of its imported shapes, and the meshes it gives. The analysed shape and the shapes of a
 * design record's generations are both made through here, so neither can differ in its build,
 * its assets or its Worker.
 */
export function sourceKernelPort(options: {
  build: CadCatalogBuild;
  /** The bytes of the version's imported shapes, by hash. */
  assets?(sha256: string): Uint8Array | undefined;
  onMeshes(contentHash: string, meshes: CadMesh[]): void;
}) {
  return new WorkerKernelPort({
    spawn: () => new KernelWorker() as never,
    build: options.build,
    ...(options.assets ? { assets: options.assets } : {}),
    onMeshes: options.onMeshes,
  });
}
/** The current build of this Host's catalog, with absolute URLs; undefined without a kernel. */
export function currentKernelBuild(): CadCatalogBuild | undefined {
  if (!cadKernel) return undefined;
  return {
    ...cadKernel,
    moduleUrl: new URL(cadKernel.moduleUrl, location.href).href,
    wasmUrl: new URL(cadKernel.wasmUrl, location.href).href,
  };
}
