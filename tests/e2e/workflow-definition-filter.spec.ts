import { test, expect } from './fixtures';
import { addElement, hostJson, openWorkflowHost, workflowTab } from './workflow-definition-fixtures';

const nodes = (page: import('@playwright/test').Page) =>
  page.getByRole('button', { name: /^Select node / });
const labels = async (page: import('@playwright/test').Page) =>
  (
    await nodes(page).evaluateAll((els) =>
      els.map((e) => e.getAttribute('aria-label')!.replace(/^Select node /, '')),
    )
  ).sort();

test('#99 flow filter: kinds, a phase, the selected node’s neighbours, text, a new element and clearing', async ({
  page,
}) => {
  await openWorkflowHost(page);
  const band = page.getByRole('group', { name: 'Flow filter' });
  const count = band.getByLabel('Shown nodes');
  // The phase order alone by default (4 phases of 11 nodes)
  await expect(count).toHaveText('11 個のうち 4 個を表示');
  expect(await labels(page)).toEqual(['振り返り', '計画', '調べる', '進め方'].sort());
  await band.getByRole('checkbox', { name: '成果物', exact: true }).check();
  await expect(count).toHaveText('11 個のうち 7 個を表示');

  // Everything, then one phase: the phases next to it, its deliverable and what it uses, its acceptance
  await band.getByRole('button', { name: '絞り込みを外す' }).click();
  await expect(count).toHaveText('11 個のうち 11 個を表示');
  const phase = band.getByRole('combobox', { name: '工程で絞る' });
  await expect(phase.getByRole('option')).toHaveText([
    'すべての工程',
    '進め方',
    '調べる',
    '計画',
    '振り返り',
  ]);
  await phase.selectOption({ label: '計画' });
  await expect(count).toHaveText('11 個のうち 6 個を表示');
  expect(await labels(page)).toEqual(
    ['計画', '調べる', '振り返り', '計画書', 'メモ', '要求が事実を引いている'].sort(),
  );
  await band.getByRole('button', { name: '絞り込みを外す' }).click();
  await expect(phase).toHaveValue('');

  // The selected node and its neighbours
  await page.getByRole('button', { name: 'Select node 調べる', exact: true }).click();
  await band
    .getByRole('checkbox', { name: '選んだノードとつながるノードだけ', exact: true })
    .check();
  await expect(count).toHaveText('11 個のうち 5 個を表示');
  expect(await labels(page)).toEqual(
    ['調べる', '進め方', '計画', 'メモ', '事実が集まっている'].sort(),
  );
  await band
    .getByRole('checkbox', { name: '選んだノードとつながるノードだけ', exact: true })
    .uncheck();

  // Text: matches and their neighbours
  await band.getByRole('searchbox', { name: '文字で探す' }).fill('メモ');
  await expect(count).toHaveText('11 個のうち 4 個を表示');
  expect(await labels(page)).toEqual(['メモ', '調べる', '事実が集まっている', '計画書'].sort());

  // A deliverable added while filtered shows at once, whatever the filter says
  await addElement(page, '成果物', 'summary', 'まとめ');
  await expect(count).toHaveText('12 個のうち 5 個を表示');
  await expect(page.getByRole('button', { name: 'Select node まとめ', exact: true })).toBeVisible();

  // The filter is view state: it never edits the definition
  await band.getByRole('button', { name: '絞り込みを外す' }).click();
  await expect(count).toHaveText('12 個のうち 12 個を表示');
  const json = await hostJson(page);
  expect(json.deliverables.map((d) => d.id)).toEqual([
    'process-map',
    'notes',
    'plan-doc',
    'summary',
  ]);
});

const hostButton = (page: import('@playwright/test').Page, name: 'Undo' | 'Redo') =>
  page
    .getByRole('toolbar', { name: 'Host', exact: true })
    .getByRole('button', { name, exact: true });

