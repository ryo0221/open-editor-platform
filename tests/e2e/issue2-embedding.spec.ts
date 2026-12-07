import { test, expect } from './fixtures';

test('QA-18 independent Host embeds all public surfaces, controls panels and enforces read-only', async ({
  page,
}, info) => {
  const styles: string[] = [];
  page.on('response', (response) => {
    if (response.url().includes('.css')) styles.push(response.url());
  });
  await page.goto('/embed.html');
  const content = async () => JSON.parse((await page.locator('.embed-content pre').textContent())!);
  const viewport = page.getByTestId('editor-viewport');
  await page.getByRole('button', { name: 'Insert text', exact: true }).click();
  const canvas = page.getByRole('application', { name: 'Slide canvas' });
  await expect(canvas.getByRole('button', { name: 'text object 1', exact: true })).toBeVisible();
  expect((await canvas.boundingBox())!.height).toBeGreaterThan(500);
  await expect(page.getByLabel('Host event')).toContainText('Selection:');
  const before = await content();
  await page.getByLabel('Read only', { exact: true }).check();
  await expect(page.getByRole('button', { name: 'Insert text', exact: true })).toBeDisabled();
  await canvas.focus();
  await page.keyboard.press('Delete');
  expect(await content()).toEqual(before);
  await page.getByLabel('Read only', { exact: true }).uncheck();
  await page.getByRole('button', { name: 'Host Undo', exact: true }).click();
  expect((await content()).slides[0].objects).toHaveLength(0);
  await page.getByRole('button', { name: 'Host Redo', exact: true }).click();
  expect((await content()).slides[0].objects).toHaveLength(1);
  await canvas.focus();
  await page.keyboard.press('Control+c');
  await page.keyboard.press('Control+v');
  expect((await content()).slides[0].objects).toHaveLength(2);
  await page.getByRole('button', { name: 'Host Undo', exact: true }).click();
  expect((await content()).slides[0].objects).toHaveLength(1);
  await page.getByLabel('Narrow container').check();
  await page.getByRole('button', { name: 'Host inspector', exact: true }).click();
  await page.getByRole('button', { name: 'Host inspector', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'Slide inspector', exact: true });
  await expect(panel).toBeVisible();
  expect(await panel.evaluate((el) => getComputedStyle(el).position)).toBe('absolute');
  await page.getByRole('button', { name: 'Close Slide inspector', exact: true }).click();
  expect((await viewport.boundingBox())!.width).toBe(540);
  await page.screenshot({ path: info.outputPath('independent-host-narrow.png') });
  await page.getByLabel('Narrow container').uncheck();

  for (const kind of ['design', 'whiteboard', 'document', 'data', 'review', 'file']) {
    await page.getByRole('combobox', { name: 'Surface', exact: true }).selectOption(kind);
    await expect(viewport).toBeVisible();
    expect((await viewport.boundingBox())!.height).toBeGreaterThan(500);
    if (kind === 'design' || kind === 'whiteboard') {
      await page.getByRole('button', { name: 'Insert text', exact: true }).click();
      const key = kind === 'design' ? 'elements' : 'nodes';
      expect((await content())[key]).toHaveLength(1);
      const svg = page.getByRole('application');
      expect((await svg.boundingBox())!.height).toBeGreaterThan(500);
    }
    if (kind === 'document') {
      await page.locator('.ProseMirror p').first().click();
      await page.keyboard.type('Standalone Host edit. ');
      expect(JSON.stringify(await content())).toContain('Standalone Host edit.');
      await page.getByLabel('Read only', { exact: true }).check();
      await expect(page.locator('.ProseMirror')).toHaveAttribute('contenteditable', 'false');
      await page.getByLabel('Read only', { exact: true }).uncheck();
    }
    if (kind === 'data') await expect(page.getByRole('grid')).toBeVisible();
    if (kind === 'review')
      await expect(page.getByLabel('Search diff', { exact: true })).toBeVisible();
    if (kind === 'file')
      await expect(page.getByLabel('Search file', { exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath(`independent-host-${kind}.png`) });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  }
  expect(styles.some((url) => new URL(url).pathname === '/src/styles.css')).toBe(false);
});

test('independent Host embeds enterprise editors using native commands and read-only controls', async ({
  page,
}, info) => {
  await page.goto('/embed.html');
  const surface = page.getByRole('combobox', { name: 'Surface', exact: true });
  const readonly = page.getByLabel('Read only', { exact: true });
  await surface.selectOption('business-process');
  await page.getByRole('combobox', { name: '表示する案' }).selectOption('to-be');
  await page.getByRole('combobox', { name: '作業を選択' }).selectOption('to-be-check');
  await page.getByText('業務フローの構造を編集', { exact: true }).click();
  await page.locator('summary').getByText('並列作業を追加', { exact: true }).click();
  await page.getByRole('textbox', { name: '並列で行う作業名' }).fill('社内規程を照合');
  await page.getByRole('button', { name: '並列作業を追加' }).click();
  await expect(page.getByRole('button', { name: 'Select node 並列開始' })).toBeVisible();
  await page.getByRole('button', { name: 'Host Undo' }).click();
  await expect(page.getByRole('button', { name: 'Select node 並列開始' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Host Redo' }).click();
  await expect(page.getByRole('button', { name: 'Select node 並列開始' })).toBeVisible();
  await readonly.check();
  await expect(page.getByRole('button', { name: '並列作業を追加' })).toBeDisabled();
  await readonly.uncheck();
  await surface.selectOption('business-finance');
  const quantity = page.getByRole('textbox', { name: '契約数' });
  await expect(quantity).toHaveValue('100');
  await quantity.fill('110');
  await quantity.press('Enter');
  await expect(page.getByTestId('finance-profit')).toHaveText('140,000（推定） JPY');
  await readonly.check();
  await expect(quantity).toBeDisabled();
  await page.getByLabel('Narrow container').check();
  await page.screenshot({ path: info.outputPath('enterprise-embedded-finance.png') });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('independent Host preserves unfinished formulas across its Undo and Redo controls', async ({
  page,
}) => {
  await page.goto('/embed.html');
  await page
    .getByRole('combobox', { name: 'Surface', exact: true })
    .selectOption('business-finance');
  await page.getByText('計算式と参照する前提', { exact: true }).click();
  const input = page.getByRole('textbox', { name: '式の構造（JSON）' });
  const original = await input.inputValue();
  const add = (value: string) =>
    JSON.stringify({
      op: 'add',
      left: JSON.parse(original),
      right: { op: 'literal', type: { kind: 'decimal', unit: 'currency:JPY:0' }, value },
    });
  const profit = page.getByTestId('finance-profit');
  const undo = page.getByRole('button', { name: 'Host Undo', exact: true });
  const redo = page.getByRole('button', { name: 'Host Redo', exact: true });
  const status = page.getByLabel('Host event');
  await input.fill(add('1000'));
  await page.getByRole('button', { name: '計算式を確定', exact: true }).click();
  await expect(profit).toHaveText('101,000 JPY');
  await input.fill(add('2000'));
  await undo.click();
  await expect(status).toContainText('編集中の入力を反映するか');
  await expect(input).toHaveValue(add('2000'));
  await expect(input).toBeFocused();
  await expect(profit).toHaveText('101,000 JPY');
  await input.press('Escape');
  await undo.click();
  await expect(input).toHaveValue(original);
  await expect(profit).toHaveText('100,000 JPY');
  await input.dispatchEvent('compositionstart');
  await redo.click();
  await expect(status).toContainText('入力変換を確定');
  await expect(profit).toHaveText('100,000 JPY');
  await input.dispatchEvent('compositionend');
  await redo.click();
  await expect(profit).toHaveText('101,000 JPY');
});
