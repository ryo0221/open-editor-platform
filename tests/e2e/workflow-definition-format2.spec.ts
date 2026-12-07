import { test, expect } from './fixtures';
import { type Page } from '@playwright/test';
import { hostJson, openWorkflowHost, workflowTab } from './workflow-definition-fixtures';
import { check } from '../../packages/workflow-definition/fixtures/owd-2b837f5/src/check.mjs';
import { formatTwoSample } from '../../packages/workflow-definition/src/model/format2-sample';

type Json = Record<string, unknown> & {
  acceptance: (Record<string, unknown> & { id: string })[];
};
async function openJson(page: Page) {
  await page
    .getByRole('toolbar', { name: 'Host', exact: true })
    .getByRole('button', { name: 'JSON', exact: true })
    .click();
}
async function importJson(page: Page, value: unknown) {
  await openJson(page);
  await page.getByLabel('Definition JSON text').fill(JSON.stringify(value));
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByLabel('Host status')).toHaveText('Imported');
}
const current = async (page: Page) => (await hostJson(page)) as unknown as Json;
const condition = (json: Json, id: string) => json.acceptance.find((a) => a.id === id)!;
/** The definition without one condition, to compare everything an edit must not touch. */
const without = (json: Json, id: string) => ({
  ...json,
  acceptance: json.acceptance.filter((a) => a.id !== id),
});

test('#164 format 2: import, lists/flow/separations, kind edit with Undo, Save, re-read', async ({
  page,
}, info) => {
  await openWorkflowHost(page);
  // Format 1 (the Host's own sample): no kind or performer columns, as before.
  await workflowTab(page, '一覧');
  await expect(page.getByRole('columnheader', { name: '種類', exact: true })).toHaveCount(0);
  await expect(page.getByRole('columnheader', { name: '行う役割', exact: true })).toHaveCount(0);
  await expect(page.getByRole('columnheader', { name: '仕事の場', exact: true })).toHaveCount(0);

  const sample = formatTwoSample() as unknown as Json;
  expect(check(sample)).toEqual([]);
  await importJson(page, sample);
  await workflowTab(page, '定義の情報');
  await expect(page.getByText('形式 format 2')).toBeVisible();
  await expect(page.getByRole('button', { name: /^診断 0 件/ })).toBeVisible();
  // Separations are shown read only.
  const separations = page.locator('details', { hasText: '職務分離' });
  await separations.locator('summary').click();
  await expect(separations).toContainText('decide.independent');
  await expect(separations).toContainText('distinct-persons');
  // The flow shows the phases.
  await workflowTab(page, '流れ');
  await expect(page.getByRole('button', { name: 'Select node 作る', exact: true })).toBeVisible();

  // Lists: kind and performer roles, the checker follows the kind.
  await workflowTab(page, '一覧');
  await expect(page.getByRole('columnheader', { name: '種類', exact: true })).toBeVisible();
  await expect(page.getByLabel('Kind of make.done', { exact: true })).toHaveValue('completion');
  await expect(page.getByLabel('Kind of make.verified', { exact: true })).toHaveValue(
    'verification',
  );
  await expect(page.getByLabel('Checked by of make.done', { exact: true })).toBeDisabled();
  await expect(
    page.getByRole('group', { name: 'Performer roles of make.done', exact: true }),
  ).toContainText('maker');
  // Approvers belong to confirmation/approval: not offered on a completion.
  await expect(page.getByLabel('Add to Approver roles of make.done', { exact: true })).toHaveCount(
    0,
  );
  // Phase work place (OWD #47): shown, changed to unclassified and back, one Undo record each.
  await expect(page.getByLabel('Work of make', { exact: true })).toHaveValue('host');
  await expect(page.getByLabel('Work of decide', { exact: true })).toHaveValue('external');
  await page.screenshot({ path: info.outputPath('format2-lists.png'), fullPage: true });
  await page.getByLabel('Work of decide', { exact: true }).selectOption('');
  let worked = await current(page);
  expect((worked.phases as Record<string, unknown>[])[1]).not.toHaveProperty('work');
  expect({ ...worked, phases: sample.phases }).toEqual(sample);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByLabel('Work of decide', { exact: true })).toHaveValue('external');
  worked = await current(page);
  expect(worked).toEqual(sample);

  // Opening and an unrelated edit keep every format 2 field as it was.
  const before = await current(page);
  expect(before).toEqual(sample);

  // A kind change that leaves performers asks first, then removes them in the same edit.
  await page.getByLabel('Kind of make.done', { exact: true }).selectOption('confirmation');
  const ask = page.getByRole('group', { name: 'Confirm kind of make.done', exact: true });
  await expect(ask).toContainText('行う役割');
  // Nothing changed while asking.
  expect(await current(page)).toEqual(sample);
  await ask.getByRole('button', { name: '外して変える', exact: true }).click();
  let json = await current(page);
  expect(condition(json, 'make.done')).toEqual({
    ...condition(sample, 'make.done'),
    kind: 'confirmation',
    checkedBy: '人',
    performers: undefined,
  });
  expect(condition(json, 'make.done')).not.toHaveProperty('performers');
  expect(without(json, 'make.done')).toEqual(without(sample, 'make.done'));

  // One Undo record: Undo brings kind and performers back together, Redo takes them again.
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  expect(await current(page)).toEqual(sample);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  json = await current(page);
  expect(condition(json, 'make.done').kind).toBe('confirmation');

  // A condition a separation names is not deleted, also after confirming the references.
  await page.getByRole('button', { name: 'Delete 達成条件 decide.finance', exact: true }).click();
  await page
    .getByRole('alertdialog', { name: 'Confirm deleting 達成条件 decide.finance' })
    .getByRole('button', { name: '参照も外して削除', exact: true })
    .click();
  await expect(page.getByRole('alert').filter({ hasText: 'decide.independent' })).toBeVisible();
  expect((await current(page)).acceptance.map((a) => a.id)).toContain('decide.finance');

  // Save version: no changes from the saved version.
  await page.getByRole('button', { name: 'Save version', exact: true }).click();
  await workflowTab(page, '差分');
  await expect(page.getByText('版から変わっていません。')).toBeVisible();

  // Re-read the saved JSON: it opens to the same definition and the OWD check sees only the
  // role the edit left unused.
  const saved = await current(page);
  await importJson(page, saved);
  expect(await current(page)).toEqual(saved);
  expect(check(saved)).toEqual(['役割 maker: どの達成条件でも使われていない']);
});

