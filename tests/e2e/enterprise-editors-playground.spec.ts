import { create, expect, nativeArtifact, save, test } from './fixtures';
import { contentHash, createArtifact } from '@editor-platform/artifact-core';
import type { Page } from '@playwright/test';
import {
  assertFinanceContent,
  prepareFinanceRun,
  selectFinancePublicationValues,
  subscriptionFinanceExample,
  type FinanceContent,
} from '@editor-platform/business-finance-core';
import {
  assertProcessContent,
  expenseProcessExample,
  prepareSavedProcessComparison,
} from '@editor-platform/business-process-core';

/** A displayed amount: the same digits with thousands separators. */
const grouped = (value: bigint) => String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

async function submitVersion(page: Page) {
  await page.getByRole('button', { name: 'Save version', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Save immutable version' })
    .getByRole('button', { name: 'この版を保存', exact: true })
    .click();
}

test('compares As-Is and To-Be, edits a shared workload and saves a fixed version', async ({
  page,
}, info) => {
  await page.goto('/');
  await create(page, 'business-process');
  const hours = page.getByTestId('process-saved-hours');
  const cases = page.getByRole('textbox', { name: '両案の対象件数' });
  await expect(hours).toHaveText('50 人時');
  await page.getByRole('combobox', { name: '表示する案', exact: true }).selectOption('to-be');
  await expect(
    page.getByRole('button', { name: 'Select node 領収書を確認する', exact: true }),
  ).toBeVisible();
  const task = page.getByRole('combobox', { name: '作業を選択', exact: true });
  await task.selectOption('to-be-check');
  const elapsed = page.getByRole('textbox', { name: '作業の経過分' });
  await elapsed.fill('8');
  await elapsed.press('Enter');
  await page.getByText('計算の根拠', { exact: true }).click();
  await expect(page.getByText('ケース経過時間の合計', { exact: false })).toContainText(
    '4,800 分（推定）',
  );
  await expect(hours).toHaveText('50 人時');

  // 経過分と人の実作業分は並んで出る（切り替えずに両方を見て直せる）
  const actual = page.getByRole('textbox', { name: '人の実作業分', exact: true });
  const avoidable = page.getByTestId('process-avoidable-cost');
  await expect(elapsed).toHaveValue('8');
  await expect(actual).toHaveValue('7');
  await actual.fill('-1');
  await task.selectOption('');
  await expect(page.getByRole('alert')).toContainText('分数は 0 以上の数で入力してください');
  await expect(task).toHaveValue('to-be-check');
  await expect(actual).toBeFocused();
  await expect(actual).toHaveValue('-1');
  await expect(hours).toHaveText('50 人時');
  await actual.press('Escape');

  await actual.fill('8');
  await actual.press('Enter');
  await expect(hours).toHaveText('40 人時（推定）');
  await expect(avoidable).toHaveText('120,000 円（推定）');
  await expect(page.getByText('人の実作業時間の合計')).toContainText(
    '改善案 600件 80 人時（推定）',
  );
  await expect(page.getByText('確認済みの回避単価')).toContainText('回避率 100%');
  await expect(page.getByText('追加運用費')).toContainText('初期投資 600,000 円（実績）');
  await page.getByText('追加運用費').scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('process-labor.png') });
  await page.getByRole('button', { name: 'Undo', exact: true }).first().click();
  await expect(hours).toHaveText('50 人時');
  await expect(actual).toHaveValue('7');
  await task.selectOption('');

  await cases.fill('-1');
  await cases.press('Enter');
  await expect(page.getByRole('alert')).toContainText('件数を整数で入力してください');
  await expect(hours).toHaveText('50 人時');
  await cases.press('Escape');

  await cases.fill('480');
  await page.getByRole('button', { name: '反映', exact: true }).click();
  await expect(hours).toHaveText('40 人時');
  await expect(page.getByTestId('process-avoidable-cost')).toHaveText('120,000 円（推定）');
  await page.getByRole('button', { name: 'Undo', exact: true }).first().click();
  await expect(hours).toHaveText('50 人時');
  await page.getByRole('button', { name: 'Redo', exact: true }).first().click();
  await expect(hours).toHaveText('40 人時');
  await save(page, 1);
  await page.reload();
  await expect(hours).toHaveText('40 人時');
  const record = await nativeArtifact(page);
  expect(record.versions).toHaveLength(1);
  expect(record.versions[0].content).toEqual(record.draft.content);
  await page.screenshot({ path: info.outputPath('process.png') });
});

test('captures pending labor time in a saved process version and recomputes from native JSON', async ({
  page,
}) => {
  await page.goto('/');
  await create(page, 'business-process');
  const variant = page.getByRole('combobox', { name: '表示する案', exact: true });
  const task = page.getByRole('combobox', { name: '作業を選択', exact: true });
  const actual = page.getByRole('textbox', { name: '人の実作業分', exact: true });
  const hours = page.getByTestId('process-saved-hours');
  const avoidable = page.getByTestId('process-avoidable-cost');
  await variant.selectOption('to-be');
  await task.selectOption('to-be-check');
  await actual.fill('8');
  await expect(hours).toHaveText('50 人時');

  await save(page, 1);
  await page.reload();
  await expect(hours).toHaveText('40 人時（推定）');
  await expect(avoidable).toHaveText('120,000 円（推定）');
  await variant.selectOption('to-be');
  await task.selectOption('to-be-check');
  await expect(actual).toHaveValue('8');

  const record = await nativeArtifact(page);
  expect(record.versions).toHaveLength(1);
  const version = record.versions[0];
  const content = version.content;
  assertProcessContent(content);
  const activity = content.variants
    .find((item) => item.id === 'to-be')
    ?.nodes.find((item) => item.id === 'to-be-check')?.activity;
  expect(
    activity?.resources.find((item) => item.resourceId === 'accounting')?.activeMinutes,
  ).toEqual({ state: 'estimated', decimal: '8' });
  expect(activity?.elapsedMinutes).toMatchObject({ state: 'observed', decimal: '7' });
  const { result } = await prepareSavedProcessComparison(
    record,
    version.versionId,
    content.comparisons[0].id,
  );
  expect(result.metrics).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ metricId: 'saved-labor-hours', state: 'estimated', decimal: '40' }),
      expect.objectContaining({
        metricId: 'avoidable-labor-cost',
        state: 'estimated',
        decimal: '120000',
      }),
    ]),
  );
});