test('#99 flow filter across edits: a renamed element and phase follow their IDs through Host Undo and Redo; a deleted phase clears the filter', async ({
  page,
}) => {
  await openWorkflowHost(page);
  const band = page.getByRole('group', { name: 'Flow filter' });
  const count = band.getByLabel('Shown nodes');
  const phase = band.getByRole('combobox', { name: '工程で絞る' });
  const summary = page.getByRole('button', { name: 'Select node まとめ', exact: true });
  // Phases only, narrowed to 計画; a deliverable added now is shown although the filter hides deliverables
  await phase.selectOption({ label: '計画' });
  await expect(count).toHaveText('11 個のうち 3 個を表示');
  await addElement(page, '成果物', 'summary', 'まとめ');
  await expect(count).toHaveText('12 個のうち 4 個を表示');
  // Rename the deliverable and the filtered phase in the lists
  await workflowTab(page, '一覧');
  for (const [kind, from, to] of [
    ['成果物', 'summary', 'brief'],
    ['工程', 'plan', 'planning'],
  ]) {
    await page.getByRole('button', { name: `Change ID of ${kind} ${from}`, exact: true }).click();
    await page.getByLabel(`New ID of ${kind} ${from}`, { exact: true }).fill(to);
    await page.getByRole('button', { name: '変える', exact: true }).click();
  }
  await workflowTab(page, '流れ');
  await expect(phase).toHaveValue('planning');
  await expect(count).toHaveText('12 個のうち 4 個を表示');
  await expect(summary).toBeVisible();
  // The Host undoes the phase rename, then the deliverable rename, then redoes both
  for (const [step, value] of [
    ['Undo', 'plan'],
    ['Undo', 'plan'],
    ['Redo', 'plan'],
    ['Redo', 'planning'],
  ] as const) {
    await hostButton(page, step).click();
    await expect(phase).toHaveValue(value);
    await expect(count).toHaveText('12 個のうち 4 個を表示');
    await expect(summary).toBeVisible();
  }
  // Deleting the filtered phase clears the filter; undoing the delete does not filter again
  await workflowTab(page, '一覧');
  await page.getByRole('button', { name: 'Delete 工程 planning', exact: true }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Confirm deleting 工程 planning' });
  if (await confirm.isVisible())
    await confirm.getByRole('button', { name: '参照も外して削除' }).click();
  await workflowTab(page, '流れ');
  await expect(phase).toHaveValue('');
  await hostButton(page, 'Undo').click();
  await expect(phase).toHaveValue('');
  await expect(count).toHaveText('12 個のうち 5 個を表示');
});

test('#99 flow filter: changing the filter ends the exemption of an added element', async ({
  page,
}) => {
  await openWorkflowHost(page);
  const band = page.getByRole('group', { name: 'Flow filter' });
  const count = band.getByLabel('Shown nodes');
  const summary = page.getByRole('button', { name: 'Select node まとめ', exact: true });
  // Everything shown, add, then hide deliverables: the new one hides too
  await band.getByRole('button', { name: '絞り込みを外す' }).click();
  await addElement(page, '成果物', 'summary', 'まとめ');
  await expect(count).toHaveText('12 個のうち 12 個を表示');
  await band.getByRole('checkbox', { name: '成果物', exact: true }).uncheck();
  await expect(summary).toHaveCount(0);
  // Added while narrowed by text: shown; another text: hidden
  await band.getByRole('checkbox', { name: '成果物', exact: true }).check();
  await band.getByRole('searchbox', { name: '文字で探す' }).fill('メモ');
  await addElement(page, '成果物', 'extra', 'おまけ');
  await expect(page.getByRole('button', { name: 'Select node おまけ', exact: true })).toBeVisible();
  await band.getByRole('searchbox', { name: '文字で探す' }).fill('計画');
  await expect(page.getByRole('button', { name: 'Select node おまけ', exact: true })).toHaveCount(
    0,
  );
  // Deleted and the ID used again: a new element, exempt again
  await workflowTab(page, '一覧');
  await page.getByRole('button', { name: 'Delete 成果物 extra', exact: true }).click();
  await workflowTab(page, '流れ');
  await addElement(page, '成果物', 'extra', 'おまけ 2');
  await expect(
    page.getByRole('button', { name: 'Select node おまけ 2', exact: true }),
  ).toBeVisible();
});
