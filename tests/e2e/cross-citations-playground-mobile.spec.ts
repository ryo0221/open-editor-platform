import type { Page } from '@playwright/test';
import { create, expect, setDocumentText, test } from './fixtures';
import { cite, expectOnlyRefs, savedDataSource } from './cross-citations';

// O2f on a phone: the insert tools fit the narrow screen and the drawn citation is visible.
async function fits(page: Page) {
  const tools = page.getByRole('group', { name: '成果物から引用', exact: true });
  await expect(tools).toBeVisible();
  const box = (await tools.boundingBox())!;
  const width = page.viewportSize()!.width;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

test('Slide cites a saved Data value on a phone', async ({ page }) => {
  await savedDataSource(page, true);
  await create(page, 'slide');
  await fits(page);
  await cite(page, /^セルの値: .*Price/);
  await expect(page.locator('svg text').filter({ hasText: '1234.5', visible: true }).first()).toBeVisible();
  await fits(page);
  await expectOnlyRefs(page, 1);
});

test('Document cites a saved Data value on a phone', async ({ page }) => {
  await savedDataSource(page, true);
  await create(page, 'document');
  await setDocumentText(page, 'p', 'Price: ');
  await fits(page);
  await cite(page, /^セルの値: .*Price/);
  const value = page.locator('.ProseMirror .ep-cited-value');
  await expect(value).toHaveAttribute('data-status', 'ready');
  await expect(value).toContainText('1234.5');
  await expect(value).toBeVisible();
  await fits(page);
  await expectOnlyRefs(page, 1);
});
