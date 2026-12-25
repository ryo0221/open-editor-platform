import { expect, type Page, type Locator, type TestInfo, type Route } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { viewportPixels } from './viewport-pixels';
async function verifyGestures(view: Locator, info: TestInfo) {
  const page = view.page();
  const scene = view.locator('.simulation-viewport').first();
  const canvas = scene.locator('canvas');
  const b = (await canvas.boundingBox())!;
  const x = Math.round(b.x + b.width * 0.45),
    y = Math.round(b.y + b.height * 0.5);
  const camera = () => scene.evaluate((el) => ({ ...(el as HTMLElement).dataset }));
  const start = await camera();
  const mouse = async (button: 'left' | 'right', back = false) => {
    await page.mouse.move(x, y);
    await page.mouse.down({ button });
    await page.mouse.move(x + 32, y + 12, { steps: 5 });
    if (back) await page.mouse.move(x, y, { steps: 5 });
    await page.mouse.up({ button });
  };
  const cdp = info.project.use.hasTouch ? await page.context().newCDPSession(page) : undefined;
  const gesture = async (pan: boolean) => {
    if (!cdp) return mouse(pan ? 'right' : 'left');
    const points = (d: number) =>
      (pan ? [-20, 20] : [0]).map((dx, id) => ({ x: x + dx + d, y: y + d / 2, id }));
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points(0) });
    for (const d of [10, 20, 30, 40])
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: points(d) });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  const probe = view.locator('.cae-probe');
  await mouse('left', true);
  await expect(probe).toHaveCount(0);
  await gesture(false);
  await expect
    .poll(async () => (await camera()).viewPosition, { timeout: 6000 })
    .not.toBe(start.viewPosition);
  const rotated = await camera();
  await expect(probe).toHaveCount(0);
  await gesture(true);
  await expect
    .poll(async () => (await camera()).viewTarget, { timeout: 6000 })
    .not.toBe(rotated.viewTarget);
  await cdp?.detach();
  await expect(probe).toHaveCount(0);
  await writeFile(
    info.outputPath('gestures.json'),
    JSON.stringify({ start, rotated, panned: await camera() }),
  );
  await view.getByRole('button', { name: '全体表示', exact: true }).click();
  await view.getByText('断面・透過', { exact: true }).focus();
  await page.keyboard.press('Enter');
  const input = view.getByLabel('表面標本番号');
  for (let i = 0; i < 12 && !(await input.evaluate((el) => el === document.activeElement)); i++)
    await page.keyboard.press('Tab');
  await expect(input).toBeFocused({ timeout: 3000 });
  await page.keyboard.type('12');
  await page.keyboard.press('Tab');
  await expect(view.getByText('標本を表示', { exact: true })).toBeFocused({ timeout: 3000 });
  await page.keyboard.press('Enter');
  await expect(view.getByLabel('同一座標の標本')).toHaveValue('11', { timeout: 4000 });
  await page.screenshot({ path: info.outputPath('keyboard.png') });
  await view.getByText('標本を閉じる', { exact: true }).click();
}

