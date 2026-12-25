import { expect, type Page, type Locator, type TestInfo } from '@playwright/test';
import { writeFile } from 'node:fs/promises';

// Exercise the same controls a user operates. No test hooks in the renderer.
export async function verifyHistoryCamera(page: Page, dialog: Locator, info: TestInfo) {
  const scene = dialog.locator('.simulation-viewport');
  const read = () =>
    scene.evaluate((el) => {
      const { viewTarget, viewPosition, viewUp, pxPerMm } = (el as HTMLElement).dataset;
      return { viewTarget, viewPosition, viewUp, scale: Number(pxPerMm) };
    });
  const start = await read(),
    size = page.viewportSize()!,
    b = (await scene.boundingBox())!;
  const x = b.x + b.width / 2,
    y = b.y + b.height / 2;
  const drag = async (button: 'left' | 'right') => {
    await page.mouse.move(x, y);
    await page.mouse.down({ button });
    await page.mouse.move(x + 38, y + 18, { steps: 6 });
    await page.mouse.up({ button });
  };
  await drag('left');
  await expect.poll(async () => (await read()).viewPosition).not.toBe(start.viewPosition);
  await drag('right');
  await expect.poll(async () => (await read()).viewTarget).not.toBe(start.viewTarget);
  await page.mouse.wheel(0, -160);
  await expect.poll(async () => (await read()).scale).not.toBeCloseTo(start.scale, 3);
  await page.waitForTimeout(300);
  const manual = await read();
  const check = async () => {
    const v = await read();
    expect(v.viewTarget).toBe(manual.viewTarget);
    expect(v.viewPosition).toBe(manual.viewPosition);
    expect(v.viewUp).toBe(manual.viewUp);
    return v;
  };
  await dialog.getByLabel('履歴の増分').fill('2');
  await expect(dialog).toHaveAttribute('data-step', '2');
  const moved = await check();
  await page.setViewportSize({ width: size.height, height: size.width });
  await expect.poll(async () => (await scene.boundingBox())!.width).not.toBe(b.width);
  await expect.poll(async () => (await read()).scale).not.toBeCloseTo(manual.scale, 3);
  const rotated = await check();
  await page.screenshot({ path: info.outputPath('rotated-contact.png') });
  await page.setViewportSize(size);
  await expect.poll(async () => (await read()).scale).toBeCloseTo(manual.scale, 3);
  const back = await check();
  await writeFile(
    info.outputPath('history-camera.json'),
    JSON.stringify({ start, manual, moved, rotated, back }),
  );
  await dialog.getByRole('button', { name: '全体表示' }).click();
  await dialog.getByRole('button', { name: '末尾' }).click();
}

// The renderer is Three.js/WebGL2. Count real buffer lifetimes without retaining GL handles.
export async function observePlayback(page: Page, scope = '.cae-history') {
  return page.evaluateHandle((selector) => {
    const proto = WebGL2RenderingContext.prototype;
    const create = proto.createBuffer,
      remove = proto.deleteBuffer;
    const tracked = new WeakSet<WebGLBuffer>();
    let made = 0,
      deleted = 0,
      peak = 0;
    proto.createBuffer = function () {
      const buffer = create.call(this);
      if (buffer && this.canvas instanceof HTMLCanvasElement && this.canvas.closest(selector)) {
        tracked.add(buffer);
        made++;
        peak = Math.max(peak, made - deleted);
      }
      return buffer;
    };
    proto.deleteBuffer = function (b) {
      if (b && tracked.delete(b)) deleted++;
      return remove.call(this, b);
    };
    const canvases: WeakRef<HTMLCanvasElement>[] = [];
    return {
      watch() {
        const c = document.querySelector<HTMLCanvasElement>(selector + ' canvas');
        if (c) canvases.push(new WeakRef(c));
      },
      counts() {
        return {
          made,
          deleted,
          peak,
          live: made - deleted,
          canvases: canvases.filter((ref) => ref.deref()).length,
        };
      },
      restore() {
        proto.createBuffer = create;
        proto.deleteBuffer = remove;
      },
    };
  }, scope);
}

export async function soakHistory(
  page: Page,
  dialog: Locator,
  open: Locator,
  info: TestInfo,
  observer: Awaited<ReturnType<typeof observePlayback>>,
) {
  const cdp = await page.context().newCDPSession(page);
  const measure = async () => {
    await cdp.send('HeapProfiler.collectGarbage');
    return {
      ...(await observer.evaluate((o) => o.counts())),
      ...(await cdp.send('Runtime.getHeapUsage')),
      ...(await cdp.send('Memory.getDOMCounters')),
    };
  };
  const samples = [];
  const calls: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' || r.url().includes('.wasm')) calls.push(new URL(r.url()).pathname);
  });
  try {
    await observer.evaluate((o) => o.watch());
    await dialog.getByLabel('再生速度').selectOption('4');
    const start = Date.now();
    let cycles = 0;
    do {
      await dialog.getByRole('button', { name: '再生', exact: true }).click();
      await expect(dialog.locator('.result-transport')).toHaveAttribute('data-playing', 'true');
      await expect(dialog.locator('.result-transport')).toHaveAttribute('data-playing', 'false', {
        timeout: 30000,
      });
      await expect(dialog).toHaveAttribute('data-step', '5');
      cycles++;
      if (cycles === 1 || cycles % 10 === 0) samples.push({ cycles, ...(await measure()) });
    } while (Date.now() - start < 120000 || cycles < 20);
    const elapsedMs = Date.now() - start;
    for (let i = 0; i < 4; i++) {
      await dialog.getByRole('button', { name: '再生', exact: true }).click();
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      if (i < 3) {
        await open.click();
        await expect(dialog.locator('canvas')).toBeVisible();
        await observer.evaluate((o) => o.watch());
      }
    }
    await page.waitForTimeout(600);
    // WebGL finalizers and observer delivery can take more than one GC turn.
    let end = await measure();
    for (let i = 0; i < 5 && end.canvases; i++) {
      await page.waitForTimeout(300);
      end = await measure();
    }
    await writeFile(
      info.outputPath('resource-check.json'),
      JSON.stringify({ cycles, elapsedMs, samples, end, calls }, null, 2),
    );
    expect(calls).toEqual([]);
    expect(end.made).toBeGreaterThan(0);
    expect(end.live).toBe(0);
    expect(end.canvases).toBe(0);
    expect(Math.max(...samples.map((s) => s.live))).toBeLessThanOrEqual(samples[0].live);
  } finally {
    await observer.evaluate((o) => o.restore());
    await observer.dispose();
    await cdp.detach();
  }
}
