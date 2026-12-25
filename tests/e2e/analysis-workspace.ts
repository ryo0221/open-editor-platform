import { expect, type Page, type TestInfo } from '@playwright/test';

export async function inspectWorkspace(
  page: Page,
  info: TestInfo,
  expected: { mesh: string; error: number; max: number },
) {
  await page.getByRole('button', { name: '解析結果を3Dで確認' }).click();
  const view = page.getByRole('dialog', { name: '解析結果の3D表示' });
  await expect(view).toBeVisible();
  await expect(view).toHaveAttribute('data-mesh', expected.mesh);
  await expect(view).toContainText((100 * expected.error).toFixed(3) + '%');
  await expect(view).toContainText('判定保留');
  await expect(view.locator('.cae-peak')).toContainText(expected.max.toPrecision(4));
  const canvas = view.locator('canvas').first();
  await expect(canvas).toBeVisible();
  async function shot(name: string) {
    await page.evaluate(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
    );
    await page.screenshot({ path: info.outputPath(name + '.png') });
  }
  await shot('01-result');
  const visible = await visibleModel(page);
  const stats = { ...visible, sourceBytes: Number(await view.getAttribute('data-source-bytes')) };
  await (
    await import('node:fs/promises')
  ).writeFile(info.outputPath('visibility.json'), JSON.stringify(stats));
  expect(visible.valid, JSON.stringify(stats)).toBe(true);
  for (const transform of ['scale(0)', 'scale(0.1)', 'translateX(85%)']) {
    await canvas.evaluate((el, value) => (el.style.transform = value), transform);
    expect((await visibleModel(page)).valid).toBe(false);
  }
  await canvas.evaluate((el) => el.style.removeProperty('transform'));
  await view.getByLabel('表示する物理量').selectOption('von-mises');
  await shot('02-stress');
  await view.getByRole('button', { name: '基準', exact: true }).click();
  await shot('03-base');
  await view.getByRole('button', { name: /横収縮/ }).click();
  await view.getByLabel('視点', { exact: true }).selectOption('正面');
  await shot('04-front');
  await view.getByLabel('表示する物理量').selectOption('principal-1');
  await shot('05-principal');
  await view.getByRole('button', { name: '全体表示' }).click();
  await shot('06-fit');
  await page.keyboard.press('Escape');
  await expect(view).toHaveCount(0);
}

/** Check the composited stage. Ignore annotations and UI, including the colour bar. */
async function visibleModel(page: Page) {
  const stage = page.locator('.cae-stage');
  const box = (await stage.boundingBox())!;
  const size = page.viewportSize()!;
  const png = await page.screenshot({ clip: box, scale: 'css' });
  const pixels = await stage.evaluate(async (el, data) => {
    const image = await createImageBitmap(
      new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: 'image/png' }),
    );
    const { width: w, height: h } = image;
    const ctx = new OffscreenCanvas(w, h).getContext('2d')!;
    ctx.drawImage(image, 0, 0);
    image.close();
    const screen = el.getBoundingClientRect();
    const rgba = ctx.getImageData(0, 0, w, h).data;
    const blocked = new Uint8Array(w * h);
    for (const label of el.querySelectorAll('.cae-legend,.cae-peak,.cae-peak span,.cae-note')) {
      const r = label.getBoundingClientRect();
      const x0 = Math.max(0, Math.floor(r.left - screen.left) - 6),
        x1 = Math.min(w, Math.ceil(r.right - screen.left) + 6);
      if (x0 >= x1) continue;
      for (
        let y = Math.max(0, Math.floor(r.top - screen.top) - 6);
        y < Math.min(h, Math.ceil(r.bottom - screen.top) + 6);
        y++
      )
        blocked.fill(1, y * w + x0, y * w + x1);
    }
    let left = w,
      right = -1,
      top = h,
      bottom = -1,
      count = 0,
      available = 0;
    function coloured(i: number) {
      const [r, g, b] = [rgba[4 * i], rgba[4 * i + 1], rgba[4 * i + 2]];
      return Math.max(r, g, b) - Math.min(r, g, b) >= 48;
    }
    for (let i = 0; i < w * h; i++) {
      if (blocked[i]) continue;
      available++;
      // Ignore the thin coloured viewport axes.
      if (
        !coloured(i) ||
        !coloured(i - w) ||
        !coloured(i + w) ||
        !coloured(i - 1) ||
        !coloured(i + 1)
      )
        continue;
      count++;
      const x = i % w,
        y = Math.floor(i / w);
      left = Math.min(x, left);
      right = Math.max(x, right);
      top = Math.min(y, top);
      bottom = Math.max(y, bottom);
    }
    return {
      count,
      available,
      w,
      h,
      edge: Math.min(left, top, w - 1 - right, h - 1 - bottom),
      fill: Math.max((right - left + 1) / w, (bottom - top + 1) / h),
    };
  }, png.toString('base64'));
  const area = pixels.available / (size.width * size.height);
  const valid =
    area >= 0.6 &&
    pixels.edge >= 2 &&
    pixels.fill >= 0.6 &&
    pixels.fill <= 0.95 &&
    pixels.count >= (size.width < 760 ? 16000 : 90000);
  return { ...pixels, area, valid };
}