export async function verifyFollowup(page: Page, panel: Locator, info: TestInfo) {
  const open = panel.getByRole('button', { name: '解析結果を3Dで確認' });
  const view = page.getByRole('dialog', { name: '解析結果の3D表示' });
  const field = view.getByLabel('表示する物理量');
  const watch = process.env.CAD_LARGE_VIEW
    ? await (await import('./history-acceptance')).observePlayback(page, '.cae-review')
    : undefined;
  await open.click();
  const canvas = view.locator('canvas').first();
  await expect.poll(async () => (await viewportPixels(canvas)).count).toBeGreaterThan(500);
  if (process.env.CAD_LARGE_VIEW) await verifyGestures(view, info);
  const b = (await canvas.boundingBox())!;
  const pos = { x: b.width * 0.3, y: b.height * 0.5 };
  if (info.project.use.hasTouch) await canvas.tap({ position: pos });
  else await canvas.click({ position: pos });
  await expect(view.locator('.cae-probe')).toContainText('選択時の交点', { timeout: 6000 });
  await page.screenshot({ path: info.outputPath('probe.png') });
  if (process.env.CAD_LARGE_VIEW) {
    const response = page.waitForResponse((r) => r.url().endsWith('/__step-study'), {
      timeout: 20000,
    });
    await view.getByText('選択領域の詳細を取得').click();
    const detail = await (await response).json();
    expect(detail.owners.length).toBeLessThanOrEqual(512);
    await expect(view).toContainText(
      '詳細 ' + (detail.first + 1) + '–' + (detail.first + detail.owners.length) + ' 面',
      { timeout: 10000 },
    );
    await page.screenshot({ path: info.outputPath('detail.png') });
    const raw = JSON.parse(await readFile(info.outputPath('step2.json'), 'utf8'));
    expect(raw.surface.preview.count).toBeGreaterThan(6000);
    expect(raw.mesh).toBe(detail.mesh);
    expect(raw.surface.owners.slice(detail.first, detail.first + detail.owners.length)).toEqual(
      detail.owners,
    );
    const request = '**/__step-study';
    const slot = raw.surface.preview.count * 3;
    const select = async (id: number) => {
      await view.getByText('断面・透過', { exact: true }).click();
      await view.getByLabel('表面標本番号').fill(String(id + 1));
      await view.getByText('標本を表示', { exact: true }).click();
    };
    const verify = async (part: typeof detail) => {
      const probe = view.locator('.cae-probe');
      await expect(probe).toContainText('要素 ' + part.owners[0]);
      const position = part.nodes
        .slice(9, 12)
        .map((v: number) => v.toFixed(4))
        .join(', ');
      await expect(probe).toContainText('元標本 ' + position + ' mm');
      const value = Math.hypot(...part.displacement.slice(9, 12)).toPrecision(6);
      await expect(probe.locator('option:checked')).toContainText(
        '#' + (slot + 1) + ' · ' + value + ' mm',
      );
    };
    // Hold B while selecting a midpoint in A at the same transient buffer offset.
    await select(detail.first === 0 ? 512 * 3 : 0);
    let resume!: () => void;
    const delay = new Promise<void>((done) => {
      resume = done;
    });
    const hold = async (route: Route) => {
      const response = await route.fetch();
      await delay;
      await route.fulfill({ response });
    };
    await page.route(request, hold);
    const next = page.waitForResponse((r) => r.url().endsWith('/__step-study'));
    await view.getByText('選択領域の詳細を取得').click();
    try {
      await select(slot);
      await verify(detail);
    } finally {
      resume();
    }
    const second = await (await next).json();
    await page.unroute(request, hold);
    await writeFile(info.outputPath('step3.json'), JSON.stringify(detail));
    await writeFile(info.outputPath('step4.json'), JSON.stringify(second));
    expect(second.first).not.toBe(detail.first);
    await expect(view.locator('.cae-probe')).toHaveCount(0, { timeout: 8000 });
    await select(slot);
    await verify(second);
    for (const action of ['cancel', 'switch', 'close']) {
      let release!: () => void;
      let finished!: () => void;
      const complete = new Promise<void>((done) => {
        finished = done;
      });
      const gate = new Promise<void>((done) => {
        release = done;
      });
      const late = async (r: Route) => {
        await gate;
        await r.fulfill({ json: second }).catch(() => {});
        finished();
      };
      await page.route(request, late);
      const pending = page.waitForRequest(request);
      await view.getByText('選択領域の詳細を取得').click();
      await pending;
      if (action === 'cancel') await view.getByText('詳細読込中止').click();
      if (action === 'switch') await field.selectOption('von-mises');
      if (action === 'close') await page.keyboard.press('Escape');
      release();
      await complete;
      await page.unroute(request, late);
      if (action !== 'close')
        await expect(view).not.toContainText('詳細 ' + (second.first + 1) + '–');
    }
    await expect(view).toHaveCount(0);
    await expect.poll(() => watch!.evaluate((w) => w.counts().live), { timeout: 5000 }).toBe(0);
    const stats = await watch!.evaluate((w) => {
      w.restore();
      return w.counts();
    });
    expect(stats.made).toBeGreaterThan(0);
    await writeFile(info.outputPath('resources.json'), JSON.stringify(stats));
    await watch!.dispose();
    return;
  }
  await view.getByText('標本を閉じる').click();
  await field.selectOption('sync');
  await expect(view.locator('canvas')).toHaveCount(2);
  const slider = view.getByLabel('変形補間率');
  const raw = JSON.parse(await readFile(info.outputPath('step2.json'), 'utf8'));
  const positions = [];
  for (const i of [0, 10, 20]) {
    await slider.fill(String(i));
    await expect(view).toContainText('表示用補間 ' + i * 5 + '%');
    for (const pane of await view.locator('canvas').all())
      await expect.poll(async () => (await viewportPixels(pane)).count).toBeGreaterThan(300);
    const rendered = JSON.parse((await view.getAttribute('data-sync'))!);
    const gain = Number((await view.innerText()).match(/倍率 ×([0-9.]+)/)?.[1]);
    for (const [j, r] of rendered.entries()) {
      const a = (j ? raw.trials[1] : raw).surface;
      for (let k = 0; k < 3; k++) {
        const t = r.node * 3 + k;
        expect(r.xyz[k]).toBeCloseTo(a.nodes[t] + gain * (i / 20) * a.displacement[t], 4);
      }
    }
    positions.push({ i, gain, rendered });
    await page.screenshot({ path: info.outputPath('sync-' + i + '.png') });
  }
  await writeFile(info.outputPath('sync.json'), JSON.stringify(positions));
  await view.getByLabel('比較先 B').selectOption('1');
  await slider.fill('10');
  for (const side of ['A', 'B', 'both']) {
    await view.getByLabel('同期表示').selectOption(side);
    await expect(slider).toHaveValue('10');
  }
  await view.getByRole('button', { name: '実寸', exact: true }).click();
  await expect(view).toContainText('倍率 ×1 ·');
  await view.getByLabel('次のコマ').click();
  await expect(slider).toHaveValue('11');
  await page.keyboard.press('Escape');
  await panel.getByText('解析結果の保存・復元').click();
  await panel.getByText('解析結果を保存', { exact: true }).click();
  await expect(panel.getByText('保存完了', { exact: true })).toBeVisible({ timeout: 20000 });
  page.on('response', async (r) => {
    if (/__cad-(audit|variant)/.test(r.url())) {
      await writeFile(info.outputPath(r.url().split('/').at(-1) + '.json'), await r.body());
    }
  });
  await panel.getByText('79.60% 独立CAD比較').click();
  await panel.getByRole('button', { name: /変更STEPを独立再解析/ }).click();
  await expect(panel.getByText(/独立解析の条件・品質|変更STEPの独立再解析完了/)).toHaveText(
    '変更STEPの独立再解析完了',
    { timeout: 120000 },
  );
  await expect(view).toBeVisible({ timeout: 360000 });
  await field.selectOption('split');
  await expect(view.locator('.cae-deltas')).toContainText('独立STEP');
  await expect(view.locator('.cae-deltas')).toContainText('局所差は未評価');
  const audit = JSON.parse(await readFile(info.outputPath('__cad-audit.json'), 'utf8'));
  await expect(view).toHaveAttribute('data-mesh', audit.mesh);
  await page.screenshot({ path: info.outputPath('independent.png') });
  await field.selectOption('overlay');
  await expect(view.locator('canvas')).toHaveCount(1);
  await page.screenshot({ path: info.outputPath('overlay.png') });
  await page.keyboard.press('Escape');
}

