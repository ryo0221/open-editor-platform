import { chromium } from 'playwright';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import process from 'node:process';
const root = process.argv[2] + '/',
  report = JSON.parse(fs.readFileSync(root + 'results.json'));
await (async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ['--enable-unsafe-swiftshader', '--disable-dev-shm-usage'],
  });
  try {
    for (const [width, height] of [
      [1440, 1100],
      [390, 844],
    ]) {
      const p = await browser.newPage({
        viewport: { width, height },
        isMobile: width === 390,
        hasTouch: width === 390,
      });
      const errors = [];
      p.on('pageerror', (e) => errors.push(e.message));
      p.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text());
      });
      await p.route('http://127.0.0.1:8765/study.html', (route) =>
        route.fulfill({ path: root + 'study.html', contentType: 'text/html' }),
      );
      await p.goto('http://127.0.0.1:8765/study.html');
      await p.reload();
      await p.locator('button').first().click({ timeout: 6000 });
      for (const c of report.cases) {
        await p.locator('button[name=' + c.name + ']').click();
        const text = await p.locator('#data').innerText();
        if (c.accepted)
          for (const k of ['yield', 'brittle']) assert(text.includes(c[k].factor.toFixed(2)));
        else assert(text.includes('判定保留') && !text.includes('安全率'));
        assert(
          await p.evaluate(
            () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
          ),
        );
        await p.waitForTimeout(300);
        if (c.name === 'bar' || c.name === 'tight')
          await p.screenshot({ path: root + c.name + width + '.png', fullPage: true });
      }
      const [dl] = await Promise.all([p.waitForEvent('download'), p.locator('a').click()]);
      assert.deepEqual(JSON.parse(fs.readFileSync(await dl.path())), report);
      assert.deepEqual(errors, []);
      globalThis.console.log(width, 'OK');
    }
  } finally {
    await browser.close();
  }
})();
