import { createHash } from 'node:crypto';
import { editors } from '../../canvas/editors.mjs';
import { rename, mkdtemp, rm } from 'node:fs/promises';
import { checkStatic, publishStatic } from './editor-assets.mjs';
import { build } from 'esbuild';
import { gzipSync } from 'node:zlib';
import { resourceHtml } from '../../canvas/resource.mjs';
import { browserAssets } from '../../canvas/build.mjs';
import { readFile, mkdir, writeFile, copyFile, lstat } from 'node:fs/promises';
import { fileURLToPath, URL } from 'node:url';
import process from 'node:process';
import { join, relative } from 'node:path';
import { templates } from '../../host-runtime.mjs';
import { createHeadless } from '../../../../work/remote-host/sdk/index.js';
const root = fileURLToPath(new URL('.', import.meta.url));
export const output = join(root, '../../../../work/oep-workers');
export async function bundles(local = false, prefix) {
  prefix ??= await checkStatic(join(output, 'static'));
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
  const integrity = (file) => 'sha256-' + createHash('sha256').update(files[file]).digest('base64');
  const html = await resourceHtml();
  files['review.html'] = files['review.html']
    .replace('src="/review.js"', 'src="/review.js" integrity="' + integrity('review.js') + '"')
    .replace('href="/review.css"', 'href="/review.css" integrity="' + integrity('review.css') + '"')
    .replace('</head>', '<link rel="stylesheet" href="' + prefix + 'canvas.css" /></head>')
    .replace(
      '<div class="columns">',
      '<div id="canvas" data-module="' + prefix + 'canvas.js"></div><div class="columns" hidden>',
    );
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
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await mkdir(output, { recursive: true });
  const dir = join(output, 'static');
  const previous = await lstat(dir).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (previous) await checkStatic(dir);
  const { outputFiles, sizes } = await editors(dir);
  const { js, css } = await browserAssets();
  const files = Object.fromEntries(
    outputFiles.map((file) => [relative(join(dir, 'edit'), file.path), file.contents]),
  );
  const next = await mkdtemp(join(output, 'publish-'));
  const assets = await publishStatic(next, { ...files, 'canvas.js': js, 'canvas.css': css });
  if (previous) await rm(dir, { recursive: true });
  await rename(next, dir);
  globalThis.console.log('Initial editor gzip bytes including common chunks', sizes);
  const context = join(output, 'job');
  await mkdir(join(context, 'sdk'), { recursive: true });
  for (const file of ['.dockerignore', 'Dockerfile', 'supervise.py', 'profiles.json'])
    await copyFile(join(root, 'jobs', file), join(context, file));
  for (const file of ['worker.mjs', 'sdk/index.js'])
    await copyFile(join(output, '../remote-host', file), join(context, file));
  for (const f of await bundles(false, assets)) await writeFile(f.path, f.contents);
}
