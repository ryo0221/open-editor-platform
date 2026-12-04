import { readFile } from 'node:fs/promises';
import { create, expect, save, setDocumentText, test } from './fixtures';
import { cite, expectOnlyRefs, savedDataSource } from './cross-citations';

// O2 (design §16, O2f): a saved Data version cited from a Slide and a Document in the Playground.
// What is drawn comes from the Host's resolver; the native content holds only the ref (C7).

test('Slide cites a saved Data value and table image, and keeps only the refs', async ({
  page,
}) => {
  await savedDataSource(page);
  await create(page, 'slide');
  await cite(page, /^セルの値: .*Price/);
  await expect(page.locator('svg text').filter({ hasText: '1234.5', visible: true }).first()).toBeVisible();
  await cite(page, /^表全体（画像）/);
  await expect(page.locator('svg image[href^="data:image/png"]').first()).toBeVisible();
  const record = await expectOnlyRefs(page, 2);
  expect(record.draft.content).toMatchObject({ schemaVersion: 4 });
  await save(page, 1);
});

test('Document cites a saved Data value in a paragraph and a table image after it', async ({
  page,
}, info) => {
  await savedDataSource(page);
  await create(page, 'document');
  await setDocumentText(page, 'p', 'Price: ');
  await cite(page, /^セルの値: .*Price/);
  const value = page.locator('.ProseMirror .ep-cited-value');
  await expect(value).toHaveAttribute('data-status', 'ready');
  await expect(value).toContainText('1234.5');
  await cite(page, /^表全体（画像）/);
  await expect(page.locator('.ep-cited-figure img[src^="data:image/png"]')).toBeVisible();
  const record = await expectOnlyRefs(page, 2);
  expect(record.draft.content).toMatchObject({ schemaVersion: 3 });
  await save(page, 1);
  // C9: after a reload the local Host resolves the same handles again, with no server.
  await page.reload();
  await expect(value).toHaveAttribute('data-status', 'ready');
  await expect(value).toContainText('1234.5');
  await expect(page.locator('.ep-cited-figure img[src^="data:image/png"]')).toBeVisible();
  // C13: the static output draws what the export resolved, not the ref.
  await page.getByRole('button', { name: 'Export document', exact: true }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export HTML', exact: true }).click();
  const path = info.outputPath('cited.html');
  await (await download).saveAs(path);
  const html = await readFile(path, 'utf8');
  expect(html).toContain('1234.5');
  expect(html).toContain('data:image/png');
  expect(html).not.toContain('handle');
});
