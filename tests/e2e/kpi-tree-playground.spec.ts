import { contentHash, type Artifact } from '@editor-platform/artifact-core';
import { assertKpiContent, type KpiContent } from '@editor-platform/kpi-tree-core';
import { create, expect, nativeArtifact, save, test } from './fixtures';
import type { Page } from '@playwright/test';
import { kpiStorage } from '../playwright/kpi-storage';

async function setReadOnly(page: Page, value: boolean) {
  await page.getByRole('button', { name: 'More artifact actions', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Read only', exact: true }).setChecked(value);
  await page.keyboard.press('Escape');
}

test('edits, saves, reopens and imports a KPI tree through the normal library', async ({
  page,
}, info) => {
  await page.goto('/');
  await create(page, 'kpi-tree');
  const goal = page.getByRole('region', { name: '営業利益率', exact: true });
  const inspector = page.getByRole('complementary', { name: '選択した指標' });
  const trial = goal.locator('[data-series="試算"]');
  await expect(trial).toContainText('4%');
  await page.getByRole('button', { name: '試算を編集', exact: true }).click();
  await inspector.getByRole('textbox', { name: '試算値（分）' }).fill('7');
  await inspector.getByRole('button', { name: '試算を反映' }).click();
  await expect(trial).toContainText('9%');
  await page.getByRole('button', { name: 'Undo', exact: true }).first().click();
  await expect(trial).toContainText('4%');
  await page.getByRole('button', { name: 'Redo', exact: true }).first().click();
  await expect(trial).toContainText('9%');
  await goal.getByRole('button', { name: '営業利益率', exact: true }).click();
  await inspector.getByRole('button', { name: '目標を編集' }).click();
  await inspector.getByRole('textbox', { name: '目標値', exact: false }).fill('0.12');
  await inspector.getByRole('button', { name: '変更を反映' }).click();
  await expect(goal.locator('[data-series="目標"]')).toContainText('12%');
  await expect(goal.locator('[data-series="実績"]')).toContainText('5%');
  await save(page, 1);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(trial).toContainText('9%');
  const record = await nativeArtifact(page);
  expect(record.kind).toBe('kpi-tree');
  expect(record.versions[0].contentHash).toBe(await contentHash(record.versions[0].content));
  assertKpiContent(record.versions[0].content);
  await setReadOnly(page, true);
  await expect(inspector.getByRole('button', { name: '目標を編集' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Save version', exact: true })).toBeDisabled();
  await setReadOnly(page, false);

  const restored = record as Artifact<KpiContent>;
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles({
      name: 'kpi-tree.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(restored)),
    });
  await expect(inspector.getByRole('heading', { name: '営業利益率' })).toBeVisible();
  await expect(trial).toContainText('9%');
  const imported = await nativeArtifact(page);
  expect(imported.id).not.toBe(record.id);
  expect(imported.draft.content).toEqual(record.draft.content);
  const damaged = structuredClone(restored);
  damaged.versions[0].contentHash = '0'.repeat(64);
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles({
      name: 'bad-kpi-tree.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(damaged)),
    });
  await expect(page.getByText('Import failed: Version content hash mismatch')).toBeVisible();
  expect((await nativeArtifact(page)).id).toBe(imported.id);
  await page.screenshot({ path: info.outputPath('kpi-playground.png'), fullPage: true });
});

test('publishes the chosen saved month and reads the old result after reload and a new version', async ({
  page,
}, info) => {
  await page.goto('/');
  await create(page, 'kpi-tree');
  const inspector = page.getByRole('complementary', { name: '選択した指標' });
  await inspector.getByText('固定結果', { exact: true }).click();
  await expect(inspector.getByText('版を保存してから出版できます。')).toBeVisible();
  await save(page, 1);
  const picker = inspector.getByLabel('固定する系列');
  const publish = inspector.getByRole('button', { name: 'Dataに出版' });
  const open = inspector.getByRole('button', { name: '固定結果を開く' });
  await picker.selectOption('scenario');
  await publish.click();
  await expect(inspector.getByRole('alert')).toContainText('estimate-approval-required');
  await inspector.getByLabel('推定値の出版を許可').check();
  await publish.click();
  await expect(inspector.getByText('固定結果を出版しました。')).toBeVisible();
  await expect(inspector.getByText('0.04 dimensionless', { exact: true })).toBeVisible();

  await picker.selectOption('target');
  await publish.click();
  await expect(inspector.getByText('0.1 dimensionless', { exact: true })).toBeVisible();
  const version = inspector.getByText('固定Dataの版ID').locator('..').locator('code');
  const firstId = await version.textContent();

  await inspector.getByRole('button', { name: '目標を編集' }).click();
  await inspector.getByRole('textbox', { name: '目標値', exact: false }).fill('0.12');
  await inspector.getByRole('button', { name: '変更を反映' }).click();
  await save(page, 2);
  await publish.click();
  await expect(inspector.getByText('0.12 dimensionless', { exact: true })).toBeVisible();
  await expect(version).not.toHaveText(firstId!);

  await page.reload({ waitUntil: 'domcontentloaded' });
  await inspector.getByText('固定結果', { exact: true }).click();
  await picker.selectOption('target');
  await inspector.getByLabel('出版元の保存版').selectOption({ label: '第1版' });
  await setReadOnly(page, true);
  await expect(publish).toBeDisabled();
  await open.click();
  await expect(version).toHaveText(firstId!);
  await expect(inspector.getByText('0.1 dimensionless', { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('kpi-fixed-data.png'), fullPage: true });
  await picker.selectOption('scenario');
  await expect(inspector.getByLabel('推定値の出版を許可')).not.toBeChecked();
  await open.click();
  await expect(inspector.getByText('0.04 dimensionless', { exact: true })).toBeVisible();
});

test('two tabs deduplicate a publication and the reader refuses a missing dependency edge', async ({
  page,
  context,
}) => {
  await page.goto('/');
  await create(page, 'kpi-tree');
  await save(page, 1);
  const tab = await context.newPage();
  await tab.goto('/');
  const primary = page.getByRole('complementary', { name: '選択した指標' });
  const secondary = tab.getByRole('complementary', { name: '選択した指標' });
  await Promise.all(
    [primary, secondary].map((inspector) =>
      inspector.getByText('固定結果', { exact: true }).click(),
    ),
  );
  await Promise.all(
    [primary, secondary].map((inspector) =>
      inspector.getByRole('button', { name: 'Dataに出版' }).click(),
    ),
  );
  for (const inspector of [primary, secondary])
    await expect(inspector.getByText('固定結果を出版しました。')).toBeVisible();
  const keys = (await kpiStorage(page, {
    action: 'keys',
    key: 'ep-kpi-publication:v1:',
  })) as string[];
  expect(keys).toHaveLength(1);
  const key = keys[0];
  const stored = JSON.parse((await kpiStorage(page, { action: 'get', key })) as string);
  expect(stored.artifact.versions).toHaveLength(1);
  expect(stored.dependencies).toHaveLength(1);
  const id = stored.receipt.target.versionId;
  await page.evaluate((publicationKey) => {
    const get = IDBObjectStore.prototype.get;
    const digest = SubtleCrypto.prototype.digest;
    const state = window as Window & {
      publicationRead?: { waiting: boolean; release: () => void };
    };
    let opened = false;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    state.publicationRead = { waiting: false, release };
    IDBObjectStore.prototype.get = function (query) {
      if (query === publicationKey) opened = true;
      return get.call(this, query);
    };
    SubtleCrypto.prototype.digest = async function (algorithm, data) {
      if (opened) {
        SubtleCrypto.prototype.digest = digest;
        IDBObjectStore.prototype.get = get;
        state.publicationRead!.waiting = true;
        await gate;
      }
      return digest.call(this, algorithm, data);
    };
  }, key);
  const read = primary.getByRole('button', { name: '固定結果を開く' });
  await read.click();
  try {
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as Window & { publicationRead?: { waiting: boolean } }).publicationRead
              ?.waiting,
        ),
      )
      .toBe(true);
    await kpiStorage(tab, {
      action: 'put',
      key,
      value: JSON.stringify({ ...stored, dependencies: [] }),
    });
    await expect(primary.getByRole('alert')).toContainText('固定結果が変わりました');
  } finally {
    await page.evaluate(() =>
      (window as Window & { publicationRead?: { release: () => void } }).publicationRead?.release(),
    );
  }
  await expect(secondary.getByText(id, { exact: true })).toHaveCount(0);
  await expect(read).toBeEnabled();
  await expect(primary.getByText(id, { exact: true })).toHaveCount(0);
  await read.click();
  await expect(primary.getByRole('alert')).toContainText('publication-dependency-mismatch');
  await expect(primary.getByText(id, { exact: true })).toHaveCount(0);
  await page.evaluate(
    (sourceId: string) =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('editor-platform');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction('artifacts', 'readwrite');
          tx.objectStore('artifacts').delete(sourceId);
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onabort = () => {
            db.close();
            reject(tx.error);
          };
        };
      }),
    stored.receipt.source.artifactId,
  );
  await read.click();
  await expect(primary.getByRole('alert')).toContainText('publication-source-unavailable');
  await tab.close();
});
