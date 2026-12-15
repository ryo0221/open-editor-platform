// Exercise the published JS and CSS in the same shadow boundary as the owner page.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { virtualBrowser } from '../passkeys/virtual.mjs';
import { supervise } from './jobs/testing.mjs';
import { createHeadless, contentHash } from '../../../../work/remote-host/sdk/index.js';
import { tmpdir } from 'node:os';
import { checkPublication, checkStatic, publishStatic, assetVersion } from './editor-assets.mjs';
import { output } from './build.mjs';

test('owner editor keyboard and selection', async (t) => {
  const { context, page } = await virtualBrowser(t);
  const prefix = await checkStatic(join(output, 'static'));
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await context.route('https://owner.test/**', async (route) => {
    const path = new globalThis.URL(route.request().url()).pathname;
    if (path === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><meta charset=utf-8><body></body>',
      });
    if (!/^\/edit\/[a-f0-9]{64}\/(chunks\/)?[a-z0-9_-]+\.(js|css)$/i.test(path))
      return route.abort();
    return route.fulfill({
      contentType: path.endsWith('.css') ? 'text/css' : 'text/javascript',
      body: await readFile(join(output, 'static', path)),
    });
  });
  const sdk = await createHeadless({ timeZone: 'UTC' });
  async function open(kind, shadow = true, initial) {
    await page.goto('https://owner.test/');
    const content = initial ?? sdk.create(kind, 1).content;
    await page.evaluate(
      async ({ kind, content, shadow, prefix }) => {
        const doc = globalThis.document;
        const root = shadow ? doc.body.attachShadow({ mode: 'open' }) : doc.body;
        const node = doc.createElement('div');
        const style = doc.createElement('link');
        style.rel = 'stylesheet';
        style.href = prefix + kind + '.css';
        const loaded = new Promise((resolve, reject) => {
          style.onload = resolve;
          style.onerror = () => reject(Error('CSS'));
        });
        root.append(style, node);
        const editor = await import(prefix + kind + '.js');
        await loaded;
        globalThis.currentDraft = editor.mount(node, {
          kind,
          content,
          onChange() {},
          onError() {
            throw Error('render failed');
          },
        });
      },
      { kind, content, shadow, prefix },
    );
    return content;
  }
  for (const shadow of [true, false])
    await t.test(
      'native toolbar and menu arrows in ' + (shadow ? 'shadow root' : 'document'),
      async () => {
        await open('slide', shadow);
        const trigger = page.getByRole('button', { name: 'Slide insert options', exact: true });
        const toolbar = page.getByRole('toolbar').filter({ has: trigger });
        const controls = toolbar.locator('button:visible:enabled,select:visible,input:visible');
        await trigger.focus({ timeout: 3000 });
        await page.keyboard.press('Home');
        const focused = (locator) =>
          locator.evaluate((el) => el === el.getRootNode().activeElement);
        assert.ok(await focused(controls.nth(0)));
        await page.keyboard.press('ArrowRight');
        assert.ok(await focused(controls.nth(1)));
        await page.keyboard.press('ArrowLeft');
        assert.ok(await focused(controls.nth(0)));
        await trigger.click();
        const items = page.locator('[data-editor-menu] button:enabled');
        await items.first().focus();
        await page.keyboard.press('ArrowDown');
        assert.ok(await focused(items.nth(1)));
        await page.keyboard.press('ArrowUp');
        assert.ok(await focused(items.nth(0)));
      },
    );
  await t.test('Office exports without a Host provider are visibly disabled', async () => {
    for (const [kind, label, format] of [
      ['document', 'Export document', 'DOCX'],
      ['slide', 'Export visual', 'PPTX'],
    ]) {
      await open(kind);
      await page.getByRole('button', { name: label, exact: true }).click({ timeout: 5000 });
      const action = page.locator('[data-editor-menu] button').filter({ hasText: format });
      await action.waitFor({ timeout: 4000 });
      assert.equal(await action.isDisabled(), true);
      assert.ok(await action.getAttribute('title'));
    }
  });
  await t.test('Host blocks native file exports before font loads or rasterization', async () => {
    const requested = [];
    page.on('request', (r) => {
      if (r.url().includes('/office-fonts/') || r.url().startsWith('blob:'))
        requested.push(r.resourceType());
    });
    page.on('download', () => requested.push('download'));
    for (const [kind, trigger, format] of [
      ['document', 'Export document', 'PDF'],
      ['slide', 'Export visual', 'PNG'],
      ['slide', 'Export visual', 'PDF'],
    ]) {
      await open(kind);
      await page.getByRole('button', { name: trigger, exact: true }).click({ timeout: 5000 });
      await page
        .locator('[data-editor-menu] button')
        .filter({ hasText: format })
        .first()
        .click({ timeout: 5000 });
      if (kind === 'slide' && format === 'PDF') {
        await page
          .getByRole('button', { name: /^Export file$|^書き出す$/ })
          .click({ timeout: 5000 });
      }
      await page
        .locator('.owner-surface')
        .getByText(/この画面ではファイルに書き出せません/)
        .first()
        .waitFor({ timeout: 4000 });
    }
    assert.deepEqual(requested, []);
  });
  await t.test('menu items remain clickable across the shadow boundary', async () => {
    await open('slide');
    const trigger = page.getByRole('button', { name: 'Slide insert options', exact: true });
    await trigger.click({ timeout: 5000 });
    const menu = page.locator('[data-editor-menu]');
    await menu.locator('button').first().click({ timeout: 5000 });
    const batch = await page.evaluate(() => globalThis.currentDraft.prepare());
    assert.ok(
      batch.operations.some(
        (o) => o.input.field === 'slides' && o.input.value[0].objects.some((obj) => obj.table),
      ),
    );
    if (!(await menu.count())) await trigger.click();
    await page.getByRole('button', { name: '下書きを元に戻す' }).click();
    assert.equal(await menu.count(), 0);
  });
  await t.test('native Slide export settings carry the scoped motion format upgrade', async () => {
    const before = await open('slide');
    assert.equal(before.schemaVersion, 2);
    await page.getByRole('button', { name: 'Export visual', exact: true }).click({ timeout: 5000 });
    await page.getByRole('button', { name: 'Export PDF', exact: true }).click({ timeout: 5000 });
    const mode = page.locator('.slide-export-settings select');
    await mode.waitFor({ timeout: 5000 });
    const next = (await mode.inputValue()) === 'final' ? 'steps' : 'final';
    await mode.selectOption(next);
    await page.locator('.slide-export-hold button').first().click({ timeout: 5000 });
    const batch = await page.evaluate(() => globalThis.currentDraft.prepare());
    assert.ok(
      batch.operations.some((o) => o.input.field === 'schemaVersion' && o.input.value === 3),
    );
    assert.ok(
      batch.operations.some(
        (o) => o.input.field === 'exportSettings' && o.input.value.pdf.pageMode === next,
      ),
    );
  });
  await t.test('native estimate currency and rounding produce owner operations', async () => {
    await open('estimate');
    await page.getByRole('button', { name: '説明・通貨を編集' }).click({ timeout: 5000 });
    await page.getByLabel('通貨コード').fill('USD');
    await page.getByLabel('金額の丸め').selectOption('floor');
    await page.getByRole('button', { name: '項目を確定' }).click();
    const batch = await page.evaluate(() => globalThis.currentDraft.prepare());
    assert.ok(
      batch.operations.some((o) => o.input.field === 'currency' && o.input.value.code === 'USD'),
    );
    assert.ok(
      batch.operations.some((o) => o.input.field === 'rounding' && o.input.value === 'floor'),
    );
  });
  await t.test('drawing and deleting the last stroke still allows a dialogue save', async () => {
    const created = await supervise({
      task: 'create',
      kind: 'design',
      actor: 'human/test',
      inputs: { timeZone: 'UTC' },
    });
    assert.equal(created.error, null);
    await page.setViewportSize({ width: 1280, height: 870 });
    const content = await open('design', true, created.data.version.content);
    const click = async (name) =>
      page.getByRole('button', { name, exact: true }).click({ timeout: 5000 });
    await click('Designで詳細編集');
    await click('直線を描く');
    const path = page.getByRole('button', { name: 'Design object Editable path', exact: true });
    await path.waitFor({ timeout: 5000 });
    await page.getByRole('application', { name: 'Design canvas', exact: true }).press('Delete');
    await path.waitFor({ state: 'detached', timeout: 5000 });
    await click('漫画ワークスペース');
    await click('台詞を追加');
    const proposal = await page.evaluate(() => globalThis.currentDraft.prepare());
    const current = {
      content,
      base: { artifactId: 'page', versionId: 'v1', contentHash: await contentHash(content) },
    };
    const saved = await supervise({
      task: 'save',
      kind: 'design',
      actor: 'human/test',
      inputs: { timeZone: 'UTC' },
      current,
      proposal,
    });
    assert.equal(saved.error, null);
    const value = saved.data.version.content;
    assert.equal(value.schemaVersion, 3);
    assert.ok(!value.elements.some((e) => e.path));
    assert.ok(value.elements.some((e) => e.text === '台詞'));
  });
  await t.test('event details survive array selection', async () => {
    await open('schedule');
    await page.getByRole('button', { name: 'New event', exact: true }).click();
    const title = page.getByLabel('Event title', { exact: true });
    await title.fill('Planning');
    await title.press('Tab');
    assert.equal(await title.inputValue(), 'Planning');
    const batch = await page.evaluate(() => globalThis.currentDraft.prepare());
    assert.ok(batch.operations.some((o) => o.input.value.some((e) => e.title === 'Planning')));
  });
  await t.test('editing a comment does not delete the selected rung', async () => {
    await open('ladder');
    const add = page.getByRole('button', { name: 'Add rung', exact: true });
    await add.click();
    await add.click();
    await page.locator('.lad-rung-no').first().click();
    const field = page.getByLabel('Comment', { exact: true });
    await field.fill('Text!');
    await field.press('End');
    await field.press('Backspace');
    await field.press('Home');
    await field.press('Delete');
    assert.equal(await field.inputValue(), 'ext');
    await field.press('Enter');
    assert.equal(await page.locator('[data-rung]').count(), 2);
    const first = page.locator('[data-rung]').first();
    assert.equal(await first.locator('.lad-comment').textContent(), 'ext');
    await page.getByRole('button', { name: '下書きを元に戻す' }).click();
    assert.equal(await first.locator('.lad-comment').count(), 0);
    await page.getByRole('button', { name: '下書きをやり直す' }).click();
    assert.equal(await first.locator('.lad-comment').textContent(), 'ext');
  });
  await t.test('document keyboard history stays local', async () => {
    await open('document');
    const input = page.locator('.ProseMirror').first();
    await input.click();
    await page.keyboard.press('Control+Home');
    await page.keyboard.insertText('Typing');
    assert.match(await input.textContent(), /Typing/);
    await page.keyboard.press('Control+z');
    await page.waitForFunction(
      () =>
        !globalThis.document.body.shadowRoot
          .querySelector('.ProseMirror')
          .textContent.includes('Typing'),
    );
    assert.doesNotMatch(await input.textContent(), /Typing/);
    await page.keyboard.press('Control+Shift+z');
    await input.filter({ hasText: 'Typing' }).waitFor();
    assert.match(await input.textContent(), /Typing/);
  });
  assert.deepEqual(errors, []);
});

