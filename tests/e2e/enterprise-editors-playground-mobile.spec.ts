import { create, expect, test } from './fixtures';

test('edits the sample models in the narrow Playground', async ({ page }, info) => {
  await page.goto('/');
  await create(page, 'business-process');
  const cases = page.getByRole('textbox', { name: '両案の対象件数' });
  const graph = await page.getByLabel('Structured Graph Editor').boundingBox();
  const field = await cases.boundingBox();
  expect(field!.y).toBeGreaterThanOrEqual(graph!.y + graph!.height);
  await cases.fill('480');
  await page.getByRole('button', { name: '反映', exact: true }).click();
  await expect(page.getByTestId('process-saved-hours')).toHaveText('40 人時');
  await page.screenshot({ path: info.outputPath('process-mobile.png') });

  await create(page, 'business-finance');
  await page.getByRole('textbox', { name: '契約数' }).fill('110');
  await page.getByRole('button', { name: '反映', exact: true }).click();
  await expect(page.getByTestId('finance-profit')).toHaveText('140,000（推定） JPY');
  const table = page.getByLabel('月次収支の表');
  await expect(table.getByRole('row')).toHaveCount(4);
  expect(await table.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  await page.getByText('シナリオを比較', { exact: true }).click();
  const comparison = page.getByRole('table', { name: '2026-06 のシナリオ比較（JPY）' });
  await expect(comparison.getByRole('rowheader')).toHaveText(['基準', '楽観', '悲観']);
  // The monthly chart is always shown; its labels keep the calculated digits, grouped.
  await expect(page.getByRole('figure', { name: '月次推移（JPY）' })).toContainText('140,000');
  await page.getByText('感度分析', { exact: true }).click();
  await page.getByRole('button', { name: '5通りを試算' }).click();
  await expect(page.getByRole('slider', { name: '試算値を選択' })).toHaveAttribute(
    'aria-valuetext',
    '110 件',
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('finance-mobile.png') });
});
