import { create, editorToolbarAction, expect, test } from './fixtures';

test('selects and edits a KPI without overflowing the narrow Playground', async ({
  page,
}, info) => {
  await page.goto('/');
  await create(page, 'kpi-tree');
  await page.getByRole('button', { name: '指標一覧', exact: true }).click();
  const inspector = page.getByRole('complementary', { name: '選択した指標' });
  await inspector.getByRole('button', { name: '目標を編集' }).click();
  await inspector.getByRole('textbox', { name: '目標値', exact: false }).fill('0.12');
  await inspector.getByRole('button', { name: '変更を反映' }).click();
  await expect(
    page.getByRole('region', { name: '営業利益率', exact: true }).locator('[data-series="目標"]'),
  ).toContainText('12%');
  await editorToolbarAction(page, 'Save version');
  await page
    .getByRole('dialog', { name: 'Save immutable version' })
    .getByRole('button', { name: 'この版を保存' })
    .click();
  await inspector.getByText('固定結果', { exact: true }).click();
  await inspector.getByLabel('固定する系列').selectOption('target');
  await inspector.getByRole('button', { name: 'Dataに出版' }).click();
  await expect(inspector.getByText('0.12 dimensionless', { exact: true })).toBeVisible();
  const basis = inspector.getByText('計算根拠', { exact: true }).locator('..').locator('code');
  await basis.scrollIntoViewIfNeeded();
  expect(
    await basis.evaluate((code) => {
      const container = code.closest('dd')!;
      return container.scrollWidth <= container.clientWidth;
    }),
  ).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: info.outputPath('kpi-playground-mobile.png'), fullPage: true });
});
