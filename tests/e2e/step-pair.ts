import { expect, test } from './fixtures';
import type { Locator, Page } from '@playwright/test';
import { writeFile } from 'node:fs/promises';

export async function checkPair(page: Page, surface: Locator, dir: string, name: string) {
  await surface.getByText('現在の条件で独立再メッシュ・安全率', { exact: true }).click();
  const study = surface.locator('.simulation-strength-study');
  for (const [label, val] of [
    ['降伏耐力 MPa', '230'],
    ['脆性引張強度 MPa', '410'],
    ['強度の出典', 'fixture'],
    ['温度・使用条件', '20 C'],
  ])
    await study.getByLabel(label).fill(val);
  await study.getByText('STEP面偏差の比較', { exact: true }).click();
  const panel = study.locator('.step-deviation');
  const input = panel.getByLabel('変更前STEP', { exact: true });
  await input.setInputFiles(dir + '/' + name + '.step');
  await panel
    .getByLabel('変更後STEP', { exact: true })
    .setInputFiles(dir + '/' + name + 'After.step');
  const submit = panel.getByText('現在の解析条件と2つのSTEPを送信して読込確認');
  await submit.click();
  await expect(panel.getByRole('status')).toContainText('条件転送・求解は未実施', {
    timeout: 45000,
  });
  const link = panel.getByText('独立再解析の入力JSON');
  const data = await link.evaluate(async (a) =>
    (await fetch((a as HTMLAnchorElement).href)).json(),
  );
  expect(data.editor.actions.map((x: { kind: string }) => x.kind)).toEqual(['fixed', 'force']);
  expect(data.editor.material.youngsModulus).toBe(210000);
  expect(data.editor.strength.yieldMPa).toBe(230);
  expect(data.versions.solver.ngsolve).toBeTruthy();
  expect(data.versions.model).toBeUndefined();
  await writeFile(test.info().outputPath(name + '.json'), JSON.stringify(data));
  await submit.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath(name + '.png') });
  await input.setInputFiles(dir + '/' + name + 'After.step');
  await expect(link).toHaveCount(0);
  await submit.click();
  await expect(panel.getByRole('status')).toContainText('判定保留');
}