test('#164 format 2: an unknown kind opens, is reported and is not rewritten', async ({ page }) => {
  await openWorkflowHost(page);
  const broken = formatTwoSample() as unknown as Json;
  condition(broken, 'make.done').kind = 'review';
  await importJson(page, broken);
  await expect(page.getByRole('button', { name: /^診断 [1-9]/ })).toBeVisible();
  await workflowTab(page, '一覧');
  await expect(page.getByLabel('Kind of make.done', { exact: true })).toHaveValue('review');
  // An unrelated edit keeps the unknown kind as it was.
  const purpose = page.getByLabel('Purpose of make', { exact: true });
  await purpose.fill('下書きを作る');
  await purpose.press('Enter');
  const json = await current(page);
  expect(condition(json, 'make.done').kind).toBe('review');
  expect(without(json, 'make.done')).toEqual({
    ...without(broken, 'make.done'),
    phases: json.phases,
  });
});

test('#164 format 2: a role list the kind does not have can only be removed', async ({ page }) => {
  await openWorkflowHost(page);
  const stray = formatTwoSample() as unknown as Json;
  condition(stray, 'make.verified').approvers = { roles: ['owner'] };
  await importJson(page, stray);
  await workflowTab(page, '一覧');
  const list = page.getByRole('group', { name: 'Approver roles of make.verified', exact: true });
  await expect(list).toContainText('owner');
  await expect(
    page.getByLabel('Add to Approver roles of make.verified', { exact: true }),
  ).toHaveCount(0);
  await page
    .getByRole('button', { name: 'Remove owner from Approver roles of make.verified', exact: true })
    .click();
  expect(condition(await current(page), 'make.verified')).not.toHaveProperty('approvers');
});
