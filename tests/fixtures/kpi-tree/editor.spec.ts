import { expect, test } from '@playwright/test';

test('trial changes only the forecast and can be inspected, undone and saved', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1260, height: 900 });
  await page.goto('/');
  const goal = page.getByRole('region', { name: '営業利益率', exact: true });
  const inspector = page.getByRole('complementary', { name: '選択した指標' });
  await expect(goal.locator('[data-series="実績"]')).toContainText('5%');
  await expect(goal.locator('[data-series="基準予測"]')).toContainText('5%');
  await expect(goal.locator('[data-series="目標"]')).toContainText('10%');
  await expect(goal.locator('[data-series="試算"]')).toContainText('4%');
  await expect(goal.getByText('目標未達')).toBeVisible();
  await page.getByRole('button', { name: 'Select node 売上', exact: true }).click();
  await expect(inspector.getByRole('heading', { name: '売上', exact: true })).toBeVisible();
  await expect(page.locator('.ep-graph-route-missing')).toHaveCount(0);
  await page.getByRole('button', { name: '指標一覧', exact: true }).click();
  await expect(
    page.getByRole('row').filter({ hasText: '売上' }).getByRole('button'),
  ).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: '試算を編集', exact: true }).click();
  const minutes = inspector.getByRole('textbox', { name: '試算値（分）' });
  await expect(minutes).toBeFocused();
  await expect(minutes).toHaveValue('12');
  await minutes.fill('7');
  await page.getByRole('button', { name: '試算を反映' }).click();
  await expect(goal.locator('[data-series="試算"]')).toContainText('9%');
  await expect(goal.locator('[data-series="基準予測"]')).toContainText('5%');
  await expect(goal.locator('[data-series="実績"]')).toContainText('5%');

  await goal.getByRole('button', { name: '営業利益率' }).click();
  await inspector.getByText('計算式と根拠', { exact: true }).click();
  await expect(inspector.getByText('営業利益 ÷ 売上', { exact: true })).toBeVisible();
  await expect(inspector.getByText(/追加運用12,000円/)).toBeVisible();
  await expect(inspector.getByText(/処理時間を試算の推定値/)).toBeVisible();
  await page.getByRole('button', { name: '時系列', exact: true }).click();
  await expect(page.getByRole('img', { name: '選択中の指標の月次推移' })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: '2026-07' })).toContainText('8%');

  await page.getByRole('button', { name: '元に戻す' }).click();
  await expect(goal.locator('[data-series="試算"]')).toContainText('4%');
  await page.getByRole('button', { name: 'やり直す' }).click();
  await expect(goal.locator('[data-series="試算"]')).toContainText('9%');
  await page.getByRole('button', { name: '版を保存' }).click();
  await expect(
    page.getByRole('status').filter({ hasText: '第1版をこのブラウザに保存' }),
  ).toBeVisible();
  await page.reload();
  await expect(goal.locator('[data-series="試算"]')).toContainText('9%');
  await expect(goal.locator('[data-series="実績"]')).toContainText('5%');
  await inspector.getByRole('button', { name: '目標を編集' }).click();
  await inspector.getByRole('textbox', { name: '目標値', exact: false }).fill('0.12');
  await inspector.getByRole('button', { name: '変更を反映' }).click();
  await expect(goal.locator('[data-series="目標"]')).toContainText('12%');
  await expect(goal.locator('[data-series="試算"]')).toContainText('9%');
  expect(errors).toEqual([]);
});

test('tab, folding, keyboard, IME and guarded input work at mobile width', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const outline = page.getByRole('list', { name: 'ツリーに表示する指標' });
  const inspector = page.getByRole('complementary', { name: '選択した指標' });
  await outline.getByRole('button', { name: '営業利益率を折りたたむ' }).click();
  await expect(
    outline.getByRole('button', { name: '1件あたりの処理時間', exact: true }),
  ).toHaveCount(0);
  await outline.getByRole('button', { name: '営業利益率を展開' }).click();
  const processing = outline.getByRole('button', { name: '1件あたりの処理時間', exact: true });
  await processing.focus();
  await page.keyboard.press('Enter');
  await expect(inspector.getByRole('heading', { name: '1件あたりの処理時間' })).toBeVisible();
  await page.getByRole('button', { name: '指標一覧', exact: true }).click();
  await expect(
    page.getByRole('row').filter({ hasText: '1件あたりの処理時間' }).getByRole('button'),
  ).toHaveAttribute('aria-pressed', 'true');

  await inspector.getByRole('button', { name: '試算値を変更' }).click();
  const field = inspector.getByRole('textbox', { name: '試算値（分）' });
  await field.fill('-');
  await page.getByLabel('対象月').selectOption('2026-07');
  await expect(page.getByLabel('対象月')).toHaveValue('2026-06');
  await expect(field).toHaveValue('-');
  await expect(page.getByRole('alert')).toContainText('十進表記');
  await field.press('Escape');
  await expect(field).toHaveCount(0);

  await inspector.getByRole('button', { name: '下位に活動指標を追加' }).click();
  const name = inspector.getByRole('textbox', { name: '追加する活動指標の名前' });
  await name.dispatchEvent('compositionstart');
  await name.fill('領収書の確認数');
  await name.press('Enter');
  await expect(page.getByRole('row').filter({ hasText: '領収書の確認数' })).toHaveCount(0);
  await name.dispatchEvent('compositionend', { data: '領収書の確認数' });
  await name.press('Enter');
  const added = page.getByRole('row').filter({ hasText: '領収書の確認数' });
  await expect(added).toBeVisible();
  await added.getByRole('button').click();
  await inspector.getByRole('button', { name: '指標を削除' }).click();
  await expect(added).toHaveCount(0);
  await page.getByRole('button', { name: '閲覧専用' }).click();
  await expect(inspector.getByRole('button', { name: '目標を編集' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '版を保存' })).toBeDisabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(errors).toEqual([]);
});
