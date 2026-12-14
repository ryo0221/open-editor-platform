import { createHash } from 'node:crypto';
import { editors } from '../../canvas/editors.mjs';
import { dirname } from 'node:path';
import { build } from 'esbuild';
import { gzipSync } from 'node:zlib';
import { resourceHtml } from '../../canvas/resource.mjs';
import { browserAssets } from '../../canvas/build.mjs';
import { readFile, mkdir, writeFile, copyFile, readdir, lstat } from 'node:fs/promises';
import { fileURLToPath, URL } from 'node:url';
import process from 'node:process';
import { join } from 'node:path';
import { templates } from '../../host-runtime.mjs';
import { createHeadless } from '../../../../work/remote-host/sdk/index.js';
const root = fileURLToPath(new URL('.', import.meta.url));
export const output = join(root, '../../../../work/oep-workers');
// The same read-only bundle is used by all sites. Pin the static module to
// the Worker build so an old page can never silently load a newer renderer.
async function browserModule() {
  const { js, css } = await browserAssets();
  const hash = createHash('sha256').update(js).digest('hex');
  const path = 'edit/chunks/canvas-' + hash + '.js';
  return { path, js, css };
}
export async function bundles(local = false, assets) {
  const sdk = await createHeadless({ timeZone: 'UTC' });
  const catalog = Object.fromEntries(
    templates.map((k) => [k, { operations: sdk.operationsOf(k), writable: sdk.writableOf(k) }]),
  );
  const files = {};
  for (const name of [
    'auth.html',
    'auth.js',
    'signin.html',
    'signin.js',
    'review.css',
    'review.html',
    'review.js',
  ])
    files[name] = await readFile(
      join(root, name.startsWith('review') ? '../../' : '', name),
      'utf8',
    );
  const { path, css } = assets ?? (await browserModule());
  const canvas = { js: 'export { mount, editorPath } from "/' + path + '";', css };
  const html = await resourceHtml();
  files['review.html'] = files['review.html']
    .replace('</head>', '<link rel="stylesheet" href="/canvas.css" /></head>')
    .replace('<div class="columns">', '<div id="canvas"></div><div class="columns" hidden>');
  const webAssets = Object.fromEntries(
    ['signin.html', 'signin.js', 'review.css'].map((k) => [k, files[k]]),
  );
  const result = await build({
    absWorkingDir: root,
    entryPoints: ['auth.mjs', 'web.mjs', 'mcp.mjs'],
    outdir: output,
    platform: 'browser',
    external: ['node:*', 'cloudflare:workers'],
    format: 'esm',
    bundle: true,
    write: false,
    minify: true,
    legalComments: 'none',
    plugins: [
      {
        name: 'static-contract',
        setup(b) {
          b.onResolve({ filter: /^oep:/ }, (args) => ({ path: args.path, namespace: 'contract' }));
          b.onLoad({ filter: /.*/, namespace: 'contract' }, ({ path }) => ({
            contents:
              path === 'oep:app'
                ? 'export const html=' + JSON.stringify(html)
                : path === 'oep:web-assets'
                  ? 'export const files=' + JSON.stringify(webAssets)
                  : path === 'oep:canvas'
                    ? 'export const canvas=' + JSON.stringify(canvas)
                    : path === 'oep:assets'
                      ? 'export const files=' + JSON.stringify(files)
                      : 'export const catalog=' + JSON.stringify(catalog),
          }));
          if (local)
            b.onResolve({ filter: /^\.\/machine\.mjs$/ }, () => ({
              path: join(root, 'local-executor.mjs'),
            }));
        },
      },
    ],
  });
  const web = result.outputFiles.find((f) => f.path.endsWith('/web.js'));
  if (gzipSync(web.contents).length > 256 * 1024) throw Error('Web Worker exceeds 256 KiB gzip');
  return result.outputFiles;
}
// Static Assets bypass the Worker. Only serve generated editor scripts and styles.
export async function checkStatic(dir) {
  if (!(await lstat(dir)).isDirectory()) throw Error('Unexpected static directory');
  async function visit(prefix) {
    for (const entry of await readdir(join(dir, prefix), { withFileTypes: true })) {
      const path = prefix + entry.name;
      if (entry.isDirectory() && ['edit', 'edit/chunks'].includes(path)) await visit(path + '/');
      else if (
        !entry.isFile() ||
        !/^edit\/(chunks\/)?[a-zA-Z0-9_][a-zA-Z0-9_.-]*\.(js|css)$/.test(path)
      )
        throw Error('Unexpected static asset');
    }
  }
  await visit('');
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await mkdir(output, { recursive: true });
  const dir = join(output, 'static');
  await mkdir(dir, { recursive: true });
  await checkStatic(dir);
  const { outputFiles, sizes } = await editors(join(output, 'static'));
  for (const file of outputFiles) {
    await mkdir(dirname(file.path), { recursive: true });
    await writeFile(file.path, file.contents);
  }
  const assets = await browserModule();
  await writeFile(join(dir, assets.path), assets.js);
  await checkStatic(dir);
  globalThis.console.log('Initial editor gzip bytes including common chunks', sizes);
  const context = join(output, 'job');
  await mkdir(join(context, 'sdk'), { recursive: true });
  for (const file of ['.dockerignore', 'Dockerfile', 'supervise.py', 'profiles.json'])
    await copyFile(join(root, 'jobs', file), join(context, file));
  for (const file of ['worker.mjs', 'sdk/index.js'])
    await copyFile(join(output, '../remote-host', file), join(context, file));
  for (const f of await bundles(false, assets)) await writeFile(f.path, f.contents);
}