test('inserts and removes a process task with its route links in one edit each', async ({
  page,
}, info) => {
  await page.goto('/');
  await create(page, 'business-process');
  await page.getByRole('combobox', { name: '表示する案', exact: true }).selectOption('to-be');
  await page.getByText('業務フローの構造を編集', { exact: true }).click();
  await page
    .getByRole('combobox', { name: '挿入先の接続', exact: true })
    .selectOption('to-be-enter');
  await page.getByRole('textbox', { name: '挿入する作業名', exact: true }).fill('領収書を分類');
  await page.getByRole('button', { name: '作業を挿入', exact: true }).click();
  const inserted = page.getByRole('button', { name: 'Select node 領収書を分類', exact: true });
  await expect(inserted).toBeVisible();
  const hours = page.getByTestId('process-saved-hours');
  await expect(hours).toHaveText('未入力');
  await page.screenshot({ path: info.outputPath('process-insert-task.png') });
  const { draft } = await nativeArtifact(page);
  assertProcessContent(draft.content);
  const alternative = draft.content.variants.find((variant) => variant.id === 'to-be')!;
  const task = alternative.nodes.find((node) => node.title === '領収書を分類')!;
  expect(task.laneId).toBe('to-be-accounting');
  expect(alternative.routes[0].steps).toEqual([
    { edgeId: `${task.id}-in` },
    { edgeId: `${task.id}-out` },
    { edgeId: 'to-be-exit' },
  ]);
  expect(draft.content.retiredIds).toContain('to-be-enter');
  const remove = page.getByRole('button', { name: '選択した作業を削除', exact: true });
  const elapsed = page.getByRole('textbox', { name: '作業の経過分', exact: true });
  await elapsed.fill('8');
  await remove.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert')).toContainText('編集中の入力');
  await expect(elapsed).toBeFocused();
  await expect(elapsed).toHaveValue('8');
  await expect(inserted).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(elapsed).toHaveValue('');
  await remove.click();
  await expect(inserted).toHaveCount(0);
  await expect(hours).toHaveText('50 人時');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(inserted).toBeVisible();
  await expect(hours).toHaveText('未入力');
});

test('hands an inserted process task to AI and shows who does it on the diagram', async ({
  page,
}, info) => {
  await page.goto('/');
  await create(page, 'business-process');
  await page.getByRole('combobox', { name: '表示する案', exact: true }).selectOption('to-be');
  await page.getByText('業務フローの構造を編集', { exact: true }).click();
  await page
    .getByRole('combobox', { name: '挿入先の接続', exact: true })
    .selectOption('to-be-enter');
  await page.getByRole('textbox', { name: '挿入する作業名', exact: true }).fill('AI が読み取る');
  await page.getByRole('button', { name: '作業を挿入', exact: true }).click();
  const inserted = page.getByRole('button', { name: 'Select node AI が読み取る', exact: true });
  await expect(inserted).toContainText('人 ・');
  const actor = page.getByRole('combobox', { name: '担い手', exact: true });
  await expect(actor).toHaveValue('human');
  await actor.selectOption('ai');
  await expect(inserted).toContainText('AI ・');
  await expect(inserted).toContainText('人の作業 0分');
  // AI alone takes no people's minutes, so the saved hours are calculable again
  await expect(page.getByTestId('process-saved-hours')).toHaveText('50 人時');
  await page.screenshot({ path: info.outputPath('process-task-actor.png') });
  const { draft } = await nativeArtifact(page);
  assertProcessContent(draft.content);
  const task = draft.content.variants
    .find((variant) => variant.id === 'to-be')!
    .nodes.find((node) => node.title === 'AI が読み取る')!;
  expect(task.activity!.resources.map((resource) => resource.kind)).toEqual(['ai']);
  await actor.selectOption('mixed');
  await expect(inserted).toContainText('人＋AI ・');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(inserted).toContainText('AI ・');
});

test('a task moved to the AI lane is done by AI without choosing it again', async ({ page }) => {
  await page.goto('/');
  await create(page, 'business-process');
  await page.getByRole('combobox', { name: '表示する案', exact: true }).selectOption('to-be');
  await page.getByText('業務フローの構造を編集', { exact: true }).click();
  await page.getByText('担当レーンを追加', { exact: true }).click();
  await page.getByRole('textbox', { name: '担当レーン名', exact: true }).fill('AI');
  await page.getByRole('button', { name: 'レーンを追加', exact: true }).click();
  await page
    .getByRole('combobox', { name: '挿入先の接続', exact: true })
    .selectOption('to-be-enter');
  await page.getByRole('textbox', { name: '挿入する作業名', exact: true }).fill('AI が読み取る');
  await page.getByRole('button', { name: '作業を挿入', exact: true }).click();
  const inserted = page.getByRole('button', { name: 'Select node AI が読み取る', exact: true });
  const actor = page.getByRole('combobox', { name: '担い手', exact: true });
  await expect(actor).toHaveValue('human');
  await page
    .getByRole('combobox', { name: '選択した要素の担当レーン', exact: true })
    .selectOption({ label: 'AI' });
  await expect(actor).toHaveValue('ai');
  await expect(inserted).toContainText('AI ・');
  // 経過分と人の実作業分を並べて一度に反映する（AI だけの作業には人の欄が無い）
  await expect(page.getByRole('textbox', { name: '人の実作業分', exact: true })).toHaveCount(0);
  const elapsed = page.getByRole('textbox', { name: '作業の経過分', exact: true });
  await elapsed.fill('1');
  await page
    .getByRole('form', { name: '作業の時間' })
    .getByRole('button', { name: '反映', exact: true })
    .click();
  await expect(inserted).toContainText('経過 1分');
  await expect(page.getByTestId('process-saved-hours')).toHaveText(/^50 人時/);
  // 人の作業を AI のレーンへ動かしても、決めてある担い手は変わらない
  await page.getByRole('combobox', { name: '作業を選択', exact: true }).selectOption('to-be-check');
  // 前後の空白だけの直しは変更なしとして欄を戻し、そのあとの構造の編集を止めない
  const before = await elapsed.inputValue();
  await elapsed.fill(` ${before} `);
  await page
    .getByRole('form', { name: '作業の時間' })
    .getByRole('button', { name: '反映', exact: true })
    .click();
  await expect(elapsed).toHaveValue(before);
  const lane = page.getByRole('combobox', { name: '選択した要素の担当レーン', exact: true });
  await lane.selectOption({ label: 'AI' });
  await expect(lane).toHaveValue(
    (await lane.locator('option', { hasText: /^AI$/ }).getAttribute('value')) ?? '',
  );
  await expect(actor).toHaveValue('human');
});

