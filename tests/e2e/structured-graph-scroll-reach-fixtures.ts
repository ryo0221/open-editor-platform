import { expect, type Page } from '@playwright/test';

// #111: after zooming in, native scrolling must reach every edge of the drawing. These helpers
// measure what is actually drawn (nodes, Section frames, connection lines and their labels),
// not only scroll values.

export const graphCanvas = (page: Page) =>
  page.getByRole('group', { name: 'Graph canvas', exact: true });

export const graphZoom = async (page: Page) =>
  Number((await page.getByLabel('Graph zoom', { exact: true }).textContent())!.replace('%', ''));

/** ctrl + wheel at a point in the canvas (canvas pixels from its top left, default its centre). */
export async function wheelZoom(page: Page, deltaY: number, at?: { x: number; y: number }) {
  const box = (await graphCanvas(page).boundingBox())!;
  const point = at ?? { x: box.width / 2, y: box.height / 2 };
  await page.mouse.move(box.x + point.x, box.y + point.y);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, deltaY);
  await page.keyboard.up('Control');
}

export async function fitGraph(page: Page) {
  await page.getByRole('button', { name: /^(Fit graph|全体を表示)$/ }).click();
}

export interface GraphReach {
  /** Pixels of the drawing left outside the canvas at each scroll extreme; ≤ 0 means reached. */
  left: number;
  top: number;
  right: number;
  bottom: number;
  scroll: { left: number; top: number; width: number; height: number };
}

/**
 * Scrolls the canvas to each extreme and reports how much of the drawing stays outside the
 * visible area there. The scroll position is restored afterwards.
 */
export async function graphReach(page: Page): Promise<GraphReach> {
  return graphCanvas(page).evaluate((canvas) => {
    const el = canvas as HTMLElement;
    const rect = el.getBoundingClientRect();
    const view = {
      left: rect.left + el.clientLeft,
      top: rect.top + el.clientTop,
      right: rect.left + el.clientLeft + el.clientWidth,
      bottom: rect.top + el.clientTop + el.clientHeight,
    };
    const drawn = () => {
      const boxes = [
        ...el.querySelectorAll(
          '.ep-graph-node, .ep-graph-section, .ep-graph-edge path:not(.ep-graph-edge-hit), .ep-graph-edge-label',
        ),
      ]
        .map((e) => e.getBoundingClientRect())
        .filter((b) => b.width > 0 || b.height > 0);
      return {
        left: Math.min(...boxes.map((b) => b.left)),
        top: Math.min(...boxes.map((b) => b.top)),
        right: Math.max(...boxes.map((b) => b.right)),
        bottom: Math.max(...boxes.map((b) => b.bottom)),
      };
    };
    const saved = { left: el.scrollLeft, top: el.scrollTop };
    el.scrollLeft = 0;
    el.scrollTop = 0;
    const start = drawn();
    el.scrollLeft = el.scrollWidth;
    el.scrollTop = el.scrollHeight;
    const end = drawn();
    el.scrollLeft = saved.left;
    el.scrollTop = saved.top;
    return {
      left: view.left - start.left,
      top: view.top - start.top,
      right: end.right - view.right,
      bottom: end.bottom - view.bottom,
      scroll: { ...saved, width: el.scrollWidth, height: el.scrollHeight },
    };
  });
}

/** Every edge of the drawing can be scrolled into view (1px for subpixel rounding). */
export async function expectReachable(page: Page, when: string) {
  const reach = await graphReach(page);
  expect.soft(reach.left, `${when}: left edge reachable`).toBeLessThanOrEqual(1);
  expect.soft(reach.top, `${when}: top edge reachable`).toBeLessThanOrEqual(1);
  expect.soft(reach.right, `${when}: right edge reachable`).toBeLessThanOrEqual(1);
  expect.soft(reach.bottom, `${when}: bottom edge reachable`).toBeLessThanOrEqual(1);
  return reach;
}

/** The world point drawn at a canvas point (canvas pixels from its top left). */
export async function worldAt(page: Page, at: { x: number; y: number }) {
  return graphCanvas(page).evaluate((canvas, at) => {
    const plane = canvas.querySelector('.ep-graph-plane') as HTMLElement;
    const c = canvas.getBoundingClientRect(),
      p = plane.getBoundingClientRect(),
      scale = p.width / plane.offsetWidth;
    return { x: (c.left + at.x - p.left) / scale, y: (c.top + at.y - p.top) / scale };
  }, at);
}
/** Where a world point is drawn now, in canvas pixels from the canvas's top left. */
export async function screenAt(page: Page, world: { x: number; y: number }) {
  return graphCanvas(page).evaluate((canvas, world) => {
    const plane = canvas.querySelector('.ep-graph-plane') as HTMLElement;
    const c = canvas.getBoundingClientRect(),
      p = plane.getBoundingClientRect(),
      scale = p.width / plane.offsetWidth;
    return { x: p.left + world.x * scale - c.left, y: p.top + world.y * scale - c.top };
  }, world);
}
