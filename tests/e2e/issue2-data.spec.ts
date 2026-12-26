import { test, expect, create, nativeArtifact, save } from './fixtures';
import { cellValue, type StructuredData } from '@editor-platform/structured-data/model';
import { readFile } from 'node:fs/promises';
async function field(
  page: import('@playwright/test').Page,
  name: string,
  type: string,
  options?: string,
) {
  await page.getByRole('button', { name: 'Add field', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add field', exact: true });
  await dialog.getByLabel('New field name').fill(name);
  await dialog.getByLabel('New field type').selectOption(type);
  if (options) await dialog.getByLabel('New field options').fill(options);
  await dialog.getByRole('button', { name: 'Create field', exact: true }).click();
  await expect(dialog).toBeHidden();
}
async function paste(page: import('@playwright/test').Page, text: string) {
  await page.getByRole('grid', { name: 'Data grid' }).evaluate((el, text) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', text);
    el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, clipboardData }));
  }, text);
}
async function projection(page: import('@playwright/test').Page, value: string) {
  await page.getByLabel('Data projection', { exact: true }).selectOption(value);
}
test('H3 fifty records stay consistent across grid, form, kanban, timeline, dashboard and CSV', async ({
  page,
}, info) => {
  test.setTimeout(90000);
  await page.goto('/');
  await page.getByRole('button', { name: 'New Structured Data', exact: true }).click();
  for (const [name, type, options] of [
    ['Owner', 'text'],
    ['Category', 'select', 'Platform,Content'],
    ['Start', 'date'],
    ['End', 'date'],
  ])
    await field(page, name, type, options);
  await page.getByRole('button', { name: 'Back to view settings', exact: true }).click();
  const source = Array.from({ length: 50 }, (_, i) =>
    [
      `案件${String(i + 1).padStart(3, '0')}`,
      i % 3 === 0 ? 'Done' : i % 3 === 1 ? 'Active' : 'Planned',
      String(i + 1),
      '10',
      '',
      i % 2 ? '佐藤' : '田中',
      i % 2 ? 'Platform' : 'Content',
      '2026-10-02',
      '2026-10-08',
    ].join('\t'),
  ).join('\n');
  await paste(page, source);
  await expect(page.getByRole('grid', { name: 'Data grid' })).toHaveAttribute(
    'aria-rowcount',
    '51',
  );
  await expect(page.getByRole('gridcell', { name: 'Name · record 1', exact: true })).toHaveText(
    '案件001',
  );
  const data = async () => (await nativeArtifact(page)).draft.content as StructuredData;
  const initial = await data();
  const targetId = initial.rows[49].id;
  const column = (name: string) => initial.columns.find((c) => c.name === name)!.id;
  const expected = structuredClone(initial);
  const target = expected.rows.find((r) => r.id === targetId)!;
  await page.getByRole('button', { name: 'Add sort', exact: true }).click();
  await page.getByLabel('Sort 1 field', { exact: true }).selectOption({ label: 'Name' });
  await page.getByLabel('Sort 1 direction', { exact: true }).selectOption('desc');
  await expect(page.getByRole('gridcell', { name: 'Name · record 1', exact: true })).toHaveText(
    '案件050',
  );
  expect(await data()).toEqual(initial);
  await page.getByRole('gridcell', { name: 'Quantity · record 1', exact: true }).click();
  await paste(page, '7\t11');
  await expect(page.getByRole('gridcell', { name: 'Total · record 1', exact: true })).toHaveText(
    '77',
  );
  target.values[column('Quantity')] = 7;
  target.values[column('Price')] = 11;
  expect(await data()).toEqual(expected);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByRole('gridcell', { name: 'Total · record 1', exact: true })).toHaveText(
    '500',
  );
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(page.getByRole('gridcell', { name: 'Total · record 1', exact: true })).toHaveText(
    '77',
  );
  await page.getByRole('button', { name: 'Add filter', exact: true }).click();
  await page.getByLabel('Filter 1 field', { exact: true }).selectOption({ label: 'Owner' });
  await page.getByLabel('Filter 1 operator', { exact: true }).selectOption('equals');
  await page.getByLabel('Filter 1 value', { exact: true }).fill('佐藤');
  await expect(page.getByRole('grid')).toHaveAttribute('aria-rowcount', '26');
  await projection(page, 'Form');
  await expect(page.getByLabel('Record Name', { exact: true })).toHaveValue('案件050');
  await page.getByLabel('Record Quantity', { exact: true }).fill('wrong');
  await projection(page, 'Chart');
  await projection(page, 'Form');
  await expect(page.getByLabel('Record Quantity', { exact: true })).toHaveValue('wrong');
  await page.getByRole('button', { name: 'Save record', exact: true }).click();
  await expect(page.getByText('Enter a number', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel changes', exact: true }).click();
  await expect(page.getByLabel('Record Quantity', { exact: true })).toHaveValue('7');
  expect(await data()).toEqual(expected);
  await page.getByLabel('Record Quantity', { exact: true }).fill('9');
  await page.getByRole('button', { name: 'Save record', exact: true }).click();
  target.values[column('Quantity')] = 9;
  expect(await data()).toEqual(expected);
  await projection(page, 'Kanban');
  await page.getByLabel('Move 案件050 to', { exact: true }).selectOption('Done');
  await expect(page.getByLabel('Move 案件050 to', { exact: true })).toHaveValue('Done');
  target.values[column('Status')] = 'Done';
  expect(await data()).toEqual(expected);
  await projection(page, 'Timeline');
  await page.getByLabel('Start field', { exact: true }).selectOption({ label: 'Start' });
  await page.getByLabel('End field', { exact: true }).selectOption({ label: 'End' });
  await page.getByRole('button', { name: '案件050', exact: true }).click();
  await page.getByLabel('Timeline start date', { exact: true }).fill('2026-10-04');
  await page.getByLabel('Timeline end date', { exact: true }).fill('2026-10-12');
  await page.getByRole('button', { name: 'Apply dates', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Dates for 案件050', exact: true }),
  ).toHaveAttribute('title', '2026-10-04 — 2026-10-12');
  target.values[column('Start')] = '2026-10-04';
  target.values[column('End')] = '2026-10-12';
  expect(await data()).toEqual(expected);
  const bar = page.getByRole('button', { name: 'Dates for 案件050', exact: true });
  const timelineRange = await page.locator('.ep-timeline-heading > span').textContent();
  const [from, to] = timelineRange!.split(' — ').map((value) => Date.parse(`${value}T00:00:00Z`));
  const days = (to - from) / 86400000 + 1;
  const width = await bar.locator('..').evaluate((el) => el.getBoundingClientRect().width);
  for (const mode of ['move', 'start', 'end']) {
    const grip =
      mode === 'move' ? bar : bar.getByRole('button', { name: `Resize ${mode} date`, exact: true });
    await grip.scrollIntoViewIfNeeded();
    const box = (await grip.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + (width / days) * 2, box.y + box.height / 2, {
      steps: 5,
    });
    await page.mouse.up();
    const moved = structuredClone(expected),
      row = moved.rows.find((row) => row.id === target.id)!;
    if (mode !== 'end') row.values[column('Start')] = '2026-10-06';
    if (mode !== 'start') row.values[column('End')] = '2026-10-14';
    expect(await data()).toEqual(moved);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    expect(await data()).toEqual(expected);
  }
  await page.screenshot({ path: info.outputPath('data-timeline.png') });
  await projection(page, 'Chart');
  await page.getByLabel('Chart type', { exact: true }).selectOption('line');
  expect(await data()).toEqual(expected);
  await page.getByRole('button', { name: 'Clear filters and sort', exact: true }).click();
  await projection(page, 'Dashboard');
  await page.getByRole('button', { name: 'Add metric widget', exact: true }).click();
  await page.getByRole('button', { name: 'Add chart widget', exact: true }).click();
  await page.getByRole('button', { name: 'Add table widget', exact: true }).click();
  await expect(page.locator('.ep-widget')).toHaveCount(3);
  await expect(page.getByLabel('Metric', { exact: true })).toHaveText('12,349');
  await page.getByLabel('View name', { exact: true }).fill('Delivery overview');
  await page.getByLabel('View name', { exact: true }).press('Enter');
  await page.getByRole('button', { name: 'Save view', exact: true }).click();
  const named = await data();
  expect(named.rows).toEqual(expected.rows);
  expect(named.columns).toEqual(expected.columns);
  expect(named).not.toEqual(expected);
  await page.getByRole('button', { name: 'Export data', exact: true }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export CSV', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'CSV export scope' })
    .getByRole('button', { name: 'Download CSV', exact: true })
    .click();
  const file = await download,
    path = info.outputPath('fifty-records.csv');
  await file.saveAs(path);
  const csv = await readFile(path, 'utf8');
  expect(csv).toContain('案件050,Done,9,11,99,佐藤,Platform,2026-10-04,2026-10-12');
  expect(csv.trim().split('\r\n')).toHaveLength(51);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('status').first()).toHaveText('Saved locally');
  await page.reload();
  await expect(page.getByLabel('Data projection', { exact: true })).toHaveValue('Dashboard');
  await expect(page.getByLabel('Metric', { exact: true })).toHaveText('12,349');
  await page.screenshot({ path: info.outputPath('data-dashboard.png') });
  await projection(page, 'Grid');
  await page.getByRole('button', { name: 'Field Quantity', exact: true }).click();
  await page.getByLabel('Field name', { exact: true }).fill('数量');
  await page.getByRole('button', { name: 'Apply field settings', exact: true }).click();
  await expect(page.getByRole('gridcell', { name: 'Total · record 1', exact: true })).toHaveText(
    '10',
  );
  await page.screenshot({ path: info.outputPath('data-grid.png') });
});

test('PFMEA prototype: typed ratings, RPN, Undo and retained-version rejection', async ({
  page,
}) => {
  await page.goto('/');
  if (!(await page.getByLabel('Artifact type', { exact: true }).isVisible()))
    await page.getByRole('button', { name: 'Toggle library', exact: true }).click();
  await page.getByLabel('Artifact type', { exact: true }).selectOption('data');
  await page.getByLabel('Data template', { exact: true }).selectOption('pfmea');
  await page.getByRole('button', { name: 'New artifact' }).click();
  const banner = page.getByRole('status', { name: 'FMEA inspection (prototype)' });
  await expect(banner).toContainText('FMEA試作 / 3件');
  const initial = await nativeArtifact(page);
  expect(initial.name).toContain('PFMEA');
  expect((initial.draft.content as StructuredData).rows).toHaveLength(3);

  // The wide FMEA grid virtualizes offscreen columns. Form editing and native values
  // verify the exact same Data model without assuming RPN is visible in the viewport.
  await page.getByLabel('Data projection', { exact: true }).selectOption('Form');
  await page.getByLabel('Record S', { exact: true }).fill('8');
  await page.getByRole('button', { name: 'Save record', exact: true }).click();
  const changed = (await nativeArtifact(page)).draft.content as StructuredData;
  const rpn = changed.columns.find((column) => column.id === 'rpn')!;
  expect(changed.rows[0].values.s).toBe(8);
  expect(cellValue(changed, changed.rows[0], rpn)).toBe(240);

  await page.getByRole('button', { name: 'Undo', exact: true }).first().click();
  const undone = (await nativeArtifact(page)).draft.content as StructuredData;
  expect(undone.rows[0].values.s).toBe(7);
  await page.getByRole('button', { name: 'Redo', exact: true }).first().click();
  const redone = (await nativeArtifact(page)).draft.content as StructuredData;
  expect(redone.rows[0].values.s).toBe(8);

  await save(page, 1);
  await page.reload();
  await expect(banner).toContainText('FMEA試作 / 3件');
  const reloaded = await nativeArtifact(page);
  expect(reloaded.versions).toHaveLength(1);
  expect((reloaded.draft.content as StructuredData).rows[0].values.s).toBe(8);

  await page.getByLabel('Data projection', { exact: true }).selectOption('Form');
  await page.getByLabel('Record S', { exact: true }).fill('11');
  await page.getByRole('button', { name: 'Save record', exact: true }).click();
  await expect(banner).toContainText('入力要確認');
  await page.getByRole('button', { name: 'Save version', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Save immutable version', exact: true })
    .getByRole('button', { name: 'この版を保存', exact: true })
    .click();
  await expect(page.getByText(/Fix FMEA S\/O\/D ratings/)).toBeVisible();
  const refused = await nativeArtifact(page);
  expect(refused.versions).toHaveLength(1);
  expect((refused.draft.content as StructuredData).rows[0].values.s).toBe(11);
});

test('DFMEA prototype can create distinct native Data without linked fault event assumptions', async ({
  page,
}) => {
  await page.goto('/');
  if (!(await page.getByLabel('Artifact type', { exact: true }).isVisible()))
    await page.getByRole('button', { name: 'Toggle library', exact: true }).click();
  await page.getByLabel('Artifact type', { exact: true }).selectOption('data');
  await page.getByLabel('Data template', { exact: true }).selectOption('dfmea');
  await page.getByRole('button', { name: 'New artifact' }).click();
  const record = await nativeArtifact(page);
  expect(record.name).toContain('DFMEA');
  expect((record.draft.content as StructuredData).rows).toHaveLength(3);
  await expect(page.getByRole('status', { name: 'FMEA inspection (prototype)' })).toContainText(
    'AP未評価 3件',
  );
});

test('Film shot ledger keeps a rational duration and the same ST through history and reopen', async ({
  page,
}, info) => {
  await page.goto('/');
  if (!(await page.getByLabel('Artifact type', { exact: true }).isVisible()))
    await page.getByRole('button', { name: 'Toggle library', exact: true }).click();
  await page.getByLabel('Artifact type', { exact: true }).selectOption('data');
  await page.getByLabel('Data template', { exact: true }).selectOption('shot-list');
  await page.getByRole('button', { name: 'New artifact' }).click();
  const banner = page.getByRole('status', { name: '映像台帳' });
  await expect(banner).toContainText('ショット 1 件');
  const before = (await nativeArtifact(page)).draft.content as StructuredData;
  expect(before.rows[0].values.shotId).toBe('ST-' + before.rows[0].id);
  await page.getByLabel('Data projection', { exact: true }).selectOption('Form');
  await page.getByLabel('Record 尺（単位数）', { exact: true }).fill('1001');
  await page.getByLabel('Record 1秒の単位数', { exact: true }).fill('30000');
  await page.getByRole('button', { name: 'Save record', exact: true }).click();
  await page.getByRole('button', { name: 'Undo', exact: true }).first().click();
  expect((await nativeArtifact(page)).draft.content).toEqual(before);
  await page.getByRole('button', { name: 'Redo', exact: true }).first().click();
  await save(page, 1);
  await page.reload();
  await expect(banner).toContainText('ショット 1 件');
  const after = (await nativeArtifact(page)).draft.content as StructuredData;
  expect(after.rows[0].values).toMatchObject({
    shotId: before.rows[0].values.shotId,
    durationTicks: 1001,
    timescale: 30000,
  });
  await page.screenshot({ path: info.outputPath('shot-ledger.png') });
});

test('Film animatic renders the pinned take through the last frame after reopening', async ({
  page,
}, info) => {
  // Create and version three artifacts, then boot the workspace again.
  test.setTimeout(180_000);
  const label = (name: string) => page.getByLabel(name, { exact: true });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const library = async () => {
    if (!(await label('Artifact type').isVisible())) await button('Toggle library').click();
  };
  const ledger = async (template: string) => {
    await library();
    await label('Artifact type').selectOption('data');
    await label('Data template').selectOption(template);
    await page.getByRole('button', { name: 'New artifact' }).click();
  };
  await page.goto('/');
  await create(page, 'animation');
  await button('Add rectangle').click();
  await save(page, 1);
  await ledger('shot-list');
  if (info.project.use.hasTouch) await button('More editor tools').tap();
  await label('Data projection').selectOption('Form');
  if (info.project.use.hasTouch) await page.keyboard.press('Escape');
  await label('Record 尺（単位数）').fill('1');
  await button('Save record').click();
  const data = async () => (await nativeArtifact(page)).draft.content as StructuredData;
  const shot = String((await data()).rows[0]!.values.shotId);
  await save(page, 1);
  await ledger('take-list');
  if (info.project.use.hasTouch) await button('More editor tools').tap();
  await button('Add records').click();
  await button('Add 1 record').click();
  if (info.project.use.hasTouch) await page.keyboard.press('Escape');
  const panel = page.getByRole('status', { name: '映像台帳' });
  await panel.getByRole('button', { name: /TK-.*を割り当てる/ }).click();
  if (info.project.use.hasTouch) await button('More editor tools').tap();
  await label('Data projection').selectOption('Form');
  if (info.project.use.hasTouch) await page.keyboard.press('Escape');
  await label('Record 対象ショット (ST)').fill(shot);
  await button('Save record').click();
  await panel.getByRole('button', { name: 'Animation 固定版' }).click();
  await label('対象テイク').selectOption({ index: 1 });
  await label('Animation の保存版').selectOption({ index: 1 });
  await button('固定版を設定').click();
  await expect(panel).toContainText('固定版を設定しました。');
  await label('Record 採否').selectOption('採用');
  await button('Save record').click();
  const take = (await data()).rows[0]!.values;
  expect(take).toMatchObject({ shotId: shot, decision: '採用', animationPin: expect.any(String) });
  await save(page, 1);
  await page.reload();
  await expect(panel).toContainText('テイク 1 件');
  await library();
  await page
    .getByRole('navigation', { name: 'Artifacts' })
    .getByRole('button', { name: /ショット台帳/ })
    .click();
  if (info.project.use.hasTouch) await button('Animatic 確認').tap();
  else await button('Animatic 確認').click();
  await label('テイク台帳の保存版').selectOption({ index: 1 });
  await expect(panel).toContainText(shot);
  const picture = panel.getByRole('img');
  await expect(picture).toBeVisible();
  await expect(picture).toHaveAttribute('data-tick', '0');
  await panel.getByRole('slider').press('End');
  await expect(panel).toContainText('24 / 24');
  await expect(picture).toBeVisible();
  await expect(picture).toHaveAttribute('data-tick', '230000');
  await expect(picture.locator('rect[data-instance]')).toBeVisible();
  const stage = await picture.elementHandle();
  await button('前のフレーム').click();
  await expect(picture).toHaveAttribute('data-tick', '220000');
  await button('次のフレーム').click();
  await expect(picture).toHaveAttribute('data-tick', '230000');
  await panel.getByRole('slider').press('Home');
  await expect(picture).toHaveAttribute('data-tick', '0');
  if (info.project.use.hasTouch) await button('Animatic 再生').tap();
  else await button('Animatic 再生').click();
  await expect(picture).toHaveAttribute('data-tick', '230000');
  await expect(button('Animatic 再生')).toBeVisible();
  expect(await stage?.evaluate((el) => el.isConnected)).toBe(true);
  await label('確認用フレームレート').selectOption('30');
  await expect(panel).toContainText('1 / 30');
  await expect(picture).toHaveAttribute('data-tick', '0');
  await button('次のフレーム').click();
  await expect(picture).toHaveAttribute('data-tick', '8000');
  await panel.screenshot({ path: info.outputPath('animatic.png') });
});
