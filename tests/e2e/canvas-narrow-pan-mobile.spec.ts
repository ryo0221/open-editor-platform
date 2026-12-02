import type { CDPSession, Locator, Page } from '@playwright/test';
import { test, expect, create, nativeArtifact } from './fixtures';

// #112: narrow EditorLayout status bars must keep canvas controls, so a touch-only
// user can turn on Pan and move the camera of a zoomed Design or Whiteboard.
const canvases = [
  { kind: 'design', label: 'Design canvas' },
  { kind: 'whiteboard', label: 'Whiteboard canvas' },
] as const;
// Slide kept its Pan button before #112; it stays covered so the shared status CSS
// change cannot regress it.
const touchCanvases = [...canvases, { kind: 'slide', label: 'Slide canvas' }] as const;

async function camera(canvas: Locator) {
  const transform = (await canvas.locator(':scope > g').first().getAttribute('transform'))!;
  const [, x, y, zoom] = transform.match(/translate\(([-\d.e]+) ([-\d.e]+)\) scale\(([-\d.e]+)\)/)!;
  return { x: Number(x), y: Number(y), zoom: Number(zoom) };
}

async function center(locator: Locator) {
  const box = (await locator.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function tap(touch: CDPSession, locator: Locator) {
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [await center(locator)],
  });
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

async function swipe(touch: CDPSession, canvas: Locator, dx: number, dy: number) {
  const start = await center(canvas);
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
  for (let step = 1; step <= 4; step++)
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: start.x + (dx * step) / 4, y: start.y + (dy * step) / 4 }],
    });
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

async function controlsFit(page: Page) {
  const status = page.locator('.ep-status');
  const pan = page.getByRole('button', { name: 'Pan canvas', exact: true });
  await expect(pan).toBeVisible();
  // Every canvas control sits inside the viewport width (the bar is not cut off sideways).
  const width = page.viewportSize()!.width;
  for (const control of [
    pan,
    page.getByRole('button', { name: 'Zoom out', exact: true }),
    page.getByLabel('Canvas zoom', { exact: true }),
    page.getByRole('button', { name: 'Zoom in', exact: true }),
    page.getByRole('button', { name: /^Fit (design|board|page)$/ }),
  ]) {
    await expect(control).toBeInViewport();
    const box = (await control.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
  }
  const box = (await pan.boundingBox())!;
  expect(box.width).toBeGreaterThan(0);
  expect(box.height).toBeGreaterThan(0);
  expect(await status.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
}

for (const { kind, label } of touchCanvases)
  test(`#112 narrow ${kind} keeps Pan canvas for touch at 390, 800 and 801 px`, async ({
    page,
  }, info) => {
    await page.goto('/');
    await create(page, kind);
    const layout = page.locator('.ep-layout');
    const canvas = page.getByRole('application', { name: label, exact: true });
    const pan = page.getByRole('button', { name: 'Pan canvas', exact: true });
    await expect(canvas).toBeVisible();

    for (const width of [390, 800, 801]) {
      await page.setViewportSize({ width, height: 844 });
      // The narrow class follows the EditorLayout's own width, not the viewport.
      const layoutWidth = await layout.evaluate((e) => e.getBoundingClientRect().width);
      if (layoutWidth <= 800) await expect(layout).toHaveClass(/ep-narrow/);
      else await expect(layout).not.toHaveClass(/ep-narrow/);
      await controlsFit(page);
      await page.screenshot({ path: info.outputPath(`${kind}-${width}.png`) });
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(layout).toHaveClass(/ep-narrow/);
    const before = await nativeArtifact(page);
    await page.getByLabel('Canvas zoom', { exact: true }).selectOption('2');
    await expect.poll(async () => (await camera(canvas)).zoom).toBe(2);

    const touch = await page.context().newCDPSession(page);
    await tap(touch, pan);
    await expect(pan).toHaveAttribute('aria-pressed', 'true');
    const start = await camera(canvas);
    await swipe(touch, canvas, 60, 70);
    await expect.poll(async () => (await camera(canvas)).x).toBeCloseTo(start.x + 60, 0);
    expect((await camera(canvas)).y).toBeCloseTo(start.y + 70, 0);
    await swipe(touch, canvas, -90, -40);
    await expect.poll(async () => (await camera(canvas)).x).toBeCloseTo(start.x - 30, 0);
    expect((await camera(canvas)).y).toBeCloseTo(start.y + 30, 0);
    expect((await camera(canvas)).zoom).toBe(2);
    await page.screenshot({ path: info.outputPath(`${kind}-panned.png`) });

    // Pan off: a background swipe is a selection gesture again and leaves the camera.
    // Chromium drops a tap that lands right after a touch swipe (fling window); the same
    // happens on the base revision with Slide's Pan, so let the gesture settle first.
    await page.waitForTimeout(800);
    await tap(touch, pan);
    await expect(pan).toHaveAttribute('aria-pressed', 'false');
    const still = await camera(canvas);
    await swipe(touch, canvas, 50, 40);
    expect(await camera(canvas)).toEqual(still);
    await touch.detach();

    if (kind === 'whiteboard') {
      // The Overview route that already worked on narrow boards keeps the zoom.
      await page.getByRole('button', { name: 'Toggle Board navigator', exact: true }).click();
      const overview = page.getByRole('img', { name: 'Board overview', exact: true });
      await expect(overview).toBeVisible();
      const box = (await overview.boundingBox())!;
      await overview.click({ position: { x: 4, y: 4 } });
      await expect.poll(async () => (await camera(canvas)).x).not.toBe(still.x);
      expect((await camera(canvas)).zoom).toBe(2);
      expect(box.width).toBeGreaterThan(0);
      await page.getByRole('button', { name: 'Close Board navigator', exact: true }).click();
    }

    const after = await nativeArtifact(page);
    expect(after.draft.content).toEqual(before.draft.content);
    expect(after.versions).toEqual(before.versions);
  });

test('#112 narrow read-only Whiteboard and Design move the camera without editing', async ({
  page,
}) => {
  await page.goto('/');
  for (const { kind, label } of canvases) {
    await create(page, kind);
    await page.getByRole('button', { name: 'More artifact actions', exact: true }).click();
    await page.getByLabel('Read only', { exact: true }).check();
    await page.keyboard.press('Escape');
    const canvas = page.getByRole('application', { name: label, exact: true });
    const pan = page.getByRole('button', { name: 'Pan canvas', exact: true });
    await expect(page.locator('.ep-layout')).toHaveClass(/ep-narrow/);
    const before = await nativeArtifact(page);
    await page.getByLabel('Canvas zoom', { exact: true }).selectOption('2');
    const touch = await page.context().newCDPSession(page);
    await tap(touch, pan);
    await expect(pan).toHaveAttribute('aria-pressed', 'true');
    const start = await camera(canvas);
    await swipe(touch, canvas, -40, 50);
    await expect.poll(async () => (await camera(canvas)).x).toBeCloseTo(start.x - 40, 0);
    expect((await camera(canvas)).y).toBeCloseTo(start.y + 50, 0);
    await touch.detach();
    const after = await nativeArtifact(page);
    expect(after.draft.content).toEqual(before.draft.content);
    expect(after.versions).toEqual(before.versions);
  }
});
