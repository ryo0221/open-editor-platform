import { build } from 'esbuild';
import { mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { URL, fileURLToPath } from 'node:url';
import { buildHeadless } from '../../scripts/headless/build.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const work = join(root, '../../work');
mkdirSync(work, { recursive: true });
const out = join(work, 'remote-host');
const stage = mkdtempSync(join(work, 'remote-host-build-'));
try {
  mkdirSync(join(stage, 'dist'));
  await buildHeadless(join(stage, 'dist/sdk'));
  await build({
    entryPoints: [join(root, 'worker.mjs')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    external: ['./sdk/index.js'],
    outfile: join(stage, 'dist/worker.mjs'),
  });
  rmSync(out, { force: true, recursive: true });
  renameSync(join(stage, 'dist'), out);
} finally {
  rmSync(stage, { force: true, recursive: true });
}
