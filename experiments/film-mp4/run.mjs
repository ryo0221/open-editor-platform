import { URL } from 'node:url';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import process from 'node:process';
import { chromium } from 'playwright';

const directory = process.argv[2];
if (!directory) throw Error('Specify a new scratch directory');
const replay = process.argv[3] === '--oracle';
const receipt = replay ? 'oracle.json' : 'browser.json';
if (!replay) await mkdir(directory);
const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
});
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const origin = 'http://localhost:8178/';
  const saved = new Map();
  await page.route('**/*', async (route) => {
    const req = route.request();
    if (!req.url().startsWith(origin)) return route.abort();
    const name = req.url().slice(origin.length);
    if (['', 'audio.mjs', 'mux.mjs', 'profile.mjs'].includes(name))
      return route.fulfill({
        contentType: name ? 'text/javascript' : 'text/html',
        body: await readFile(new URL(name || 'probe.html', import.meta.url)),
      });
    if (replay && name === 'oracle.mp4' && req.method() === 'GET')
      return route.fulfill({
        contentType: 'video/mp4',
        body: await readFile(join(directory, name)),
      });
    if (!(replay ? [receipt] : ['fixture.mp4', 'h264-only.mp4', receipt]).includes(name))
      return route.abort();
    if (req.method() === 'POST') {
      const bytes = req.postDataBuffer();
      await writeFile(join(directory, name), bytes, { flag: 'wx' });
      saved.set(name, bytes);
      return route.fulfill({ status: 201 });
    }
    return saved.has(name)
      ? route.fulfill({ contentType: 'video/mp4', body: saved.get(name) })
      : route.abort();
  });

  await Promise.all([
    page.waitForResponse((response) => response.url() === origin + receipt, { timeout: 60000 }),
    page.goto(origin + (replay ? '#oracle' : '')),
  ]);
  if (errors.length) throw Error(errors.join('\n'));
  const report = JSON.parse(saved.get(receipt).toString());
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  const av = replay ? report : report.output['fixture.mp4'];
  if (
    (!replay && av?.status !== 'PASS') ||
    av.player?.status !== 'PASS' ||
    av.audioDecode?.status !== 'PASS'
  )
    process.exitCode = 1;
} finally {
  await browser.close();
}
