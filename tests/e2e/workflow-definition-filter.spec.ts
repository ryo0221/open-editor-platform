import { test, expect } from './fixtures';
import { addElement, hostJson, openWorkflowHost } from './workflow-definition-fixtures';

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
