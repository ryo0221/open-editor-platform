import { expect, test, type Page } from '@playwright/test';
import type { Artifact } from '@editor-platform/artifact-core';
import type { KpiContent } from '@editor-platform/kpi-tree-core';
import { kpiStorage } from '../../playwright/kpi-storage';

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

const storageKey = 'open-editor-platform.kpi-tree.sample.v1';

async function rawSample(page: Page) {
  return (await kpiStorage(page, { action: 'get', key: storageKey })) as string | null;
}

async function sample(page: Page): Promise<Artifact<KpiContent>> {
  return JSON.parse((await rawSample(page))!);
}

async function setGoal(page: import('@playwright/test').Page, value: string) {
  const inspector = page.getByRole('complementary', { name: '選択した指標' });
  await inspector.getByRole('button', { name: '目標を編集' }).click();
  await inspector.getByRole('textbox', { name: '目標値', exact: false }).fill(value);
  await inspector.getByRole('button', { name: '変更を反映' }).click();
}

async function saveFirstVersion(page: import('@playwright/test').Page) {
  await page.goto('/');
  await page.getByRole('button', { name: '版を保存' }).click();
  await expect(
    page.getByRole('status').filter({ hasText: '第1版をこのブラウザに保存' }),
  ).toBeVisible();
}

async function seedCoverage(
  page: import('@playwright/test').Page,
  artifact: string,
  mode: 'partial' | 'full' | 'ambiguous',
  reverse = false,
) {
  const record = JSON.parse(artifact) as Artifact<KpiContent>;
  record.versions = [];
  record.draft.baseVersionId = null;
  const content = record.draft.content;
  content.populations[0].leafIds = ['a', 'b', 'c'];
  const base = { ...content.coverages[0] };
  const choices = [
    { ...base, key: 'A-B', leafIds: ['a', 'b'] },
    { ...base, key: 'B-C', leafIds: ['b', 'c'] },
  ];
  if (mode !== 'partial') choices.push({ ...base, leafIds: ['a', 'b', 'c'] });
  if (mode === 'ambiguous')
    choices.push({ ...base, key: 'all-reported', leafIds: ['a', 'b', 'c'] });
  content.coverages = reverse ? choices.reverse() : choices;
  const observations = content.observations;
  content.observations = content.coverages.flatMap(({ key }) =>
    observations.map((entry) => ({ ...entry, id: entry.id + '/' + key, coverageKey: key })),
  );
  for (const scenario of content.scenarios) {
    const overrides = scenario.overrides;
    scenario.overrides = content.coverages.flatMap(({ key }) =>
      overrides.map((entry) => ({ ...entry, coverageKey: key })),
    );
  }
  await kpiStorage(page, { action: 'put', key: storageKey, value: JSON.stringify(record) });
  await page.reload();
}

