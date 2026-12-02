import { create, expect, nativeArtifact, save, test } from './fixtures';

test('compares As-Is and To-Be, edits a shared workload and saves a fixed version', async ({
  page,
}, info) => {
  await page.goto('/');
  await create(page, 'business-process');
  const hours = page.getByTestId('process-saved-hours');
  const cases = page.getByRole('textbox', { name: '両案の対象件数' });
  await expect(hours).toHaveText('50 人時');
  await page.getByRole('combobox', { name: '表示する案', exact: true }).selectOption('to-be');
  await expect(
    page.getByRole('button', { name: 'Select node Check receipts', exact: true }),
  ).toBeVisible();
  const task = page.getByRole('combobox', { name: '作業を選択', exact: true });
  await task.selectOption('to-be-check');
  const elapsed = page.getByRole('textbox', { name: '作業の経過分' });
  await elapsed.fill('8');
  await elapsed.press('Enter');
  await page.getByText('計算の根拠', { exact: true }).click();
  await expect(page.getByText('ケース経過時間の合計', { exact: false })).toContainText(
    '4800 分（推定）',
  );
  await expect(hours).toHaveText('50 人時');
  await task.selectOption('');

  await cases.fill('-1');
  await cases.press('Enter');
  await expect(page.getByRole('alert')).toContainText('件数を整数で入力してください');
  await expect(hours).toHaveText('50 人時');
  await cases.press('Escape');

  await cases.fill('480');
  await page.getByRole('button', { name: '反映', exact: true }).click();
  await expect(hours).toHaveText('40 人時');
  await expect(page.getByTestId('process-avoidable-cost')).toHaveText('120000 JPY（推定）');
  await page.getByRole('button', { name: 'Undo', exact: true }).first().click();
  await expect(hours).toHaveText('50 人時');
  await page.getByRole('button', { name: 'Redo', exact: true }).first().click();
  await expect(hours).toHaveText('40 人時');
  await save(page, 1);
  await page.reload();
  await expect(hours).toHaveText('40 人時');
  const record = await nativeArtifact(page);
  expect(record.versions).toHaveLength(1);
  expect(record.versions[0].content).toEqual(record.draft.content);
  await page.screenshot({ path: info.outputPath('process.png') });
});

test('edits scenario assumptions independently and preserves the saved finance model', async ({
  page,
}, info) => {
  await page.goto('/');
  await create(page, 'business-finance');
  const profit = page.getByTestId('finance-profit');
  const scenario = page.getByRole('combobox', { name: 'シナリオ', exact: true });
  const contracts = page.getByRole('textbox', { name: '契約数' });
  await expect(profit).toHaveText('100000 JPY');
  await scenario.selectOption('optimistic');
  await expect(profit).toHaveText('180000 JPY');
  await contracts.fill('80');
  await contracts.press('Enter');
  await expect(profit).toHaveText('20000 JPY');
  await scenario.selectOption('');
  await expect(profit).toHaveText('100000 JPY');
  await save(page, 1);
  await page.reload();
  await scenario.selectOption('optimistic');
  await expect(profit).toHaveText('20000 JPY');
  await page.getByRole('button', { name: 'More artifact actions', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Open collaboratively', exact: true })).toHaveCount(
    0,
  );
  await page.getByRole('checkbox', { name: 'Read only', exact: true }).check();
  await page.keyboard.press('Escape');
  await expect(contracts).toBeDisabled();
  await page.screenshot({ path: info.outputPath('finance.png') });
});