test('allocates an optional process path and saves its deterministic comparison', async ({
  page,
}, info) => {
  await page.goto('/');
  await create(page, 'business-process');
  await page.getByRole('combobox', { name: '表示する案', exact: true }).selectOption('to-be');
  await page.getByText('業務フローの構造を編集', { exact: true }).click();
  await page
    .getByRole('combobox', { name: '挿入先の接続', exact: true })
    .selectOption('to-be-enter');
  await page.getByText('判断による分岐を追加', { exact: true }).click();
  await page.getByRole('textbox', { name: '追加経路の作業名' }).fill('要確認の領収書を照合');
  const cases = page.getByRole('textbox', { name: '追加経路の件数' });
  const submit = page.getByRole('button', { name: '分岐を追加', exact: true });
  const decision = page.getByRole('button', { name: 'Select node 追加作業が必要か', exact: true });
  const hours = page.getByTestId('process-saved-hours');
  await cases.fill('601');
  await submit.click();
  await expect(page.getByRole('alert')).toContainText('分岐元の件数以内');
  await expect(decision).toHaveCount(0);
  await expect(hours).toHaveText('50 人時');

  await cases.fill('150');
  await submit.click();
  await expect(decision).toBeVisible();
  await expect(hours).toHaveText('未入力');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(decision).toHaveCount(0);
  await expect(hours).toHaveText('50 人時');
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(decision).toBeVisible();
  await page.getByRole('button', { name: 'Select node 要確認の領収書を照合', exact: true }).click();
  const actual = page.getByRole('textbox', { name: '人の実作業分', exact: true });
  await actual.fill('2');
  await actual.press('Enter');
  await expect(hours).toHaveText('45 人時（推定）');
  await expect(page.getByTestId('process-avoidable-cost')).toHaveText('135,000 円（推定）');
  await page.screenshot({ path: info.outputPath('process-decision.png') });
  await save(page, 1);
  await page.reload();
  await expect(hours).toHaveText('45 人時（推定）');
  const record = await nativeArtifact(page);
  const version = record.versions[0];
  const content = version.content;
  assertProcessContent(content);
  const comparison = content.comparisons[0];
  const [bypass, alternative] = comparison.inputs.candidate.counts;
  expect(bypass).toEqual({ routeId: 'to-be-route', cases: 450 });
  expect(alternative.cases).toBe(150);
  expect(comparison.inputs.candidate.totalCases).toBe(600);
  const { result } = await prepareSavedProcessComparison(record, version.versionId, comparison.id);
  expect(result.metrics).toContainEqual({
    metricId: 'saved-labor-hours',
    state: 'estimated',
    unit: 'person-hour',
    decimal: '45',
  });

  await page.getByRole('combobox', { name: '表示する案', exact: true }).selectOption('to-be');
  await page.getByText('経路の件数配分', { exact: true }).click();
  await page.getByTestId('process-route-allocation-to-be-route').fill('300');
  await page.getByRole('button', { name: '件数配分を確定' }).click();
  await expect(page.getByRole('alert')).toContainText('合計 600 件');
  await expect(hours).toHaveText('45 人時（推定）');
  await page.getByTestId(`process-route-allocation-${alternative.routeId}`).fill('300');
  await submitVersion(page);
  await expect(
    page.getByRole('alert').filter({ hasText: '経路の件数配分: 変更を確定するか' }),
  ).toBeVisible();
  await expect(page.getByTestId('process-route-allocation-to-be-route')).toHaveValue('300');
  await expect(page.getByTestId(`process-route-allocation-${alternative.routeId}`)).toHaveValue(
    '300',
  );
  await expect(hours).toHaveText('45 人時（推定）');
  await page.getByRole('button', { name: '件数配分を確定' }).click();
  await expect(hours).toHaveText('40 人時（推定）');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(hours).toHaveText('45 人時（推定）');
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await save(page, 2);
  const saved = (await nativeArtifact(page)).versions[1].content;
  assertProcessContent(saved);
  expect(saved.comparisons[0].inputs.candidate.counts.map(({ cases }) => cases)).toEqual([
    300, 300,
  ]);
});

test('expresses break-even in the model quantity unit when its unit prices use different rates', async ({
  page,
}) => {
  const model = subscriptionFinanceExample();
  model.drivers.find(({ id }) => id === 'quantity')!.unit = 'hour';
  model.drivers.find(({ id }) => id === 'price')!.unit = 'currency:JPY:0/hour';
  const variable = model.drivers.find(({ id }) => id === 'unit-cost')!;
  variable.unit = 'currency:JPY:0/minute';
  variable.inputs[0].value = { state: 'confirmed', decimal: '10' };
  await page.goto('/');
  const artifact = createArtifact('business-finance', '時間で計画する事業', model);
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles({
      name: 'finance-hours.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ ...artifact, annotations: [] })),
    });
  await expect(page.getByTestId('finance-profit')).toHaveText('140,000 円');
  await expect(page.getByText('68.18181818 時間', { exact: true })).toBeVisible();
  await expect(page.getByText(/損益分岐の契約数/)).toHaveCount(0);
});

test('the displayed whole-contract break-even agrees with rounded monthly profit', async ({
  page,
}) => {
  const model = subscriptionFinanceExample();
  for (const [id, decimal] of Object.entries({
    price: '1.4',
    'unit-cost': '0.6',
    fixed: '0.8',
    quantity: '1',
  })) {
    model.drivers.find((driver) => driver.id === id)!.inputs[0].value = {
      state: 'confirmed',
      decimal,
    };
  }
  await page.goto('/');
  const artifact = createArtifact('business-finance', '端数を含む契約モデル', model);
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles({
      name: 'finance-rounded-break-even.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(artifact)),
    });
  const profit = page.getByTestId('finance-profit');
  await expect(profit).toHaveText('-1 円');
  const count = page.getByText('損益分岐の契約数').locator('..').locator('dd');
  await expect(count).toHaveText('2 件');
  const contracts = page.getByRole('textbox', { name: '契約数', exact: true });
  await contracts.fill((await count.innerText()).split(' ')[0]);
  await contracts.press('Enter');
  await expect(profit).toHaveText('1（推定） 円');
});

