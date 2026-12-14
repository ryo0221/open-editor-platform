import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { gzipSync } from 'node:zlib';
import { fileURLToPath, URL } from 'node:url';
import { templates } from '../templates.mjs';
import { alias } from './build.mjs';

// Only these public, compiled assets go to the static directory. Lazy chunks
// (including optional renderers) have no Worker code or deployment settings.
export async function editors(outdir) {
  const root = fileURLToPath(new URL('.', import.meta.url));
  const { outputFiles, metafile } = await build({
    absWorkingDir: root,
    alias,
    nodePaths: [root + 'node_modules'],
    entryPoints: Object.fromEntries([
      ...templates.map((kind) => ['edit/' + kind, 'edit/' + kind + '.jsx']),
      ...readdirSync(resolve(root, 'edit'))
        .filter((file) => /^[a-z-]+-worker\.mjs$/.test(file))
        .map((file) => ['edit/' + file.slice(0, -4), 'edit/' + file]),
    ]),
    bundle: true,
    splitting: true,
    chunkNames: 'edit/chunks/[name]-[hash]',
    outdir,
    platform: 'browser',
    format: 'esm',
    minify: true,
    metafile: true,
    write: false,
    jsx: 'automatic',
    legalComments: 'inline',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const lengths = new Map(outputFiles.map((f) => [f.path, gzipSync(f.contents).length]));
  const sizes = {};
  for (const kind of templates) {
    const seen = new Set();
    const visit = (p) => {
      if (seen.has(p)) return 0;
      seen.add(p);
      const output = metafile.outputs[p];
      return (
        lengths.get(resolve(root, p)) +
        output.imports
          .filter((dep) => dep.kind !== 'dynamic-import')
          .reduce((s, i) => s + visit(i.path), 0)
      );
    };
    const js = Object.keys(metafile.outputs).find((x) => x.endsWith('/edit/' + kind + '.js'));
    const total = visit(js) + visit(metafile.outputs[js].cssBundle);
    if (!(total > 0 && total <= 1024 * 1024))
      throw Error('Initial editor bundle exceeded 1 MiB gzip: ' + kind + ' ' + total);
    sizes[kind] = total;
  }
  return { outputFiles, sizes };
}
