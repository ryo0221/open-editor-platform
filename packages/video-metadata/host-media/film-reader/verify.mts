import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import type { filmChecks } from './browser-check';

const [, , directory, channel = 'chrome'] = process.argv;
if (!directory) throw new Error('Specify the scratch directory created by fixtures.py');
const root = resolve(directory);
const origin = 'http://localhost:8178';
const reference = JSON.parse(await readFile(resolve(root, 'reference.json'), 'utf8')) as {
  tools: Record<string, string>;
  fixtures: Parameters<typeof filmChecks.checkFixture>[0][];
  invalid: Record<string, string>;
};
const bundle = await build({
  entryPoints: [fileURLToPath(new URL('./browser-check.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'iife',
  platform: 'browser',
});
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
const browser = await chromium.launch({
  ...(executablePath ? { executablePath } : { channel }),
  args: ['--disable-dev-shm-usage'],
});

try {
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route(origin + '/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') {
      await route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><title>A1 film reader</title>',
      });
      return;
    }
    if (path === '/check.js') {
      await route.fulfill({ contentType: 'text/javascript', body: bundle.outputFiles[0].text });
      return;
    }
    const requested = resolve(root, decodeURIComponent(path.slice('/fixture/'.length)));
    if (!path.startsWith('/fixture/') || !requested.startsWith(root + sep)) {
      await route.fulfill({ status: 404 });
      return;
    }
    await route.fulfill({ body: await readFile(requested) });
  });
  await page.goto(origin);
  await page.addScriptTag({ url: origin + '/check.js' });
  const fixtures = [];
  for (const fixture of reference.fixtures) {
    const result = await page
      .evaluate(
        (row) =>
          (globalThis as unknown as { filmChecks: typeof filmChecks }).filmChecks.checkFixture(row),
        fixture,
      )
      .catch((e: Error) => {
        throw new Error('Fixture ' + fixture.name + ' failed', { cause: e });
      });
    fixtures.push(result);
  }
  const invalid = [];
  for (const [name, diagnostic] of Object.entries(reference.invalid)) {
    const message = await page.evaluate(
      ([name, diagnostic]) =>
        (globalThis as unknown as { filmChecks: typeof filmChecks }).filmChecks.checkInvalid(
          name,
          diagnostic,
        ),
      [name, diagnostic],
    );
    invalid.push({ name, message });
  }
  if (errors.length) throw new Error(errors.join('\n'));
  console.log(
    JSON.stringify(
      { chrome: browser.version(), tools: reference.tools, fixtures, invalid },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
}