test('partial or ambiguous coverage requires a choice and edits stay in the selected scope', async ({
  page,
}) => {
  await saveFirstVersion(page);
  const raw = (await rawSample(page))!;
  const goal = page.getByRole('region', { name: '営業利益率', exact: true });
  const inspector = page.getByRole('complementary', { name: '選択した指標' });
  const scopes = inspector.getByRole('combobox', { name: '集計範囲', exact: true });
  for (const reverse of [false, true]) {
    await seedCoverage(page, raw, 'partial', reverse);
    await expect(goal).toContainText('集計範囲が未選択');
    await expect(goal.locator('[data-series="実績"]')).toHaveCount(0);
    await expect(scopes).toHaveValue('');
    await expect(inspector.getByRole('button', { name: '目標を編集' })).toBeDisabled();
    await expect(page.getByRole('button', { name: '試算を編集', exact: true })).toHaveCount(0);
  }

  await scopes.selectOption('B-C');
  await expect(goal).toContainText('B-C（部分集計）');
  await expect(goal.locator('[data-series="実績"]')).toContainText('5%');
  await page.getByRole('button', { name: '指標一覧', exact: true }).click();
  await expect(page.getByRole('row').filter({ hasText: '営業利益率' })).toContainText(
    'B-C（部分集計）',
  );
  await page.getByRole('button', { name: '時系列', exact: true }).click();
  await expect(page.locator('.kpi-view')).toContainText('B-C（部分集計）');
  await setGoal(page, '0.12');
  await expect(goal.locator('[data-series="目標"]')).toContainText('12%');

  await page.getByRole('button', { name: '試算を編集', exact: true }).click();
  await expect(inspector.locator('form')).toContainText('B-C（部分集計）');
  await inspector.getByRole('textbox', { name: '試算値（分）' }).fill('7');
  await inspector.getByRole('button', { name: '試算を反映' }).click();
  await expect(goal.locator('[data-series="試算"]')).toContainText('9%');
  await scopes.selectOption('A-B');
  await expect(goal.locator('[data-series="目標"]')).toContainText('10%');
  await expect(goal.locator('[data-series="試算"]')).toContainText('4%');

  await page.getByRole('button', { name: '版を保存' }).click();
  await expect(
    page.getByRole('status').filter({ hasText: '第1版をこのブラウザに保存' }),
  ).toBeVisible();
  const doc = (await sample(page)).versions[0].content;
  const saved = {
    goals: doc.observations
      .filter(
        (item) =>
          item.definitionId === 'margin' &&
          item.periodKey === '2026-06' &&
          item.series === 'target',
      )
      .map((item) => [item.coverageKey, item.datum.state === 'known' && item.datum.decimal]),
    trials: doc.scenarios[0].overrides
      .filter((item) => item.definitionId === 'processing' && item.periodKey === '2026-06')
      .map((item) => [item.coverageKey, item.datum.state === 'known' && item.datum.decimal]),
  };
  expect(Object.fromEntries(saved.goals)).toEqual({ 'A-B': '0.1', 'B-C': '0.12' });
  expect(Object.fromEntries(saved.trials)).toEqual({ 'A-B': '12', 'B-C': '7' });

  for (const reverse of [false, true]) {
    await seedCoverage(page, raw, 'full', reverse);
    await expect(scopes).toHaveValue('company');
    await expect(goal).toContainText('全社（全体）');
  }
  await seedCoverage(page, raw, 'ambiguous');
  await expect(scopes).toHaveValue('');
  await expect(goal).toContainText('集計範囲が未選択');
});

test('an unreadable record is preserved and a separate copy can be saved', async ({ page }) => {
  await page.goto('/');
  await page.evaluate((key) => localStorage.setItem(key, 'unreadable original'), storageKey);
  await page.reload();
  const recovery = page.getByRole('region', { name: '保存の復旧' });
  await expect(recovery).toContainText('ブラウザへの版保存を停止');
  await expect(page.getByRole('button', { name: '版を保存' })).toBeDisabled();
  const originalWait = page.waitForEvent('download');
  await recovery.getByRole('button', { name: '原本をダウンロード' }).click();
  const original = await originalWait;
  expect(original.suggestedFilename()).toBe('kpi-tree-original.txt');
  const { readFile } = await import('node:fs/promises');
  expect(await readFile(await original.path(), 'utf8')).toBe('unreadable original');
  await setGoal(page, '0.12');
  const copyWait = page.waitForEvent('download');
  await recovery.getByRole('button', { name: '別ファイルに保存' }).click();
  const copy = await copyWait;
  expect(copy.suggestedFilename()).toBe('kpi-tree-copy.json');
  expect(await readFile(await copy.path(), 'utf8')).toContain('"decimal": "0.12"');
  expect(await page.evaluate((key) => localStorage.getItem(key), storageKey)).toBe(
    'unreadable original',
  );
});