test('finds break-even for a compound rate whose amount converts only at some counts', async ({
  page,
}) => {
  const model = subscriptionFinanceExample();
  model.drivers.find(({ id }) => id === 'price')!.unit = 'currency:JPY:0/count*minute/hour';
  for (const [id, decimal] of Object.entries({
    price: '100',
    'unit-cost': '0',
    fixed: '5',
    quantity: '1',
  })) {
    model.drivers.find((driver) => driver.id === id)!.inputs[0].value = {
      state: 'confirmed',
      decimal,
    };
  }
  await page.goto('/');
  const artifact = createArtifact('business-finance', '複合単位の契約モデル', model);
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles({
      name: 'finance-compound-rate.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(artifact)),
    });
  const profit = page.getByTestId('finance-profit');
  await expect(profit).toHaveText('計算不可（explicit-rounding-required） 円');
  const count = page.getByText('損益分岐の契約数').locator('..').locator('dd');
  await expect(count).toHaveText('3 件');
  const contracts = page.getByRole('textbox', { name: '契約数', exact: true });
  await contracts.fill((await count.innerText()).split(' ')[0]);
  await contracts.press('Enter');
  await expect(profit).toHaveText('0（推定） 円');
});

test('can enter the first bookable break-even count after an overflowing count', async ({
  page,
}) => {
  const model = subscriptionFinanceExample();
  for (const [id, decimal] of Object.entries({
    price: `${3n * 10n ** 32n}.1`,
    'unit-cost': '0',
    fixed: String(10n ** 33n),
    quantity: '4',
  })) {
    model.drivers.find((driver) => driver.id === id)!.inputs[0].value = {
      state: 'confirmed',
      decimal,
    };
  }
  await page.goto('/');
  const artifact = createArtifact('business-finance', '金額上限付近の契約モデル', model);
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles({
      name: 'finance-break-even-at-amount-limit.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(artifact)),
    });
  const profit = page.getByTestId('finance-profit');
  await expect(profit).toHaveText('計算不可（numeric-overflow） 円');
  const count = page.getByText('損益分岐の契約数').locator('..').locator('dd');
  await expect(count).toHaveText('10 件');
  const contracts = page.getByRole('textbox', { name: '契約数', exact: true });
  await contracts.fill((await count.innerText()).split(' ')[0]);
  await contracts.press('Enter');
  await expect(profit).toHaveText(`${grouped(2n * 10n ** 33n + 1n)}（推定） 円`);
});

test('does not show a break-even quantity whose operating profit overflows', async ({ page }) => {
  const model = subscriptionFinanceExample();
  model.money = { currency: 'USD', minorScale: 2, rounding: 'half-even' };
  for (const series of [...model.drivers, ...model.formulas])
    series.unit = series.unit.replace('currency:JPY:0', 'currency:USD:2');
  for (const [id, decimal] of Object.entries({
    price: String(2n * 10n ** 33n),
    'unit-cost': '0.25',
    fixed: '0.5',
    quantity: '1',
  })) {
    model.drivers.find((driver) => driver.id === id)!.inputs[0].value = {
      state: 'confirmed',
      decimal,
    };
  }
  await page.goto('/');
  const artifact = createArtifact('business-finance', '営業利益の桁数境界', model);
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles({
      name: 'finance-break-even-profit-limit.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(artifact)),
    });
  const profit = page.getByTestId('finance-profit');
  await expect(profit).toHaveText('計算不可（numeric-overflow） USD');
  const count = page.getByText('損益分岐の契約数').locator('..').locator('dd');
  await expect(count).toHaveText('2 件');
  const contracts = page.getByRole('textbox', { name: '契約数', exact: true });
  await contracts.fill((await count.innerText()).split(' ')[0]);
  await contracts.press('Enter');
  await expect(profit).toHaveText(`${grouped(4n * 10n ** 33n - 1n)}（推定） USD`);
});

test('keeps an unfinished formula when saving or switching, then saves the explicit change', async ({
  page,
}) => {
  await page.goto('/');
  await create(page, 'business-finance');
  await save(page, 1);
  await page.getByText('計算式と参照する前提', { exact: true }).click();
  const formula = page.getByRole('textbox', { name: '式の構造（JSON）' });
  const picker = page.getByRole('combobox', { name: '計算項目' });
  const original = await formula.inputValue();
  const addition = {
    op: 'add',
    left: JSON.parse(original),
    right: { op: 'literal', type: { kind: 'decimal', unit: 'currency:JPY:0' }, value: '1000' },
  };
  const edited = JSON.stringify(addition);
  await formula.fill(edited);
  await submitVersion(page);
  await expect(page.getByRole('alert')).toContainText('計算式: 変更を確定するか');
  await expect(formula).toHaveValue(edited);
  await expect(page.getByTestId('finance-profit')).toHaveText('100,000 円');
  await picker.selectOption('variable');
  await expect(picker).toHaveValue('sales');
  await expect(formula).toBeFocused();
  await expect(formula).toHaveValue(edited);
  await formula.press('Escape');
  await expect(formula).toHaveValue(original);
  await picker.selectOption('variable');
  await picker.selectOption('sales');
  await formula.fill(edited);
  await page.getByRole('button', { name: '計算式を確定' }).click();
  await expect(page.getByTestId('finance-profit')).toHaveText('101,000 円');
  await save(page, 2);
  await page.reload();
  await expect(page.getByTestId('finance-profit')).toHaveText('101,000 円');
  const saved = (await nativeArtifact(page)).versions[1].content;
  assertFinanceContent(saved);
  expect(saved.formulas.find(({ id }) => id === 'sales')?.expression).toEqual(addition);
});

test('copies a scenario, previews sensitivity, and applies a proposal with native history', async ({
  page,
}, info) => {
  await page.goto('/');
  await create(page, 'business-finance');
  const scenario = page.getByRole('combobox', { name: 'シナリオ', exact: true });
  const profit = page.getByTestId('finance-profit');
  await scenario.selectOption('optimistic');
  await page.getByText('シナリオを管理', { exact: true }).click();
  await page.getByRole('textbox', { name: '新しいシナリオID' }).fill('growth');
  await page.getByRole('button', { name: '現在のシナリオから作成' }).click();
  await expect(scenario).toHaveValue('growth');
  await expect(profit).toHaveText('180,000 円');
  await page.getByText('感度分析', { exact: true }).click();
  await page.getByRole('textbox', { name: '試算の下限' }).fill('80');
  await page.getByRole('textbox', { name: '試算の上限' }).fill('120');
  await page.getByRole('button', { name: '5通りを試算' }).click();
  const slider = page.getByRole('slider', { name: '試算値を選択' });
  await expect(slider).toHaveAttribute('aria-valuetext', '100 件');
  await slider.press('Home');
  await expect(slider).toHaveAttribute('aria-valuetext', '80 件');
  await expect(
    page.getByText('試算値 80 件 · 営業利益 20,000（推定）', { exact: false }),
  ).toBeVisible();
  await expect(profit).toHaveText('180,000 円');
  await page.screenshot({ path: info.outputPath('finance-sensitivity.png') });
  await page.getByRole('button', { name: '選択した試算値を前提に反映' }).click();
  await expect(profit).toHaveText('20,000（推定） 円');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(profit).toHaveText('180,000 円');
  await page.getByRole('combobox', { name: '表の集計単位' }).selectOption('year');
  await expect(page.getByRole('table', { name: '年次損益と資金繰り（円）' })).toContainText(
    '一部期間',
  );
  await page.getByText('計算式と参照する前提', { exact: true }).click();
  await expect(page.getByRole('textbox', { name: '式の構造（JSON）' })).toHaveValue(/multiply/);
  await save(page, 1);
  await scenario.selectOption('');
  await page.getByRole('button', { name: 'More artifact actions', exact: true }).click();
  await page.getByRole('button', { name: 'External proposal demo', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'External proposal preview' });
  await expect(dialog.getByRole('region', { name: 'Proposed changes' })).toContainText('quantity');
  await dialog.getByRole('button', { name: 'Apply proposal', exact: true }).click();
  await expect(profit).toHaveText('140,000（推定） 円');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(profit).toHaveText('100,000 円');
});

