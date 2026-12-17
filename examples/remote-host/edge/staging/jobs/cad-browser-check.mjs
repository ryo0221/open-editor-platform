import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { fileURLToPath, URL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { browserAssets } from '../../../canvas/build.mjs';
import { virtualBrowser } from '../../passkeys/virtual.mjs';

export async function checkNative(t, { content, kernel, wasm, loader, shapes, review, browser }) {
  const { context, page } = browser
    ? { context: browser.context, page: await browser.context.newPage() }
    : await virtualBrowser(t);
  const entry = fileURLToPath(new URL('cad-surface-check.jsx', import.meta.url));
  const { js, css } = await browserAssets(entry);
  const worker = await browserAssets('@editor-platform/cad-kernel-occt/worker');
  const base = 'https://cad.test';
  const files = new Map([
    [
      '/',
      [
        'text/html',
        '<!doctype html><html><head><meta charset="utf-8"/><link rel="stylesheet" href="/surface.css"/></head><body><div id="part"></div></body></html>',
      ],
    ],
    ['/surface.css', ['text/css', 'body{margin:0}#part{height:100vh}' + css]],
    ['/surface.js', ['text/javascript', js]],
    [
      '/worker.js',
      [
        'text/javascript',
        `
      self.addEventListener('securitypolicyviolation', event => self.postMessage({
        type:'policy', blocked:event.blockedURI, directive:event.effectiveDirective
      }));
      ` + worker.js,
      ],
    ],
    ['/kernel.js', ['text/javascript', loader]],
    ['/kernel.wasm', ['application/wasm', wasm]],
  ]);
  const errors = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && errors.length < 5) errors.push(m.text().slice(0, 135));
  });
  page.on('pageerror', (error) => errors.push(error.message));
  const loaded = new Set();
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    const asset = url.origin === base && files.get(url.pathname);
    if (!asset) {
      errors.push(url.pathname);
      return route.abort();
    }
    loaded.add(url.pathname);
    return route.fulfill({
      contentType: asset[0],
      body: asset[1],
      headers: {
        'Content-Security-Policy':
          "default-src 'none'; style-src 'self'; img-src data:; script-src 'self'" +
          (url.pathname === '/worker.js' ? " 'wasm-unsafe-eval'" : '') +
          "; connect-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      },
    });
  });
  await page.goto(base + '/');
  const init = await page.evaluate(async (kernel) => {
    const worker = new globalThis.Worker('/worker.js', { type: 'module' });
    try {
      return await new Promise((resolve, reject) => {
        const timer = globalThis.setTimeout(
          () => reject(Error('Kernel initialization timeout')),
          15000,
        );
        worker.onerror = () => reject(Error('Worker error'));
        const events = {};
        worker.onmessage = (event) => {
          const reply = event.data;
          if (reply.type === 'policy') events.policy = reply;
          else events.reply = reply;
          if (events.reply && (events.policy || events.reply.type === 'ready')) {
            globalThis.clearTimeout(timer);
            resolve(events);
          }
        };
        worker.postMessage({
          type: 'init',
          build: {
            ...kernel,
            moduleUrl: globalThis.location.origin + '/kernel.js',
            wasmUrl: globalThis.location.origin + '/kernel.wasm',
          },
        });
      });
    } finally {
      worker.terminate();
    }
  }, kernel);
  t.diagnostic(JSON.stringify(init));
  if (!shapes) {
    assert.deepEqual(init, { reply: { type: 'ready', buildHash: kernel.buildHash } });
  } else {
    // This is a negative control for the current pinned build. Do not count
    // arbitrary worker failures, a missing binary or an incorrect URL as a CSP refusal.
    assert.deepEqual(init.reply, { type: 'init-failed', code: 'kernel-load-failed' });
    assert.equal(init.policy.blocked, 'eval');
    assert.equal(init.policy.directive, 'script-src');
  }
  await page.evaluate(
    async ({ content, kernel, shapes }) => {
      const { open } = await import('/surface.js');
      globalThis.partFixture = open(content, kernel, shapes);
    },
    { content, kernel, shapes },
  );
  const ready = () =>
    page
      .getByTestId('cad-geometry-state')
      .filter({ hasText: 'Shape up to date' })
      .waitFor({ timeout: 15000 });
  await ready().catch(async (e) => {
    t.diagnostic(
      JSON.stringify({
        errors,
        loaded: [...loaded],
        text: (await page.locator('body').innerText()).slice(-300),
      }),
    );
    throw e;
  });
  await review?.(page, 'accept');
  const params = page.getByRole('list', { name: 'Parameters' });
  assert.match(await params.textContent(), /100 mm/);
  await params.getByRole('button', { name: /Width/ }).click();
  const field = page.locator('.cad-inspector').getByLabel('Value (mm)');
  await field.fill('120');
  await field.press('Enter');
  await params.filter({ hasText: '120 mm' }).waitFor();
  await ready();
  const changed = await page.evaluate(() => globalThis.partFixture.read());
  assert.equal(changed.parameters.find((p) => p.id === 'W').value, 120);
  assert.equal(changed.kernelProfile.buildHash, kernel.buildHash);
  assert.ok(await page.locator('.cad-canvas').first().isVisible());
  await page.screenshot({
    path: fileURLToPath(
      new URL(
        shapes ? '../../../../../work/cad-local.png' : '../../../../../work/cad-candidate.png',
        import.meta.url,
      ),
    ),
  });
  // No precomputed mesh exists for 121 mm. Only a live kernel can evaluate it.
  if (review) await page.setViewportSize({ width: 390, height: 844 });
  await field.fill('121');
  await field.press('Enter');
  let measurements;
  if (!shapes) {
    if (review) await page.getByRole('button', { name: 'Focus mode' }).click();
    else await params.filter({ hasText: '121 mm' }).waitFor({ timeout: 15000 });
    await ready();
    measurements = await page.evaluate(() => globalThis.partFixture.inspect());
    assert.deepEqual(measurements.policies, []);
    await review?.(page, 'save');
  } else {
    await page.waitForFunction(() => globalThis.partFixture.missed() === 1);
    assert.deepEqual(await page.evaluate(() => globalThis.partFixture.read()), changed);
  }
  await page.evaluate(() => globalThis.partFixture.close());
  assert.deepEqual(errors, []);
  for (const path of files.keys()) assert.ok(loaded.has(path), path);
  t.diagnostic(
    JSON.stringify({
      initialGzip: gzipSync(Buffer.from(js)).length + gzipSync(Buffer.from(css)).length,
      workerGzip: gzipSync(worker.js).length,
      wasmBytes: wasm.length,
    }),
  );
  return shapes ? changed : measurements.results;
}
