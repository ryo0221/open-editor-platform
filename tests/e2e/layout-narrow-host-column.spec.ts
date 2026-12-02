import type { Page } from '@playwright/test';
import { test, expect, create } from './fixtures';

// PaoBub #875: a Host can give EditorLayout a narrow column inside a wide window (a side
// navigation on a 1024 px tablet). The layout then works as a drawer (ep-narrow), but the
// opening panel state followed the window width only, so both panels opened over the canvas
// with the "Close panels" backdrop. The layout now opens closed when its own width is narrow,
// unless the user saved a panel choice or the Host passed one.
const COLUMN = 760;

async function narrowColumn(page: Page) {
  // Stand-in for a Host that places the layout in a narrow column.
  await page.addInitScript((width) => {
    addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style');
      style.textContent = `.ep-layout { max-width: ${width}px; }`;
      document.head.append(style);
    });
  }, COLUMN);
}

async function forgetPanels(page: Page) {
  await page.evaluate(() => {
    for (const key of Object.keys(localStorage))
      if (key.startsWith('ep-view:')) localStorage.removeItem(key);
  });
}

for (const kind of ['whiteboard', 'design'] as const)
  test(`PaoBub #875 ${kind} in a ${COLUMN} px column of a 1280 px window opens with the panels closed and no backdrop`, async ({
    page,
  }, info) => {
    await narrowColumn(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    await forgetPanels(page);
    await create(page, kind);
    const layout = page.locator('.ep-layout').first();
    await expect(layout).toHaveClass(/ep-narrow/);
    expect(await layout.evaluate((e) => e.getBoundingClientRect().width)).toBeLessThanOrEqual(
      COLUMN,
    );
    await expect(page.locator('.ep-drawer-backdrop')).toHaveCount(0);
    await expect(layout.locator('.ep-panel.ep-left')).toBeHidden();
    await expect(layout.locator('.ep-panel.ep-right')).toBeHidden();
    await page.screenshot({ path: info.outputPath(`${kind}-column.png`) });

    // The toolbar still opens a panel as a drawer, and the backdrop closes it again.
    await layout
      .locator('.ep-toolbar')
      .getByRole('button', { name: /^Toggle / })
      .last()
      .click();
    await expect(layout.locator('.ep-panel.ep-right')).toBeVisible();
    await page.locator('.ep-drawer-backdrop').click();
    await expect(layout.locator('.ep-panel.ep-right')).toBeHidden();
  });

test('PaoBub #875 a wide layout keeps opening with its panels docked', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto('/');
  await forgetPanels(page);
  await create(page, 'whiteboard');
  const layout = page.locator('.ep-layout').first();
  await expect(layout).not.toHaveClass(/ep-narrow/);
  await expect(layout.locator('.ep-panel.ep-right')).toBeVisible();
  await expect(page.locator('.ep-drawer-backdrop')).toBeHidden();
});