test('preserves imported route counts whose IDs are JavaScript property names', async ({
  page,
}) => {
  const model = expenseProcessExample();
  const variant = model.variants[1];
  variant.routes[0].id = 'constructor';
  variant.edges.push(
    { id: 'automatic', from: 'to-be-start', to: 'to-be-end', kind: 'normal' },
    { id: 'exceptional', from: 'to-be-start', to: 'to-be-end', kind: 'exception' },
  );
  variant.routes.push(
    { id: 'toString', steps: [{ edgeId: 'automatic' }] },
    { id: 'other-route', steps: [{ edgeId: 'exceptional' }] },
  );
  model.comparisons[0].inputs.candidate.counts = [
    { routeId: 'constructor', cases: 450 },
    { routeId: 'toString', cases: 100 },
    { routeId: 'other-route', cases: 50 },
  ];
  await page.goto('/');
  await page.getByLabel('Import artifact', { exact: true }).setInputFiles({
    name: 'process.json',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        ...createArtifact('business-process', '経路IDの検証', model),
        annotations: [],
      }),
    ),
  });
  await page.getByRole('combobox', { name: '表示する案', exact: true }).selectOption('to-be');
  await page.getByText('経路の件数配分', { exact: true }).click();
  await expect(page.getByTestId('process-route-allocation-constructor')).toHaveValue('450');
  await expect(page.getByTestId('process-route-allocation-toString')).toHaveValue('100');
  await page.getByTestId('process-route-allocation-toString').fill('75');
  await page.getByTestId('process-route-allocation-other-route').fill('75');
  await page.getByRole('button', { name: '件数配分を確定' }).click();
  await save(page, 1);
  const content = (await nativeArtifact(page)).versions[0].content;
  assertProcessContent(content);
  expect(content.comparisons[0].inputs.candidate.counts).toEqual([
    { routeId: 'constructor', cases: 450 },
    { routeId: 'toString', cases: 75 },
    { routeId: 'other-route', cases: 75 },
  ]);
});

test('forecasts investment from an explicitly selected saved process comparison', async ({
  page,
}) => {
  await page.goto('/');
  await create(page, 'business-process');
  await save(page, 1);
  const cases = page.getByRole('textbox', { name: '両案の対象件数' });
  await cases.fill('480');
  await cases.press('Enter');
  await save(page, 2);
  await create(page, 'business-finance');
  await page.getByText('業務改善の投資対効果を試算', { exact: true }).click();
  await page
    .getByRole('combobox', { name: '業務プロセス', exact: true })
    .selectOption({ index: 1 });
  const version = page.getByRole('combobox', { name: '引用元の保存版' });
  const comparison = page.getByRole('combobox', { name: '引用する比較' });
  const forecast = page.getByRole('button', { name: '保存版から試算' });
  const result = page.getByRole('region', { name: '業務改善の投資試算結果' });
  await version.selectOption({ index: 1 });
  await comparison.selectOption({ index: 1 });
  await forecast.click();
  await expect(page.getByRole('alert')).toContainText('推定値を使う場合は許可');
  await page.getByRole('checkbox', { name: '推定値の使用を許可' }).check();
  await forecast.click();
  await expect(result).toContainText('12か月のROI 200% · 回収期間 4か月');
  await expect(result).toContainText('引用元に新しい保存版があります');
  await version.selectOption({ index: 2 });
  await comparison.selectOption({ index: 1 });
  await expect(result).toContainText('12か月のROI 200%');
  await forecast.click();
  await expect(result).toContainText('12か月のROI 140% · 回収期間 5か月');
  await expect(result.getByText('600000', { exact: true })).toHaveCount(1);
});

