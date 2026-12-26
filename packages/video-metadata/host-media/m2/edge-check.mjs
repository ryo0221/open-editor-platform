import { productBuild } from '../product-build.mjs';
import { chromium } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import process from 'node:process';
import { execFileSync } from 'node:child_process';
const [deps, out] = process.argv.slice(2);
if (!deps || !out) throw Error('Specify isolated codec directory and new results directory');
await mkdir(out);
const built = await productBuild(resolve(deps), {
  entryPoint: 'packages/video-metadata/host-media/m2/edge-entry.mjs',
});
const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
});
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const base = 'http://localhost:8178/';
  await page.route('**/*', async (route) => {
    const r = route.request();
    if (r.url() === base)
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><title>Host export check</title>',
      });
    if (r.url() === base + 'edges.mp4' && r.method() === 'POST') {
      await writeFile(resolve(out, 'edges.mp4'), r.postDataBuffer(), { flag: 'wx' });
      return route.fulfill({ status: 201 });
    }
    return route.abort();
  });
  await page.goto(base);
  await page.addScriptTag({ content: built.outputFiles[0].text });
  const result = await page.evaluate(() => globalThis.runEdges());
  if (errors.length) throw Error(errors.join('\n'));
  await writeFile(
    resolve(out, 'evidence.json'),
    JSON.stringify({ ...result, browser: browser.version() }, null, 2),
  );
} finally {
  await browser.close();
}
execFileSync(
  process.env.PYTHON || 'python3',
  ['packages/video-metadata/host-media/m2/edge-verify.py', resolve(out, 'edges.mp4')],
  { stdio: 'inherit' },
);
