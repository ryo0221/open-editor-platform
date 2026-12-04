import type { Page } from '@playwright/test';
import { addRecord, create, editCell, expect, nativeArtifact, save } from './fixtures';

/** A saved Data version with one record: Quantity 3, Price 1234.5 (the citation source). */
export async function savedDataSource(page: Page, phone = false) {
  await page.goto('/');
  await create(page, 'data');
  if (phone) {
    // The phone layout keeps the record tools and the Form projection under "More editor tools".
    const tools = () =>
      page.getByRole('button', { name: 'More editor tools', exact: true }).click();
    await tools();
    await page.getByRole('button', { name: 'Add records', exact: true }).click();
    await page.getByRole('button', { name: 'Add 1 record', exact: true }).click();
    await page.keyboard.press('Escape');
    await tools();
    await page.getByLabel('Data projection', { exact: true }).selectOption('Form');
    await page.keyboard.press('Escape');
    await page.getByLabel('Record Quantity', { exact: true }).fill('3');
    await page.getByLabel('Record Price', { exact: true }).fill('1234.5');
    await page.getByRole('button', { name: 'Save record', exact: true }).click();
  } else {
    await addRecord(page);
    await editCell(page, 'Quantity', 1, '3');
    await editCell(page, 'Price', 1, '1234.5');
  }
  await save(page, 1);
}

/** Picks the saved Data artifact and a target, then inserts the citation (O2 insert tools). */
export async function cite(page: Page, target: RegExp) {
  const tools = page.getByRole('group', { name: '成果物から引用', exact: true });
  await tools.getByLabel('引用元', { exact: true }).selectOption({ label: 'Structured Data 1' });
  const select = tools.getByLabel('引用する対象', { exact: true });
  await expect(select).toBeEnabled();
  const label = await select
    .locator('option')
    .evaluateAll(
      (options, source) =>
        options.map((o) => o.textContent ?? '').find((text) => new RegExp(source).test(text)),
      target.source,
    );
  expect(label, `a target matching ${target}`).toBeTruthy();
  await select.selectOption({ label: label! });
  await tools.getByRole('button', { name: '成果物を引用', exact: true }).click();
  await expect(tools.getByRole('status')).toHaveText('引用を挿入しました。');
}

/** The native record holds only `{ schemaVersion, citationId, handle }` for each citation (C7). */
export async function expectOnlyRefs(page: Page, count: number) {
  const record = await nativeArtifact(page);
  const refs: unknown[] = [];
  JSON.stringify(record.draft.content, (key, value) => {
    if (key === 'citation') refs.push(value);
    return value;
  });
  expect(refs).toHaveLength(count);
  for (const ref of refs)
    expect(Object.keys(ref as object).sort()).toEqual(['citationId', 'handle', 'schemaVersion']);
  const text = JSON.stringify(record.draft.content);
  expect(text).not.toContain('data:image/png');
  expect(text).not.toContain('1234.5');
  return record;
}

export { save };
