import type { Locator, Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { viewportPixels } from './viewport-pixels';
import { writeFile } from 'node:fs/promises';
import type { StepDeviation } from '@editor-platform/simulation-core';

export async function checkDeviation(page: Page, surface: Locator, dir: string) {
  await surface.getByText('現在の条件で独立再メッシュ・安全率', { exact: true }).click();
  await surface.getByText('STEP面偏差の比較', { exact: true }).click();
  const panel = surface.locator('.step-deviation');
  const result = panel.getByTestId('deviation-result');
  async function run(
    a: string,
    b: string,
    ids: string,
    budget: string,
    name: string,
    status: string,
  ) {
    await panel.getByLabel('変更前STEP', { exact: true }).setInputFiles(dir + '/' + a);
    await panel.getByLabel('変更後STEP', { exact: true }).setInputFiles(dir + '/' + b);
    await panel.getByLabel('保護する変更前の面番号').fill(ids);
    await panel.getByLabel('方向別の分割上限').fill(budget);
    await expect(result).toHaveCount(0);
    await panel.getByText('双方向の偏差を検証').click();
    await expect
      .poll(async () => await panel.getByRole('status').innerText(), { timeout: 90000 })
      .toBe('');
    await expect(result).toBeVisible({ timeout: 15000 });
    const data: StepDeviation = await result
      .getByText('偏差JSON')
      .evaluate(async (a) => (await fetch((a as HTMLAnchorElement).href)).json());
    expect(data.status).toBe(status);
    await writeFile(test.info().outputPath(name + '.json'), JSON.stringify(data));
    for (const d of [data.forward!, data.reverse!]) {
      await expect(result).toContainText(
        d.lowerMm +
          ' ～ ' +
          d.upperMm +
          ' mm · 証人 面 ' +
          d.lowerWitness.face +
          ' · 未評価 ' +
          d.unresolved.length +
          '件',
      );
    }
    return data;
  }
  async function inspect(data: StepDeviation, name: string, both = false) {
    await result.getByText('偏差を3Dで確認').click();
    const dialog = page.getByRole('dialog', { name: 'STEP面偏差' });
    for (const key of (both ? ['forward', 'reverse'] : ['forward']) as ('forward' | 'reverse')[]) {
      const d = data[key]!;
      await dialog.getByLabel('偏差方向').selectOption(key);
      await expect(dialog).toContainText(d.lowerMm + ' ～ ' + d.upperMm + ' mm');
      await expect(dialog).toContainText('出発面 ' + d.lowerWitness.face);
      if (d.unresolved.length) await expect(dialog.getByLabel('未評価領域')).toBeVisible();
      const stage = dialog.locator('.cae-stage');
      await expect
        .poll(async () => (await viewportPixels(stage, 'foreground')).count, { timeout: 20000 })
        .toBeGreaterThan(200);
      await expect.poll(async () => (await viewportPixels(stage, 0)).count).toBeGreaterThan(8);
      if (d.unresolved.length)
        await expect.poll(async () => (await viewportPixels(stage, 2)).count).toBeGreaterThan(20);
      await page.screenshot({ path: test.info().outputPath(name + '-' + key + '.png') });
    }
    if (name === 'trim') {
      await dialog.getByLabel('比較先を重ねる（緑）').check();
      await expect(dialog.getByLabel('比較先を重ねる（緑）')).toBeChecked();
      await expect
        .poll(async () => (await viewportPixels(dialog.locator('.cae-stage'), 'foreground')).count)
        .toBeGreaterThan(200);
      await page.screenshot({ path: test.info().outputPath('overlay.png') });
    }
    await dialog.getByText('閉じる ×').click();
    await expect(dialog).toHaveCount(0);
  }
  const change = await run('flat', 'boss', '', '300', 'boss', 'exceeds');
  expect(change.reverse!.lowerMm).toBe(0.75);
  await expect(result).toContainText('公差超過');
  await inspect(change, 'boss', true);
  const ambiguous = await run('split', 'flat', '1', '300', 'mixed', 'held');
  expect(ambiguous.regions!.matches[0].kind).toBe('ambiguous');
  await expect(result).toContainText('保護面 1 → 1 · 曖昧 · 保護面と変更許可面が混在');
  await inspect(ambiguous, 'mixed');
  const mixedSpline = await run('double', 'single', '1', '100', 'mixedSpline', 'held');
  expect(mixedSpline.geometryStatus).toBe('within');
  await expect(result).toContainText('保護面 1 → 1 · 曖昧 · 保護面と変更許可面が混在');
  await inspect(mixedSpline, 'mixedSpline');
  const high = await run('degree10', 'degree10', '1', '100', 'degree10', 'within');
  expect(high.forward!.resolved).toHaveLength(4);
  expect(
    high
      .forward!.resolved.flatMap((c) => c.boxExactMm.flat())
      .some((x) => x.split('/').every((k) => k.length >= 400)),
  ).toBe(true);
  await inspect(high, 'degree10', true);
  const budget = await run('cut', 'bow', '', '5', 'budget', 'held');
  expect(budget.forward!.unresolved.length).toBeGreaterThan(0);
  await expect(result).toContainText('判定保留 · 分割上限');
  await inspect(budget, 'budget');
  const trim = await run('full-bow', 'bow', '', '400', 'trim', 'within');
  expect(trim.forward!.lowerMm).toBeLessThanOrEqual(1 / 3);
  expect(trim.forward!.upperMm).toBeGreaterThanOrEqual(1 / 3);
  await inspect(trim, 'trim', true);
  const missing = await run('flat', 'hole', '1', '300', 'missing', 'held');
  expect(missing.regions!.matches[0].kind).toBe('missing');
  await expect(result).toContainText('欠落');
  const merge = await run('split', 'flat', '1,2', '300', 'merge', 'within');
  expect(merge.regions!.matches[0].kind).toBe('merge');
  await expect(result).toContainText('統合');
  const split = await run('flat', 'split', '1', '300', 'split', 'within');
  expect(split.regions!.matches[0].kind).toBe('split');
  await expect(result).toContainText('保護面 1 → 1,2 · 分割');
  for (const [file, tol, status, name] of [
    ['eighth', '0.12500000000000001', 'within', 'below'],
    ['eighth', '0.125', 'within', 'equal'],
    ['eighth', '0.124999999999999999', 'exceeds', 'above'],
    ['tenth', '0.1', 'exceeds', 'tenth'],
  ]) {
    await panel.getByLabel('偏差公差 (mm)').fill(tol);
    const data = await run('flat', file, '', '100', name, status);
    await expect(result).toContainText(status === 'within' ? '両方向で公差内' : '証人点で公差超過');
    if (name === 'tenth') {
      expect(data.toleranceMm).toBe('1/10');
      await result.getByText('偏差を3Dで確認').click();
      const dialog = page.getByRole('dialog', { name: 'STEP面偏差' });
      await dialog.getByText('判定根拠（正確な分数）').click();
      await expect(dialog).toContainText('概算 0.1 ～ 0.1 mm');
      await expect(dialog).toContainText('下界 3602879701896397/36028797018963968 mm');
      await expect(dialog).toContainText('公差 1/10 mm');
      await page.screenshot({ path: test.info().outputPath('tenth.png') });
    }
  }
}