async function historySnapshot(dialog: Locator, info: TestInfo, label: string) {
  const pending = dialog.page().waitForEvent('download');
  await dialog.getByText('表示フレームJSON').click();
  const path = info.outputPath(label + '.json');
  await (await pending).saveAs(path);
  const snapshot = JSON.parse(await readFile(path, 'utf8'));
  await expect(dialog).toHaveAttribute('data-step', String(snapshot.index));
  const { display, section, samples } = snapshot.frame;
  const layers = display.layers.filter(Boolean);
  expect(layers.length).toBeGreaterThan(0);
  if (section) {
    expect(section).toMatchObject({ axis: samples ? 2 : 0, reverse: true });
    expect(display.opacity).toBe(55);
    for (const layer of layers)
      expect(layer.lo[section.axis]).toBeGreaterThanOrEqual(section.offset - 1e-4);
  }
  if (samples) {
    const ids = samples.points.flatMap((p: number[], i: number) =>
      Number.isFinite(samples.values[i]) && (!section || p[section.axis] >= section.offset)
        ? [i]
        : [],
    );
    expect(display.sampleIds).toEqual(ids);
    if (display.marker !== null) expect(ids).toContain(display.marker);
  }
  return snapshot;
}

async function verifySection(dialog: Locator, info: TestInfo, name: string) {
  const page = dialog.page(),
    size = page.viewportSize()!;
  const scrub = dialog.locator('aside input[type=range]').first();
  const end = Number(await scrub.getAttribute('max'));
  const step = String(Math.max(1, end - 1));
  const initial = await historySnapshot(dialog, info, name + '-cut');
  await dialog.getByLabel('先頭', { exact: true }).click();
  await dialog.getByRole('button', { name: '再生', exact: true }).click();
  await expect(dialog).not.toHaveAttribute('data-step', '0', { timeout: 8000 });
  await dialog.getByRole('button', { name: '停止', exact: true }).click();
  await page.setViewportSize({ width: size.height, height: size.width });
  await scrub.fill(step);
  await expect(dialog).toHaveAttribute('data-step', step);
  await expect
    .poll(async () => (await viewportPixels(dialog.locator('canvas'))).count, { timeout: 8000 })
    .toBeGreaterThan(20);
  const rotated = await historySnapshot(dialog, info, name + '-rotated');
  expect(rotated.frame.section).toEqual(initial.frame.section);
  await page.screenshot({ path: info.outputPath(name + '-rotated.png') });
  await page.setViewportSize(size);
  await scrub.fill(String(end));
  await expect(dialog).toHaveAttribute('data-step', String(end));
  const back = await historySnapshot(dialog, info, name + '-back');
  expect(back.frame.section).toEqual(initial.frame.section);
  return back;
}