test('any editor, style, worker or chunk change requires a new URL for the entire page', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'editor-assets-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const files = {
    'canvas.js': 'a',
    'canvas.css': 'b',
    'factory.js': 'c',
    'factory.css': 'd',
    'factory-run-worker.js': 'e',
    'chunks/common.js': 'f',
  };
  const version = assetVersion(files);
  const prefix = await publishStatic(dir, files);
  assert.equal(prefix, '/edit/' + version + '/');
  assert.equal(assetVersion(Object.fromEntries(Object.entries(files).reverse())), version);
  for (const name of Object.keys(files)) {
    assert.notEqual(assetVersion({ ...files, [name]: 'other' }), version);
    await writeFile(join(dir, prefix, name), 'other');
    await assert.rejects(checkStatic(dir), /version mismatch/);
    await writeFile(join(dir, prefix, name), files[name]);
  }
  await writeFile(join(dir, prefix, 'document.html'), '<html>');
  await assert.rejects(checkStatic(dir), /Unexpected static asset/);
});

test('static publication refuses an unversioned entry next to the current version', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'editor-assets-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await publishStatic(dir, { 'canvas.js': 'a', 'canvas.css': 'b' });
  await writeFile(join(dir, 'edit', 'document.js'), '');
  await assert.rejects(checkStatic(dir), /Unexpected static version/);
});

test('preflight refuses a valid static tree paired with the wrong auth build', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'editor-preflight-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const prefix = await publishStatic(join(dir, 'static'), { 'canvas.js': 'a', 'canvas.css': 'b' });
  for (const path of ['canvas.js', 'canvas.css']) {
    await writeFile(join(dir, 'auth.js'), prefix + path);
    await assert.rejects(checkPublication(dir), /versions differ/);
  }
  assert.match(await checkPublication(output), /^\/edit\/[a-f0-9]{64}\/$/);
});
