import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL, URL } from 'node:url';

export async function plateFixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'cad-model-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const outfile = join(dir, 'model.mjs');
  await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('.', import.meta.url)),
      contents: `export { applyCadOperation, cadContentHash, f02Plate, f02Volume, f03Revolve, f05Dependencies, f12Fillet, f17Sheets, importedPartDocument, r2bParts, validateCad } from '@editor-platform/cad-core';
      export { supportsShapeInput, completeShape } from './cad-shape-worker.mjs';
      export { applyDimensions } from '../../../cad-dimensions.mjs';
      export { commitVersion, createArtifact } from '@editor-platform/artifact-core';
      export { createKernelHost } from '@editor-platform/cad-kernel-occt';`,
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
  });
  const model = await import(pathToFileURL(outfile).href);
  return { model, dir };
}
