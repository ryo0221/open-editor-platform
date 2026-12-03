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

async function setMarginTarget(page: Page, value: string) {
  const inspector = page.getByRole('complementary', { name: '選択した指標' });
  await inspector.getByRole('button', { name: '目標を編集' }).click();
  await inspector.getByRole('textbox', { name: '目標値', exact: false }).fill(value);
  await inspector.getByRole('button', { name: '変更を反映' }).click();
}

async function pauseVerificationAfterRead(page: Page, key: string) {
  await page.evaluate((watchedKey) => {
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
      if (query === watchedKey) opened = true;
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
  return {
    wait: () =>
      expect
        .poll(() =>
          page.evaluate(
            () =>
              (window as Window & { publicationRead?: { waiting: boolean } }).publicationRead
                ?.waiting,
          ),
        )
        .toBe(true),
    resume: () =>
      page.evaluate(() =>
        (
          window as Window & { publicationRead?: { release: () => void } }
        ).publicationRead?.release(),
      ),
  };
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

test('a stale Playground tab retains its local draft without replacing saved versions', async ({
  page,
  context,
}) => {
  await page.goto('/');
  await create(page, 'kpi-tree');
  await save(page, 1);
  const original = await nativeArtifact(page);
  const stale = await context.newPage();
  await stale.goto('/');
  const staleGoal = stale.getByRole('region', { name: '営業利益率', exact: true });
  await expect(staleGoal.locator('[data-series="目標"]')).toContainText('10%');

  await setMarginTarget(page, '0.12');
  await save(page, 2);
  const winner = await nativeArtifact(page);
  expect(winner.versions[0]).toEqual(original.versions[0]);

  await setMarginTarget(stale, '0.13');
  const saveStatus = stale.locator('.save-status');
  await expect(saveStatus).toHaveText('Not saved');
  await expect(stale.getByRole('alert')).toContainText('別のタブで保存内容が更新されました');
  await expect(staleGoal.locator('[data-series="目標"]')).toContainText('13%');
  const saveVersion = stale.getByRole('button', { name: 'Save version', exact: true });
  await saveVersion.click();
  await stale
    .getByRole('dialog', { name: 'Save immutable version' })
    .getByRole('button', { name: 'この版を保存' })
    .click();
  await expect(saveVersion).toBeEnabled();
  await expect(saveStatus).toHaveText('Not saved');
  await expect(stale.getByRole('alert')).toContainText('別のタブで保存内容が更新されました');
  const recovered = await nativeArtifact(stale);
  expect(recovered.versions).toEqual(original.versions);
  assertKpiContent(recovered.draft.content);
  expect(recovered.draft.content.observations).toContainEqual(
    expect.objectContaining({
      definitionId: 'margin',
      periodKey: '2026-06',
      series: 'target',
      datum: expect.objectContaining({ decimal: '0.13' }),
    }),
  );

  await stale.reload({ waitUntil: 'domcontentloaded' });
  await expect(staleGoal.locator('[data-series="目標"]')).toContainText('12%');
  expect((await nativeArtifact(stale)).versions).toEqual(winner.versions);
  await stale.close();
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
  const ledger = () => kpiStorage(page, { action: 'keys', key: 'ep-kpi-runs:v1:' });
  const publications = () => kpiStorage(page, { action: 'keys', key: 'ep-kpi-publication:v1:' });
  expect(await ledger()).toEqual([]);
  expect(await publications()).toEqual([]);

  await inspector.getByLabel('推定値の出版を許可').check();
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      if (typeof key === 'string' && key.startsWith('ep-kpi-publication:v1:')) {
        IDBObjectStore.prototype.put = put;
        throw new DOMException('Test: publication quota', 'QuotaExceededError');
      }
      return put.call(this, value, key);
    };
  });
  await publish.click();
  await expect(inspector.getByRole('alert')).toContainText('Test: publication quota');
  expect(await ledger()).toEqual([]);
  expect(await publications()).toEqual([]);

  await publish.click();
  await expect(inspector.getByText('固定結果を出版しました。')).toBeVisible();
  await expect(inspector.getByText('0.04 dimensionless', { exact: true })).toBeVisible();
  expect(await ledger()).toHaveLength(1);
  expect(await publications()).toHaveLength(1);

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

  // An existing Data bundle cannot be treated as a successful retry without its retained run.
  await setReadOnly(page, false);
  const [runKey] = (await ledger()) as string[];
  const savedPublications = await publications();
  await kpiStorage(page, { action: 'delete', key: runKey });
  await inspector.getByLabel('推定値の出版を許可').check();
  await publish.click();
  await expect(inspector.getByRole('alert')).toContainText('publication-run-unavailable');
  expect(await ledger()).toEqual([]);
  expect(await publications()).toEqual(savedPublications);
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
  const verification = await pauseVerificationAfterRead(page, key);
  const read = primary.getByRole('button', { name: '固定結果を開く' });
  await read.click();
  try {
    await verification.wait();
    await kpiStorage(tab, {
      action: 'put',
      key,
      value: JSON.stringify({ ...stored, dependencies: [] }),
    });
    await expect(primary.getByRole('alert')).toContainText('固定結果が変わりました');
  } finally {
    await verification.resume();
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

test('a retained run must still exist when the fixed result is returned', async ({
  page,
  context,
}) => {
  await page.goto('/');
  await create(page, 'kpi-tree');
  await save(page, 1);
  const inspector = page.getByRole('complementary', { name: '選択した指標' });
  await inspector.getByText('固定結果', { exact: true }).click();
  await inspector.getByRole('button', { name: 'Dataに出版' }).click();
  const result = inspector.getByText('0.05 dimensionless', { exact: true });
  await expect(result).toBeVisible();
  const [key] = (await kpiStorage(page, { action: 'keys', key: 'ep-kpi-runs:v1:' })) as string[];
  const original = (await kpiStorage(page, { action: 'get', key })) as string;
  const tab = await context.newPage();
  await tab.goto('/');

  const read = inspector.getByRole('button', { name: '固定結果を開く' });
  const verification = await pauseVerificationAfterRead(page, key);
  await read.click();
  try {
    await verification.wait();
    await kpiStorage(tab, { action: 'delete', key, notify: false });
  } finally {
    await verification.resume();
  }
  await expect(read).toBeEnabled();
  await expect(inspector.getByRole('alert')).toContainText('publication-source-unavailable');
  await expect(result).toHaveCount(0);

  await kpiStorage(tab, { action: 'put', key, value: original, notify: false });
  await read.click();
  await expect(result).toBeVisible();
  await kpiStorage(tab, { action: 'delete', key });
  await expect(inspector.getByRole('alert')).toContainText('固定結果が変わりました');
  await expect(result).toHaveCount(0);
  await tab.close();
});

test('a new publication cannot commit when its reused run disappears', async ({
  page,
  context,
}) => {
  await page.goto('/');
  await create(page, 'kpi-tree');
  await save(page, 1);
  const inspector = page.getByRole('complementary', { name: '選択した指標' });
  await inspector.getByText('固定結果', { exact: true }).click();
  await inspector.getByLabel('固定する系列').selectOption('forecast');
  const publish = inspector.getByRole('button', { name: 'Dataに出版' });
  const allowEstimates = inspector.getByLabel('推定値の出版を許可');
  const success = inspector.getByText('固定結果を出版しました。');
  const result = inspector.getByText('0.05 dimensionless', { exact: true });
  await expect(allowEstimates).not.toBeChecked();
  await publish.click();
  await expect(success).toBeVisible();
  await expect(result).toBeVisible();

  const publications = () => kpiStorage(page, { action: 'keys', key: 'ep-kpi-publication:v1:' });
  const [firstKey] = (await publications()) as string[];
  const first = JSON.parse((await kpiStorage(page, { action: 'get', key: firstKey })) as string);
  const { source, runId } = first.receipt;
  const nextId = await contentHash({ source, runId, allowEstimated: true });
  const nextKey = `ep-kpi-publication:v1:${nextId}`;
  const runKey = `ep-kpi-runs:v1:${source.artifactId}`;
  const savedLedger = (await kpiStorage(page, { action: 'get', key: runKey })) as string;
  const tab = await context.newPage();
  await tab.goto('/');

  await allowEstimates.check();
  const withoutInputs = JSON.stringify({ ...JSON.parse(savedLedger), inputsByHash: {} });
  for (const change of [{ action: 'delete' }, { action: 'put', value: withoutInputs }] as const) {
    const verification = await pauseVerificationAfterRead(page, nextKey);
    await publish.click();
    try {
      await verification.wait();
      await kpiStorage(tab, { ...change, key: runKey, notify: false });
    } finally {
      await verification.resume();
    }
    await expect(publish).toBeEnabled();
    expect(await publications()).toEqual([firstKey]);
    await expect(inspector.getByRole('alert')).toContainText('publication-source-unavailable');
    await expect(success).toHaveCount(0);
    await expect(result).toHaveCount(0);
    await kpiStorage(tab, { action: 'put', key: runKey, value: savedLedger, notify: false });
  }

  await publish.click();
  await expect(success).toBeVisible();
  await expect(result).toBeVisible();
  expect(await publications()).toHaveLength(2);
  const second = JSON.parse((await kpiStorage(page, { action: 'get', key: nextKey })) as string);
  expect(second.receipt.runId).toBe(runId);
  expect(await kpiStorage(page, { action: 'get', key: runKey })).toBe(savedLedger);
  await inspector.getByRole('button', { name: '固定結果を開く' }).click();
  await expect(inspector.getByText('固定結果を開きました。')).toBeVisible();
  await tab.close();
});