test('the first save of a legacy browser record keeps its original saved version', async ({
  page,
}) => {
  await saveFirstVersion(page);
  const legacy = (await rawSample(page))!;
  await page.evaluate(({ key, raw }) => localStorage.setItem(key, raw), {
    key: storageKey,
    raw: legacy,
  });
  await kpiStorage(page, { action: 'delete', key: storageKey });
  await page.reload();
  await setGoal(page, '0.12');
  await page.getByRole('button', { name: '版を保存' }).click();
  await expect(
    page.getByRole('status').filter({ hasText: '第2版をこのブラウザに保存' }),
  ).toBeVisible();
  const migrated = await sample(page);
  expect(migrated.versions[0]).toEqual(JSON.parse(legacy).versions[0]);
  expect(migrated.versions[1].parentVersionId).toBe(migrated.versions[0].versionId);
  expect(await page.evaluate((key) => localStorage.getItem(key), storageKey)).toBe(legacy);
});

test('concurrent tabs preserve the first save and reopening retains the version chain', async ({
  page,
  context,
}) => {
  await saveFirstVersion(page);
  const initial = (await sample(page)).versions[0].versionId;
  const other = await context.newPage();
  await other.goto('/');
  await setGoal(page, '0.11');
  await setGoal(other, '0.12');
  await Promise.all(
    [page, other].map((tab) => tab.getByRole('button', { name: '版を保存' }).click()),
  );
  await expect
    .poll(async () =>
      Promise.all(
        [page, other].map(async (tab) => ({
          saved: await tab
            .getByText('第2版をこのブラウザに保存しました。', { exact: true })
            .count(),
          conflict: await tab.getByText(/別のタブなどで保存済みの版が更新/).count(),
        })),
      ),
    )
    .toEqual(
      expect.arrayContaining([
        { saved: 1, conflict: 0 },
        { saved: 0, conflict: 1 },
      ]),
    );
  const history = (await sample(page)).versions;
  expect(history).toHaveLength(2);
  expect(history[0].versionId).toBe(initial);
  expect(history[1].parentVersionId).toBe(initial);
  const stale = (await page.getByText(/別のタブなどで保存済みの版が更新/).count()) ? page : other;
  await expect(stale.getByRole('button', { name: '版を保存' })).toBeDisabled();
  await stale.reload();
  await stale.getByRole('button', { name: '版を保存' }).click();
  await expect(
    stale.getByRole('status').filter({ hasText: '第3版をこのブラウザに保存' }),
  ).toBeVisible();
  const after = (await sample(page)).versions;
  expect(after.slice(0, 2)).toEqual(history);
  expect(after[2].parentVersionId).toBe(history[1].versionId);
});

test('a failed write retains the saved bytes and the draft can be retried', async ({ page }) => {
  await saveFirstVersion(page);
  const original = await rawSample(page);
  await page.evaluate((key) => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, name) {
      if (name === key) {
        IDBObjectStore.prototype.put = put;
        throw new DOMException('Test: storage quota', 'QuotaExceededError');
      }
      return put.call(this, value, name);
    };
  }, storageKey);
  await setGoal(page, '0.12');
  await page.getByRole('button', { name: '版を保存' }).click();
  await expect(page.getByRole('alert')).toContainText('Test: storage quota');
  await expect(
    page.getByRole('region', { name: '営業利益率' }).locator('[data-series="目標"]'),
  ).toContainText('12%');
  expect(await rawSample(page)).toBe(original);
  await page.getByRole('button', { name: '版を保存' }).click();
  await expect(
    page.getByRole('status').filter({ hasText: '第2版をこのブラウザに保存' }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole('region', { name: '営業利益率' }).locator('[data-series="目標"]'),
  ).toContainText('12%');
});

test('browser version saving is disabled when an exclusive lock is unavailable', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'locks', { value: undefined });
  });
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('排他保存を利用できません');
  await expect(page.getByRole('button', { name: '版を保存' })).toBeDisabled();
  await expect(page.getByRole('button', { name: '別ファイルに保存' })).toBeEnabled();
  expect(await rawSample(page)).toBeNull();
});