export async function inspectHistory(dialog: Locator, info: TestInfo, name: string) {
  await dialog.getByText('断面・透過', { exact: true }).click();
  if (name === 'same') {
    // The recontact plane lies entirely on the discarded side of this X cut.
    await dialog.getByLabel('断面軸').selectOption('0');
    await dialog.getByLabel('反転').check();
    await dialog.getByText('断面・透過', { exact: true }).click();
    await expect(dialog.locator('canvas')).toHaveCount(0);
    await dialog.getByRole('button', { name: '断面の外 · 解除' }).click();
    await expect(dialog.locator('canvas')).toBeVisible();
    await dialog.getByText('断面・透過', { exact: true }).click();
  }
  await dialog.getByLabel('断面軸').selectOption(name === 'simp' ? '0' : '2');
  await dialog.getByLabel('透過率').fill('45');
  await dialog.getByLabel('反転').check();
  await dialog.getByText('断面・透過', { exact: true }).click();
  await dialog.getByLabel('前のコマ').click();
  await dialog.getByLabel('次のコマ').click();
  const cut = await verifySection(dialog, info, name);
  await dialog.page().screenshot({ path: info.outputPath(name + '-cut.png') });
  await dialog.getByText('断面・透過', { exact: true }).click();
  await expect(dialog.getByLabel('反転')).toBeChecked();
  await dialog.getByText('表示を戻す').click();
  await expect
    .poll(async () => (await viewportPixels(dialog.locator('canvas'))).count)
    .toBeGreaterThan(300);
  const restored = await historySnapshot(dialog, info, name + '-restored');
  expect(restored.index).toBe(cut.index);
  expect(restored.frame.section).toBeUndefined();
  expect(restored.frame.display.opacity).toBe(100);
  expect(restored.frame.surface).toEqual(cut.frame.surface);
  expect(restored.frame.samples).toEqual(cut.frame.samples);
  if (name === 'simp') {
    const layer = restored.frame.display.layers[0];
    // resultDisplay emits both windings for each triangle of a surface-only history.
    expect(layer.triangles).toBe(2 * restored.frame.surface.triangles.length);
    expect(layer.lo[0]).toBeLessThan(cut.frame.section.offset);
    return;
  }
  const events = dialog.getByLabel('変化点');
  const options = events.locator('option');
  const k = (await options.allTextContents()).findIndex((t) =>
    t.includes(name === 'contact' ? '対応喪失' : name === 'same' ? '再接触' : '損傷開始'),
  );
  expect(k).toBeGreaterThan(0);
  await events.selectOption({ index: k });
  await expect(dialog).toContainText('記録増分のみ');
  const waiting = dialog.page().waitForEvent('download');
  await dialog.getByText('表示フレームJSON').click();
  const snapshot = JSON.parse(await readFile(await (await waiting).path(), 'utf8'));
  expect(snapshot.index).toBe(Number(await dialog.getAttribute('data-step')));
  expect(
    snapshot.frame.events.some((e: { points: number[] }) =>
      e.points.includes(snapshot.frame.probe),
    ),
  ).toBe(true);
  await expect(dialog.getByLabel('標本番号')).toHaveValue(String(snapshot.frame.probe + 1));
  if (name === 'contact') await pickContact(dialog, info, snapshot.frame.samples.points);
  await writeFile(info.outputPath(name + '-event.json'), JSON.stringify(snapshot));
  await dialog.page().screenshot({ path: info.outputPath(name + '-event.png') });
  await dialog.getByLabel('末尾').click();
}