test('edits scenario assumptions independently and preserves the saved finance model', async ({
  page,
}, info) => {
  await page.goto('/');
  await create(page, 'business-finance');
  const profit = page.getByTestId('finance-profit');
  const scenario = page.getByRole('combobox', { name: 'シナリオ', exact: true });
  const contracts = page.getByRole('textbox', { name: '契約数' });
  await expect(profit).toHaveText('100,000 円');
  await expect(page.getByText('単位 件。適用範囲 計画の全期間')).toBeVisible();
  await expect(page.getByText('2026-06は資金不足です。')).toBeVisible();
  await contracts.fill('1.5');
  await scenario.selectOption('optimistic');
  await expect(scenario).toHaveValue('');
  await expect(page.getByRole('alert')).toContainText('契約数は0以上の整数');
  await expect(contracts).toBeFocused();
  await expect(contracts).toHaveValue('1.5');
  await contracts.press('Escape');

  const driver = page.getByRole('combobox', { name: '前提項目', exact: true });
  await driver.selectOption('price');
  await expect(page.getByText('単位 円/件。適用範囲 計画の全期間')).toBeVisible();
  const price = page.getByRole('textbox', { name: '契約単価', exact: true });
  await price.fill('-1');
  await price.press('Enter');
  await expect(page.getByRole('alert')).toContainText('単価と費用は0以上');
  await expect(profit).toHaveText('100,000 円');
  await price.press('Escape');
  await driver.selectOption('quantity');

  await scenario.selectOption('optimistic');
  await expect(profit).toHaveText('180,000 円');
  await contracts.fill('80');
  await contracts.press('Enter');
  await expect(profit).toHaveText('20,000（推定） 円');
  await scenario.selectOption('');
  await expect(profit).toHaveText('100,000 円');
  await save(page, 1);
  await page.reload();
  await scenario.selectOption('optimistic');
  await expect(profit).toHaveText('20,000（推定） 円');
  await page.getByRole('button', { name: 'More artifact actions', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Open collaboratively', exact: true })).toHaveCount(
    0,
  );
  await page.getByRole('checkbox', { name: 'Read only', exact: true }).check();
  await page.keyboard.press('Escape');
  await expect(contracts).toBeDisabled();
  await page.screenshot({ path: info.outputPath('finance.png') });
});

test('keeps finance input provenance and publication approval tied to the saved value', async ({
  page,
}) => {
  const model = subscriptionFinanceExample();
  const baseQuantity = model.drivers.find((driver) => driver.id === 'quantity')!.inputs[0];
  baseQuantity.value = { state: 'observed', decimal: '100', evidence: '6月の契約台帳' };
  const [optimistic, pessimistic] = model.scenarios;
  optimistic.overrides[0].value = {
    state: 'estimated',
    decimal: '120',
    evidence: '販促計画の見積書',
  };
  pessimistic.overrides = [];
  const fixture = createArtifact('business-finance', '根拠付き契約数', model);
  await page.goto('/');
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles({
      name: 'finance-estimates.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ ...fixture, annotations: [] })),
    });

  const scenario = page.getByRole('combobox', { name: 'シナリオ', exact: true });
  const contracts = page.getByRole('textbox', { name: '契約数', exact: true });
  const profit = page.getByTestId('finance-profit');
  const undo = page.getByRole('button', { name: 'Undo', exact: true });
  await scenario.selectOption('optimistic');
  await expect(page.getByText('前提の状態 推定')).toBeVisible();
  await expect(page.getByText('根拠 販促計画の見積書')).toBeVisible();
  await contracts.fill('120 ');
  await contracts.press('Enter');
  await expect(contracts).toHaveValue('120');
  await expect(page.getByText('根拠 販促計画の見積書')).toBeVisible();
  await expect(undo).toBeDisabled();

  await contracts.fill('121');
  await contracts.press('Enter');
  await expect(profit).toHaveText('184,000（推定） 円');
  await expect(page.getByText('根拠 販促計画の見積書')).toHaveCount(0);
  await undo.click();
  await expect(page.getByText('根拠 販促計画の見積書')).toBeVisible();
  await page.getByRole('button', { name: 'Redo', exact: true }).click();

  await scenario.selectOption('pessimistic');
  await expect(page.getByText('基準から継承')).toBeVisible();
  await expect(page.getByText('前提の状態 実績')).toBeVisible();
  await contracts.fill('100 ');
  await contracts.press('Enter');
  await expect(page.getByText('基準から継承')).toBeVisible();
  await contracts.fill('110');
  await contracts.press('Enter');
  await expect(page.getByText('このシナリオの前提')).toBeVisible();
  await expect(profit).toHaveText('140,000（推定） 円');
  await scenario.selectOption('');
  await expect(page.getByText('根拠 6月の契約台帳')).toBeVisible();
  await expect(profit).toHaveText('100,000 円');

  await save(page, 1);
  await page.reload();
  await scenario.selectOption('optimistic');
  await expect(profit).toHaveText('184,000（推定） 円');
  await expect(page.getByText('前提の状態 推定')).toBeVisible();
  const exported = await nativeArtifact(page);
  const persisted = exported.versions[0].content as FinanceContent;
  expect(persisted.drivers.find((driver) => driver.id === 'quantity')?.inputs[0]).toEqual(
    baseQuantity,
  );
  expect(persisted.scenarios.map((item) => item.overrides[0]?.value)).toEqual([
    { state: 'estimated', decimal: '121' },
    { state: 'estimated', decimal: '110' },
  ]);
  const target = [{ periodKey: '2026-06', metricId: 'operatingProfit' }] as const;
  const run = await prepareFinanceRun(persisted, 'optimistic');
  await expect(selectFinancePublicationValues(run, target)).rejects.toThrow(
    'estimate-approval-required',
  );
  const approved = await selectFinancePublicationValues(run, target, { allowEstimated: true });
  expect(approved.values[0].value).toEqual({ state: 'estimated', decimal: '184000' });
});

test('aligns finance summary and monthly input with the selected period', async ({
  page,
}, info) => {
  const model = subscriptionFinanceExample();
  model.id = 'monthly-finance-example';
  const quantity = model.drivers.find((driver) => driver.id === 'quantity')!;
  quantity.kind = 'monthly';
  quantity.inputs = [
    { periodKey: '2026-06', value: { state: 'confirmed', decimal: '100' } },
    { periodKey: '2026-07', value: { state: 'confirmed', decimal: '50' } },
    { periodKey: '2026-08', value: { state: 'confirmed', decimal: '80' } },
  ];
  model.scenarios = [];
  const fixture = createArtifact('business-finance', '月別契約数', model);
  await page.goto('/');
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles({
      name: 'monthly-finance.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ ...fixture, annotations: [] })),
    });
  const month = page.getByRole('combobox', { name: '対象月', exact: true });
  const quantityField = page.getByRole('textbox', { name: '契約数', exact: true });
  const profit = page.getByTestId('finance-profit');
  await expect(profit).toHaveText('100,000 円');
  await month.selectOption('2026-07');
  await expect(quantityField).toHaveValue('50');
  await expect(page.getByText('単位 件。適用範囲 2026-07')).toBeVisible();
  await expect(page.getByText('2026-07 営業利益')).toBeVisible();
  await expect(profit).toHaveText('-100,000 円');
  await quantityField.fill('25');
  await quantityField.press('Enter');
  await expect(profit).toHaveText('-200,000（推定） 円');
  await page.screenshot({ path: info.outputPath('finance-month.png') });
  await month.selectOption('2026-06');
  await expect(profit).toHaveText('100,000 円');
  await page.getByRole('combobox', { name: '前提項目', exact: true }).selectOption('opening');
  const opening = page.getByRole('textbox', { name: '開始時資金', exact: true });
  await opening.fill('-1000');
  await opening.press('Enter');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByTestId('finance-cash')).toHaveText('-601,000（推定） 円');

  await save(page, 1);
  await page.reload();
  await expect(profit).toHaveText('100,000 円');
  await month.selectOption('2026-07');
  await expect(quantityField).toHaveValue('25');
  await expect(profit).toHaveText('-200,000（推定） 円');
  const record = await nativeArtifact(page);
  expect(record.versions).toHaveLength(1);
  const version = record.versions[0];
  const content = version.content;
  assertFinanceContent(content);
  expect(await contentHash(content)).toBe(version.contentHash);
  expect(content.drivers.find((driver) => driver.id === 'quantity')?.inputs).toEqual([
    quantity.inputs[0],
    { periodKey: '2026-07', value: { state: 'estimated', decimal: '25' } },
    quantity.inputs[2],
  ]);
  const run = await prepareFinanceRun(content);
  const profits = new Map(run.values.months.map((row) => [row.periodKey, row.operatingProfit]));
  expect(profits.get('2026-06')).toEqual({ state: 'known', decimal: '100000' });
  expect(profits.get('2026-07')).toEqual({ state: 'estimated', decimal: '-200000' });
});

