import { viewportPixels } from './viewport-pixels';
import { expect, type Page, type TestInfo } from '@playwright/test';

type Level = {
  metrics: Record<string, number>;
  trace: number[];
  boundaryAudit: { referenceHash: string; displacementPoint: number[]; principalPoint: number[] };
};
// Derive expected screen coordinates independently from the read-back camera and the JSON peak.
export function projected(camera: Record<string, string>, point: number[]) {
  const read = (key: string) => camera[key].split(' ').map(Number);
  const target = read('viewTarget');
  const cross = (a: number[], b: number[]) =>
    a.map((_, i) => a[(i + 1) % 3] * b[(i + 2) % 3] - a[(i + 2) % 3] * b[(i + 1) % 3]);
  const z = read('viewPosition').map((v, i) => v - target[i]);
  const x = cross(read('viewUp'), z);
  return [x, cross(z, x)].map(
    (axis) =>
      (Number(camera.pxPerMm) * axis.reduce((sum, v, i) => sum + v * (point[i] - target[i]), 0)) /
      Math.hypot(...axis),
  );
}

export async function inspectWorkspace(
  page: Page,
  info: TestInfo,
  base: Level,
  trial: Level,
  error: number,
) {
  let solves = 0;
  page.on('request', (request) => {
    if (request.url().endsWith('/__step-study')) solves++;
  });
  const trigger = page.getByRole('button', { name: '解析結果を3Dで確認' });
  await page.getByRole('button', { name: '解析結果を3Dで確認' }).click();
  const view = page.getByRole('dialog', { name: '解析結果の3D表示' });
  await expect(view).toBeVisible();
  const canvas = view.locator('canvas').first();
  const pin = view.locator('.cae-peak');
  const field = view.getByLabel('表示する物理量');
  const records: unknown[] = [];
  const { readFile, writeFile } = await import('node:fs/promises');
  const rawStep = process.env.CAD_CAPTURE_STEP
    ? JSON.parse(await readFile(info.outputPath('step2.json'), 'utf8'))
    : undefined;
  // Independently reproject all solver samples, including the hidden side.
  async function projection(level: Level, pane: ReturnType<typeof view.locator>) {
    if (!rawStep) return;
    const data = level === base ? rawStep : rawStep.trials[1];
    expect(data.mesh).toBe(level.boundaryAudit.referenceHash);
    const nodes: number[] = data.surface.nodes;
    const { camera, w, h } = await pane.evaluate((el) => ({
      camera: { ...(el as HTMLElement).dataset } as Record<string, string>,
      w: el.clientWidth,
      h: el.clientHeight,
    }));
    let left = w,
      right = 0,
      top = h,
      bottom = 0;
    for (let i = 0; i < nodes.length; i += 3) {
      const [dx, dy] = projected(camera, nodes.slice(i, i + 3));
      left = Math.min(left, w / 2 + dx);
      right = Math.max(right, w / 2 + dx);
      top = Math.min(top, h / 2 - dy);
      bottom = Math.max(bottom, h / 2 - dy);
    }
    const fill = Math.max((right - left) / w, (bottom - top) / h);
    expect(Math.min(left, top, w - right, h - bottom)).toBeGreaterThan(1);
    expect(fill).toBeGreaterThanOrEqual(0.6);
    expect(fill).toBeLessThanOrEqual(0.95);
    return { samples: nodes.length / 3, left, right, top, bottom, fill, w, h };
  }
  async function shot(name: string, id: string, level: Level) {
    const audit = level.boundaryAudit;
    const [at, max, label, unit]: [number[], number, string, string] =
      id === 'displacement'
        ? [audit.displacementPoint, level.metrics['max-displacement'], '変位量', 'mm']
        : id === 'von-mises'
          ? [level.trace.slice(0, 3), level.metrics['max-von-mises'], 'ミーゼス応力', 'MPa']
          : [audit.principalPoint, level.trace[4], '最大主応力', 'MPa'];
    await expect(view).toHaveAttribute('data-mesh', audit.referenceHash);
    await expect(field).toHaveValue(id);
    await expect(view.locator('aside > .cae-choice > [aria-pressed=true]')).toHaveText(
      level === trial ? '横収縮 0.3 mm' : '基準',
    );
    await expect(view.locator('.cae-legend')).toContainText(label + ' · ' + unit);
    await expect(pin).toContainText('全要素最大（投影）');
    await expect(pin).toContainText(max.toPrecision(4) + ' ' + unit);
    if (level === trial) {
      await expect(view).toContainText((100 * error).toFixed(3) + '%');
      await expect(view).toContainText('降伏・脆性引張の安全率は判定保留');
      await expect(view.locator('.cae-note')).toContainText('変更CADの独立再解析は未実施');
    } else await expect(view.locator('.cae-verdict')).not.toContainText('判定保留');
    await page.evaluate(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
    );
    await page.screenshot({ path: info.outputPath(name + '.png') });
    const visible = await visibleModel(page);
    const stats = { ...visible, sourceBytes: Number(await view.getAttribute('data-source-bytes')) };
    const camera = (await view
      .locator('.simulation-viewport')
      .evaluate((el) => ({ ...(el as HTMLElement).dataset }))) as Record<string, string>;
    const [dx, dy] = projected(camera, at);
    const box = (await canvas.boundingBox())!,
      marker = (await pin.boundingBox())!;
    const x = marker.x + marker.width / 2 - box.x,
      y = marker.y + marker.height / 2 - box.y;
    const distance = Math.hypot(x - box.width / 2 - dx, y - box.height / 2 + dy);
    const record = {
      name,
      ...stats,
      projection: await projection(level, view.locator('.simulation-viewport')),
      x,
      y,
      distance,
      occluded: await pin.getAttribute('data-occluded'),
      max,
      unit,
    };
    records.push(record);
    await writeFile(info.outputPath('visibility.json'), JSON.stringify(records[0]));
    await writeFile(info.outputPath('views.json'), JSON.stringify(records, null, 2));
    expect(visible.valid, JSON.stringify(record)).toBe(true);
    expect(distance).toBeLessThan(1);
    return record;
  }
  await shot('01-result', 'displacement', trial);
  for (const transform of ['scale(0)', 'scale(0.1)', 'translateX(85%)']) {
    await canvas.evaluate((el, value) => (el.style.transform = value), transform);
    expect((await visibleModel(page)).valid).toBe(false);
  }
  await canvas.evaluate((el) => el.style.removeProperty('transform'));
  const stage = view.locator('.cae-stage');
  await stage.evaluate((el) => {
    const cover = document.createElement('aside');
    cover.id = 'occlusion-test';
    cover.style.cssText = 'position:absolute;inset:0;background:white;z-index:10;max-height:none';
    el.append(cover);
  });
  expect((await visibleModel(page)).valid).toBe(false);
  await stage.locator('#occlusion-test').evaluate((el) => el.remove());
  await view.getByLabel('表示する物理量').selectOption('von-mises');
  const iso = await shot('02-stress', 'von-mises', trial);
  await view.getByRole('button', { name: '基準', exact: true }).click();
  await shot('03-base', 'von-mises', base);
  await view.getByRole('button', { name: /横収縮/ }).click();
  await view.getByLabel('視点', { exact: true }).selectOption('正面');
  const front = await shot('04-front', 'von-mises', trial);
  expect(Math.hypot(iso.x - front.x, iso.y - front.y)).toBeGreaterThan(5);
  await view.getByLabel('表示する物理量').selectOption('principal-1');
  await shot('05-principal', 'principal-1', trial);
  await view.getByRole('button', { name: '全体表示' }).click();
  await shot('06-fit', 'principal-1', trial);
  await view.getByLabel('視点', { exact: true }).selectOption('背面');
  const back = await shot('07-back', 'principal-1', trial);
  expect(back.occluded).toBe('true');
  await expect(pin.locator('em')).toBeVisible();
  await expect(pin.locator('em')).toContainText('裏側');
  const camera = view.locator('.simulation-viewport');
  const pose = await camera.getAttribute('data-view-position');
  const controls = view.getByRole('button', { name: '断面・透過' });
  await controls.click();
  const axis = view.getByLabel('断面軸');
  await axis.selectOption('0');
  await expect(view).toContainText('切断面は未評価');
  await view.getByLabel('断面位置').fill('58');
  const flip = view.getByLabel('反転');
  await flip.check();
  await expect(pin).toBeHidden();
  await view.getByLabel('透過率').fill('35');
  await expect(view).toHaveAttribute('data-opacity', '65');
  await controls.click();
  await page.screenshot({ path: info.outputPath('08-section.png') });
  expect((await visibleModel(page)).count).toBeGreaterThan(1000);
  await controls.click();
  await view.getByLabel('元形状（色分布なし）').check();
  await expect(view.locator('.cae-legend')).toBeHidden();
  await view.getByRole('button', { name: '表示を戻す' }).click();
  await expect(camera).toHaveAttribute('data-view-position', pose!);
  await shot('09-restored', 'principal-1', trial);
  const size = page.viewportSize()!;
  const oldWidth = (await stage.boundingBox())!.width;
  await page.setViewportSize({ width: size.height, height: size.width });
  await expect
    .poll(async () => Math.round((await stage.boundingBox())!.width))
    .not.toBe(Math.round(oldWidth));
  await expect.poll(async () => (await viewportPixels(stage)).fill).toBeGreaterThan(0.6);
  const rotated = await projection(trial, camera);
  await writeFile(info.outputPath('rotated.json'), JSON.stringify(rotated ?? null));
  await page.screenshot({ path: info.outputPath('21-rotated.png') });
  await page.setViewportSize(size);
  await expect
    .poll(async () => Math.round((await stage.boundingBox())!.width))
    .toBe(Math.round(oldWidth));
  await view.getByRole('button', { name: '全体表示' }).focus();
  await page.keyboard.press('Home');
  await shot('10-home', 'principal-1', trial);
  await field.selectOption('deform');
  const slider = view.getByLabel('変形補間率');
  await slider.fill('0');
  const originPixels = await canvas.screenshot();
  await view.getByLabel('再生速度').selectOption('2');
  await view.getByRole('button', { name: '再生', exact: true }).click();
  await expect.poll(async () => Number(await slider.inputValue())).toBeGreaterThan(0);
  await view.getByRole('button', { name: '停止', exact: true }).click();
  await expect(slider).toHaveValue('0');
  await view.getByRole('button', { name: '次のコマ' }).click();
  await expect(slider).toHaveValue('1');
  await slider.fill('10');
  await expect(view).toContainText('表示用補間 50%');
  await page.screenshot({ path: info.outputPath('11-half.png') });
  const download = page.waitForEvent('download');
  await view.getByText('表示フレームJSON').click();
  const saved = JSON.parse(await readFile(await (await download).path(), 'utf8'));
  expect(saved.index).toBe(10);
  expect(saved.frame.fraction).toBe(0.5);
  expect(saved.frame.mesh).toBe(trial.boundaryAudit.referenceHash);
  expect(Math.max(...saved.frame.finalMagnitude)).toBeCloseTo(
    trial.metrics['max-displacement'],
    10,
  );
  if (process.env.CAD_CAPTURE_STEP) {
    const response = JSON.parse(await readFile(info.outputPath('step2.json'), 'utf8'));
    const raw = response.trials[1].surface;
    expect(saved.frame.original).toEqual(raw.nodes);
    expect(saved.frame.finalDisplacement).toEqual(raw.displacement);
  }
  await slider.press('End');
  await expect(view).toContainText('表示用補間 100%');
  expect((await viewportPixels(canvas)).edge).toBeGreaterThan(2);
  expect((await stage.boundingBox())!.height).toBeGreaterThan(0.6 * size.height);
  expect((await canvas.screenshot()).equals(originPixels)).toBe(false);
  await page.screenshot({ path: info.outputPath('12-deform.png') });
  await view.getByRole('button', { name: '実寸', exact: true }).click();
  await expect(view).toContainText('倍率 ×1 ·');
  await field.selectOption('von-mises');
  await field.selectOption('split');
  const pair = view.locator('.simulation-viewport');
  await expect(pair).toHaveCount(2);
  await checkDelta(false);
  await expect(view).toContainText(
    (trial.metrics['max-von-mises'] - base.metrics['max-von-mises']).toPrecision(4),
  );
  for (const key of ['data-view-position', 'data-view-target', 'data-px-per-mm']) {
    await expect
      .poll(
        async () => (await pair.nth(0).getAttribute(key)) === (await pair.nth(1).getAttribute(key)),
      )
      .toBe(true);
  }
  for (const pane of await pair.all())
    expect((await viewportPixels(pane)).count).toBeGreaterThan(1200);
  const bounds = await Promise.all([projection(base, pair.nth(0)), projection(trial, pair.nth(1))]);
  await writeFile(info.outputPath('panes.json'), JSON.stringify(bounds));
  await page.screenshot({ path: info.outputPath('13-split.png') });
  await field.selectOption('overlay');
  await expect(pair).toHaveCount(1);
  await page.screenshot({ path: info.outputPath('14-overlay.png') });
  async function checkDelta(balanced: boolean) {
    const label = view.locator('[data-delta]');
    await expect(label).toBeVisible();
    if (!process.env.CAD_CAPTURE_STEP) return;
    const { readFile } = await import('node:fs/promises');
    const raw = JSON.parse(await readFile(info.outputPath('step2.json'), 'utf8'));
    const trial = balanced ? raw.balancedTrial : raw.trials[1];
    await expect(view).toHaveAttribute('data-mesh', trial.mesh);
    expect(trial.original).toBe(raw.mesh);
    expect(trial.surface.sampleMap).toBe(raw.surface.sampleMap);
    const a: number[] = raw.surface.mises;
    const delta = a
      .map((n, i) => trial.surface.mises[i] - n)
      .reduce((x, y) => (Math.abs(x) >= Math.abs(y) ? x : y));
    expect(Number(await label.getAttribute('data-delta'))).toBeCloseTo(delta, 10);
  }
  await field.selectOption('difference');
  await expect(view.locator('.cae-legend')).toContainText('B−A');
  await checkDelta(false);
  await page.screenshot({ path: info.outputPath('17-delta.png') });
  await view.getByLabel('比較先 B').selectOption('1');
  await expect(view.locator('.cae-deltas')).toContainText('体積補償');
  await checkDelta(true);
  await page.screenshot({ path: info.outputPath('18-balanced.png') });
  await field.selectOption('split');
  await expect(pair).toHaveCount(2);
  await page.screenshot({ path: info.outputPath('19-balanced-pair.png') });
  await view.getByLabel('比較先 B').selectOption('2');
  await field.selectOption('safety');
  await expect(view.locator('.cae-legend')).toContainText('判定保留');
  await expect(pin).toBeHidden();
  await page.screenshot({ path: info.outputPath('20-safety.png') });
  const position = await camera.getAttribute('data-view-position');
  await field.selectOption('wall');
  await expect(view.locator('.cae-legend')).toContainText('肉厚場なし');
  await expect(camera).toHaveAttribute('data-view-position', position!);
  await field.selectOption('principal-1');
  await view.locator('summary').filter({ hasText: '最大位置' }).click();
  await view.getByRole('button', { name: /表面最小/ }).click();
  await expect(pin).toContainText('表面最小');
  await view.getByRole('button', { name: /荷重面/ }).click();
  await expect(pin).toContainText('620, 0, 0 N');
  await expect(view).toContainText('XYZ (60.000, 10.000, 10.000) mm');
  await page.screenshot({ path: info.outputPath('15-force.png') });
  await view.getByRole('button', { name: /固定面/ }).click();
  await expect(view).toContainText('XYZ (0.000, 10.000, 10.000) mm');
  await page.screenshot({ path: info.outputPath('16-fixed.png') });
  await page.keyboard.press('Escape');
  await expect(view).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await trigger.click();
  await expect(view.locator('canvas')).toHaveCount(1);
  await expect.poll(async () => (await visibleModel(page)).valid).toBe(true);
  await shot('22-reopened', 'displacement', trial);
  if (
    info.project.use.hasTouch &&
    info.project.use.browserName !== 'firefox' &&
    info.project.use.browserName !== 'webkit'
  ) {
    const touch = await page.context().newCDPSession(page);
    const b = (await canvas.boundingBox())!;
    const scroll = await page.evaluate(() => window.scrollY);
    const before = await camera.getAttribute('data-view-position');
    // The central maximum label is a separate interactive control.
    const x = b.x + b.width * 0.28,
      y = b.y + b.height * 0.56;
    expect(
      await canvas.evaluate((el, p) => document.elementFromPoint(p.x, p.y) === el, { x, y }),
    ).toBe(true);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let k = 1; k <= 6; k++)
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: x + 10 * k, y: y + 3 * k }],
      });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await touch.detach();
    await expect(camera).not.toHaveAttribute('data-view-position', before!);
    expect(await page.evaluate(() => window.scrollY)).toBe(scroll);
  }
  await page.keyboard.press('Escape');
  await expect(view).toHaveCount(0);
  expect(solves).toBe(0);
}

/** Check the composited stage. Ignore annotations and UI, including the colour bar. */
async function visibleModel(page: Page) {
  const stage = page.locator('.cae-stage');
  const size = page.viewportSize()!;
  const pixels = await viewportPixels(stage);
  const area = pixels.available / (size.width * size.height);
  const valid =
    area >= 0.6 &&
    pixels.edge >= 2 &&
    pixels.fill >= 0.6 &&
    pixels.fill <= 0.95 &&
    pixels.count >= (size.width < 760 ? 16000 : 90000);
  return { ...pixels, area, valid };
}