async function pickContact(dialog: Locator, info: TestInfo, points: number[][]) {
  const { projected } = await import('./analysis-workspace');
  const canvas = dialog.locator('canvas');
  const camera = await dialog
    .locator('.simulation-viewport')
    .evaluate((el) => ({ ...(el as HTMLElement).dataset }) as Record<string, string>);
  const { width, height } = (await canvas.boundingBox())!;
  const value = dialog.getByLabel('標本番号');
  await value.fill('1');
  for (let i = 0; i < points.length; i += 7) {
    const [dx, dy] = projected(camera, points[i]);
    const position = { x: width / 2 + dx, y: height / 2 - dy };
    if (position.x < 2 || position.y < 2 || position.x >= width - 2 || position.y >= height - 2)
      continue;
    if (info.project.use.hasTouch) await canvas.tap({ position, timeout: 3000 });
    else await canvas.click({ position, timeout: 3000 });
    if (await dialog.getByText(/選択時の交点/).count()) break;
  }
  await expect(dialog).toContainText('選択時の交点', { timeout: 5000 });
  const selected = Number(await value.inputValue()) - 1;
  await expect(dialog).toContainText(points[selected].map((v) => v.toFixed(3)).join(' / '));
  await dialog.page().screenshot({ path: info.outputPath('contact-probe.png') });
  await value.fill('2');
  await expect(dialog.locator('.cae-peak')).toContainText('#2', { timeout: 3000 });
}

// A valid digest cannot establish that a record contains a complete analysis.
export async function rejectIncompleteArchive(panel: Locator) {
  const before = await panel.getByRole('link').getAttribute('href');
  const strength = panel.getByLabel('降伏耐力 MPa');
  const value = await strength.inputValue();
  await panel.evaluate(async () => {
    const cache = await caches.open('cae-results-v1');
    const key = '/__local-step-archive';
    const current = await (await cache.match(key))!.json();
    delete current.run.status;
    current.values.yieldMPa += 10;
    const bytes = new TextEncoder().encode(JSON.stringify(current));
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))).join('-');
    await cache.put(
      key,
      new Response(bytes, { headers: { 'x-size': String(bytes.length), 'x-check': hash } }),
    );
  });
  await panel.getByText('解析結果を復元', { exact: true }).click();
  await expect(panel).toContainText('解析状態が不完全');
  await expect(strength).toHaveValue(value);
  expect(await panel.getByRole('link').getAttribute('href')).toBe(before);
  await expect(panel.getByRole('button', { name: '解析結果を3Dで確認' })).toBeVisible();
}