test('compares the same month across scenarios and updates after an override', async ({
  page,
}, info) => {
  await page.goto('/');
  await create(page, 'business-finance');
  await page.getByText('シナリオを比較', { exact: true }).click();
  const table = page.getByRole('table', { name: '2026-06 のシナリオ比較（円）' });
  const baseline = table
    .getByRole('row')
    .filter({ has: page.getByRole('rowheader', { name: '基準', exact: true }) });
  const optimistic = table
    .getByRole('row')
    .filter({ has: page.getByRole('rowheader', { name: '楽観', exact: true }) });
  await expect(baseline.getByRole('cell', { name: '100,000', exact: true })).toBeVisible();
  await expect(optimistic.getByRole('cell', { name: '180,000', exact: true })).toBeVisible();
  await expect(table.getByRole('rowheader', { name: '悲観', exact: true })).toBeVisible();
  await expect(baseline.getByRole('cell', { name: /資金不足/ })).toBeVisible();

  await page.getByRole('combobox', { name: 'シナリオ', exact: true }).selectOption('optimistic');
  const quantity = page.getByRole('textbox', { name: '契約数', exact: true });
  await quantity.fill('80');
  await quantity.press('Enter');
  await expect(optimistic.getByRole('cell', { name: '20,000（推定）', exact: true })).toBeVisible();
  await expect(baseline.getByRole('cell', { name: '100,000', exact: true })).toBeVisible();
  await expect(optimistic.getByRole('cell', { name: /-80,000.*資金不足/ })).toBeVisible();
  await page.getByRole('combobox', { name: '対象月', exact: true }).selectOption('2026-07');
  const julyTable = page.getByRole('table', { name: '2026-07 のシナリオ比較（円）' });
  await expect(table).toHaveCount(0);
  const optimisticJuly = julyTable
    .getByRole('row')
    .filter({ has: page.getByRole('rowheader', { name: '楽観', exact: true }) });
  await expect(optimisticJuly.getByRole('cell', { name: /-60,000.*資金不足/ })).toBeVisible();
  await page.screenshot({ path: info.outputPath('finance-scenario-comparison.png') });

  const inherit = page.getByRole('button', { name: 'この前提を基準に戻す', exact: true });
  await quantity.fill('81');
  await quantity.press('Tab');
  await page.keyboard.press('Tab');
  await expect(inherit).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert')).toContainText('編集中の入力');
  await expect(quantity).toBeFocused();
  await expect(quantity).toHaveValue('81');
  await page.keyboard.press('Escape');
  await expect(quantity).toHaveValue('80');
  await inherit.click();
  await expect(page.getByText('基準から継承')).toBeVisible();
  await expect(quantity).toHaveValue('100');
  await expect(optimisticJuly.getByRole('cell', { name: '100,000', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(quantity).toHaveValue('80');
  await expect(
    optimisticJuly.getByRole('cell', { name: '20,000（推定）', exact: true }),
  ).toBeVisible();
});

test('preserves composing or invalid numeric input when switching enterprise artifacts', async ({
  page,
}) => {
  await page.goto('/');
  await create(page, 'business-finance');
  await create(page, 'business-process');
  await page.getByRole('button', { name: 'Toggle library', exact: true }).click();
  const finance = page.getByRole('button', { name: /サブスク事業の収支計画/ });
  const process = page.getByRole('button', { name: /経費精算の業務改善/ });
  const cases = page.getByRole('textbox', { name: '両案の対象件数' });
  await cases.dispatchEvent('compositionstart');
  await cases.fill('480');
  await cases.press('Enter');
  await expect(page.getByTestId('process-saved-hours')).toHaveText('50 人時');
  await finance.click();
  await expect(cases).toHaveValue('480');
  await expect(page.getByRole('alert')).toContainText('入力変換を確定');
  await cases.dispatchEvent('compositionend');
  await finance.click();
  const quantity = page.getByRole('textbox', { name: '契約数', exact: true });
  await expect(quantity).toHaveValue('100');
  if (!(await process.isVisible()))
    await page.getByRole('button', { name: 'Toggle library', exact: true }).click();
  await quantity.fill('1.5');
  await process.click();
  await expect(quantity).toHaveValue('1.5');
  await expect(quantity).toBeFocused();
  await quantity.press('Escape');
  await process.click();
  await expect(cases).toHaveValue('480');
  await expect(page.getByTestId('process-saved-hours')).toHaveText('40 人時');
});

test('adopts a saved process value into the finance plan, keeps it across a newer version, and rejects a double-counted cost', async ({
  page,
}, info) => {
  await page.goto('/');
  await create(page, 'business-process');
  await save(page, 1);
  const cases = page.getByRole('textbox', { name: '両案の対象件数' });
  await cases.fill('480');
  await cases.press('Enter');
  await save(page, 2);
  await create(page, 'business-finance');
  const panel = page.getByTestId('process-adoption');
  await panel.getByText('業務プロセスの値を前提に採用', { exact: true }).click();
  await panel.getByRole('combobox', { name: '採用元の業務プロセス' }).selectOption({ index: 1 });
  await panel.getByRole('combobox', { name: '採用元の保存版' }).selectOption({ index: 1 });
  await panel.getByRole('combobox', { name: '採用する比較' }).selectOption({ index: 1 });
  const adopt = panel.getByRole('button', { name: 'この値を前提に採用' });
  await expect(adopt).toBeDisabled();
  await panel.getByRole('button', { name: '値を確認' }).click();
  await expect(panel.getByRole('alert')).toContainText('推定値の使用を許可');
  await panel.getByRole('checkbox', { name: '推定値の採用を許可' }).check();
  await panel.getByRole('button', { name: '値を確認' }).click();
  await expect(panel.getByTestId('process-adoption-preview')).toContainText(
    '回避可能人件費（総額） 150000 円（推定） · 版 1 · 2026-06',
  );
  await adopt.click();
  await expect(panel.getByText('2026-06 の前提に採用しました。', { exact: false })).toBeVisible();
  const adopted = panel.getByRole('table', { name: /採用済みの値/ });
  await expect(adopted).toContainText('150000（推定）');
  await expect(adopted).toContainText(
    '引用元に新しい版（版 2）があります。採用値は版 1 のままです。',
  );

  await page
    .getByRole('combobox', { name: '前提項目' })
    .selectOption({ label: '業務改善の回避可能支出（採用値）' });
  const source = page.getByLabel('採用した値の出典');
  await expect(source).toContainText('版 1');
  await expect(source).toContainText('expense-comparison · 回避可能人件費');
  await expect(
    page.getByRole('textbox', { name: '業務改善の回避可能支出（採用値）' }),
  ).toBeDisabled();

  // The operating cost total names its components; a manual driver may not count one again.
  await panel
    .getByRole('combobox', { name: '採用する指標' })
    .selectOption('incremental-operating-cost');
  await panel
    .getByRole('textbox', { name: '内訳の費目ID' })
    .fill('ai-subscription, equipment-operation');
  await panel.getByRole('button', { name: '値を確認' }).click();
  await expect(panel.getByTestId('process-adoption-preview')).toContainText('追加運用費 0 円');
  await adopt.click();
  await expect(adopted).toContainText('追加運用費');
  await page.getByRole('combobox', { name: '前提項目' }).selectOption({ label: '固定費' });
  await page.getByRole('textbox', { name: 'この前提が計上する費目ID' }).fill('ai-subscription');
  await page.getByRole('button', { name: '費目IDを設定' }).click();
  await expect(page.getByRole('alert').first()).toContainText('同じ費目IDが二重に計上されます');
  await page.getByRole('textbox', { name: 'この前提が計上する費目ID' }).fill('office-rent');
  await page.getByRole('button', { name: '費目IDを設定' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);

  await save(page, 1);
  const saved = (await nativeArtifact(page)).versions[0].content;
  assertFinanceContent(saved);
  const gross = saved.drivers.find(({ meaning }) => meaning === 'gross-avoidable-cash');
  expect(gross?.inputs[0].value).toMatchObject({
    state: 'estimated',
    decimal: '150000',
    processBinding: { pin: { revision: 1 }, selector: { periodKey: '2026-06' } },
  });
  expect(saved.drivers.find(({ id }) => id === 'fixed')?.economicEventIds).toEqual(['office-rent']);
  await page.reload();
  await page
    .getByTestId('process-adoption')
    .getByText('業務プロセスの値を前提に採用', { exact: true })
    .click();
  await expect(
    page.getByTestId('process-adoption').getByRole('table', { name: /採用済みの値/ }),
  ).toContainText('採用値は版 1 のままです。');
  await page.screenshot({ path: info.outputPath('process-adoption.png'), fullPage: true });
});

test('publishes a saved finance result as fixed Data, cites it from a slide, and denies it without its receipt', async ({
  page,
}, info) => {
  await page.goto('/');
  await create(page, 'business-process');
  await save(page, 1);
  await create(page, 'business-finance');
  const adoption = page.getByTestId('process-adoption');
  await adoption.getByText('業務プロセスの値を前提に採用', { exact: true }).click();
  await adoption.getByRole('combobox', { name: '採用元の業務プロセス' }).selectOption({ index: 1 });
  await adoption.getByRole('combobox', { name: '採用元の保存版' }).selectOption({ index: 1 });
  await adoption.getByRole('combobox', { name: '採用する比較' }).selectOption({ index: 1 });
  await adoption.getByRole('checkbox', { name: '推定値の採用を許可' }).check();
  await adoption.getByRole('button', { name: '値を確認' }).click();
  await adoption.getByRole('button', { name: 'この値を前提に採用' }).click();
  await expect(adoption.getByRole('table', { name: /採用済みの値/ })).toContainText('引用元と一致');
  await save(page, 1);
  const panel = page.getByTestId('finance-publication');
  await panel.getByText('固定結果を Data として出版', { exact: true }).click();
  await panel.getByRole('combobox', { name: '出版する収支の保存版' }).selectOption({ index: 1 });
  await panel.getByRole('button', { name: '固定結果を出版' }).click();
  const result = panel.getByTestId('finance-publication-result');
  await expect(result).toContainText('収支 版 1・2件');
  await expect(result).toContainText('2026-06 版 1（expense-comparison）');
  // Publishing the same request again returns the same Data.
  await panel.getByRole('button', { name: '固定結果を出版' }).click();
  await expect(result).toContainText('収支 版 1・2件');
  const ledger = await page.evaluate(() =>
    Object.keys(localStorage).filter((key) => key.startsWith('ep-finance-publication:v1:')),
  );
  expect(ledger).toHaveLength(1);

  await create(page, 'slide');
  if (!(await page.getByRole('button', { name: '参照を埋め込む', exact: true }).isVisible()))
    await page.getByRole('button', { name: 'More editor tools', exact: true }).click();
  await page.getByRole('button', { name: '参照を埋め込む', exact: true }).click();
  const menu = page.getByRole('dialog', { name: '参照を埋め込む', exact: true });
  await menu.getByRole('button', { name: '参照元を再取得', exact: true }).click();
  const options = await menu.getByLabel('埋め込みの参照元').locator('option').allTextContents();
  const index = options.findIndex(
    (text) => text.startsWith('収支の固定結果') && text.endsWith('table'),
  );
  expect(index).toBeGreaterThan(0);
  await menu.getByLabel('埋め込みの参照元').selectOption(String(index - 1));
  await menu.getByLabel('埋め込みの更新方式').selectOption('fixed');
  await menu.getByRole('button', { name: '参照を配置', exact: true }).click();
  await expect(menu.getByRole('button', { name: '参照を配置', exact: true })).toBeEnabled();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  const rendered = async () => {
    const uris = await page
      .locator('svg image[href^="data:image/svg+xml"]')
      .evaluateAll((images) => images.map((image) => image.getAttribute('href')!));
    return uris.map((uri) => Buffer.from(uri.split(',')[1], 'base64').toString('utf8')).join('');
  };
  await expect.poll(rendered).toContain('100000');
  await expect.poll(rendered).toContain('営業利益');
  await save(page, 1);
  await page.screenshot({ path: info.outputPath('finance-slide-citation.png'), fullPage: true });

  // Without the receipt, the derived Data is not shown through the reference.
  await page.evaluate((keys) => keys.forEach((key) => localStorage.removeItem(key)), ledger);
  await page.reload();
  await page
    .getByRole('button', { name: /^Toggle Slide inspector$/ })
    .click()
    .catch(() => {});
  await expect(
    page.getByText('収支の固定結果を確認できません', { exact: false }).first(),
  ).toBeVisible();
  await page.screenshot({ path: info.outputPath('finance-slide-denied.png'), fullPage: true });
});
