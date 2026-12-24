import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import process from 'node:process';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { chromium } from 'playwright';
import { roundingHost } from '../dev/round-host.mjs';

const [input, out] = process.argv.slice(2);
const { shell, protected: protectedFaces } = JSON.parse(readFileSync(input, 'utf8'));
const bundle = buildSync({
  stdin: {
    contents: `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {RoundPanel} from './apps/playground/src/simulation/round-panel';
createRoot(document.querySelector('main')).render(React.createElement(RoundPanel,{
 ...${JSON.stringify({ shell, protectedFaces })},designVolume:24000,onPreview:(bytes)=>{window.candidate=new TextDecoder().decode(bytes)}
}));
`,
    resolveDir: process.cwd(),
  },
  jsx: 'automatic',
  bundle: true,
  write: false,
  tsconfig: 'tsconfig.json',
}).outputFiles[0].text;
process.env.SIMP_ROUND_HOST = '1';
let run;
roundingHost().configureServer({
  middlewares: {
    use: (url, fn) => {
      run = fn;
    },
  },
});
const server = createServer((req, res) => {
  if (req.url === '/__simp-round') return run(req, res);
  if (req.url === '/main.js') {
    res.setHeader('Content-Type', 'text/javascript');
    return res.end(bundle);
  }
  res.setHeader('Content-Type', 'text/html');
  res.end(
    '<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width, initial-scale=1"><style>body{font:16px/1.6 sans-serif;color:#183247}main{max-width:600px;margin:auto}button,fieldset{padding:8px;border:1px solid #aaa;border-radius:6px}label{display:block}button{background:#075e64;color:white;margin:2px}</style><main></main><script src="/main.js"></script>',
  );
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const url = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  for (const width of [1440, 390]) {
    const page = await browser.newPage({
      viewport: { width, height: 900 },
      isMobile: width === 390,
      hasTouch: width === 390,
    });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });
    await page.goto(url);
    await page.locator('summary').click();
    await page.getByRole('checkbox').check();
    await page.getByText('隅Rを自動適用').click();
    await page.getByText('隅R付き立体をCADで確認').click({ timeout: 98000 });
    assert((await page.locator('main').innerText()).includes('79.6016%'));
    assert((await page.locator('svg polygon').count()) > 100);
    const download = async (label, name) => {
      const [d] = await Promise.all([page.waitForEvent('download'), page.getByText(label).click()]);
      await d.saveAs(join(out, width + name));
      return readFileSync(await d.path(), 'utf8');
    };
    const step = await download('隅R付きSTEPを保存', '.step');
    assert.equal(step, await page.evaluate(() => globalThis.candidate));
    const record = JSON.parse(await download('隅Rの検証記録を保存', '.json'));
    assert.equal(record.sha256, createHash('sha256').update(step).digest('hex'));
    assert(
      await page.evaluate(
        () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
      ),
    );
    await page.screenshot({ path: join(out, width + '.png'), fullPage: true });
    await page.getByRole('spinbutton').fill('0');
    assert(await page.getByText('隅Rを自動適用').isDisabled());
    assert.equal(await page.locator('svg').count(), 0);
    assert.deepEqual(errors, []);
    await page.close();
  }
} finally {
  await browser.close();
  server.close();
}
