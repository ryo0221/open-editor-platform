import { viewportPixels } from './viewport-pixels';
import { expect, test } from './fixtures';
import type { Locator, Page } from '@playwright/test';
import { writeFile } from 'node:fs/promises';

export async function checkPair(
  page: Page,
  surface: Locator,
  dir: string,
  name: string,
  partial = false,
) {
  const study = surface.locator('.simulation-strength-study');
  const panel = study.locator('.step-deviation');
  const input = panel.getByLabel('変更前STEP', { exact: true });
  const merged = name === 'prismAfter';
  const prism = name === 'prism';
  async function prepare() {
    await surface.getByText('現在の条件で独立再メッシュ・安全率', { exact: true }).click();
    for (const [label, val] of [
      ['降伏耐力 MPa', '230'],
      ['脆性引張強度 MPa', '410'],
      ['強度の出典', 'fixture'],
      ['温度・使用条件', '20 C'],
    ])
      await study.getByLabel(label).fill(val);
    await study.getByLabel('材料強度と静的評価の適用条件を確認').check();
    await study.getByText('STEP面偏差の比較', { exact: true }).click();
    await input.setInputFiles(dir + '/' + name + '.step');
    await panel
      .getByLabel('変更後STEP', { exact: true })
      .setInputFiles(dir + '/' + (merged ? 'prism.step' : name + 'After.step'));
    await panel
      .getByLabel('保護する変更前の面番号')
      .fill(merged ? '1,4,6,10' : prism ? '1,2' : '1,10');
    await panel.getByLabel('偏差公差 (mm)').fill('1');
    await panel
      .getByLabel('変更前の変更許可面')
      .fill(merged ? '2,3,5,7,8,9' : prism ? '3,4,5,6' : '2,3,4,5,6,7,8,9,11');
    await panel
      .getByLabel('変更後の変更許可面')
      .fill(merged ? '3,4,5,6' : prism ? '2,3,5,7,8,9' : '2,3,4,5,6,7,8,9,11');
    if (!merged) await panel.getByLabel('追加の荷重ケース · Shear').check();
  }
  await prepare();
  const submit = panel.getByText('現在の解析条件と2つのSTEPを送信して読込確認');
  await submit.click();
  await expect(panel.getByRole('status')).toContainText('条件転送・求解は未実施', {
    timeout: 45000,
  });
  const link = panel.getByText('独立再解析の入力JSON');
  const data = await link.evaluate(async (a) =>
    (await fetch((a as HTMLAnchorElement).href)).json(),
  );
  expect(data.editor.actions.map((x: { kind: string }) => x.kind).sort()).toEqual(
    partial
      ? ['fixed', 'fixed', 'pressure']
      : merged
        ? ['fixed', 'fixed', 'pressure', 'pressure']
        : ['fixed', 'force'],
  );
  expect(data.editor.material.youngsModulus).toBe(210000);
  expect(data.editor.strength.yieldMPa).toBe(230);
  expect(data.versions.solver.ngsolve).toBeTruthy();
  expect(data.versions.model).toBeUndefined();
  await writeFile(test.info().outputPath(name + '.json'), JSON.stringify(data));
  await submit.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath(name + '.png') });
  if (partial) {
    await panel.getByLabel('変更後の絶対配置').selectOption('X');
    await panel.getByLabel('回転後の移動').fill('0,8,6');
  }
  const run = panel.getByText('条件を転送して求解・再開');
  await run.click();
  const status = panel.locator(':scope > [role=status]');
  await expect(status).toContainText(/求解完了|判定保留/, { timeout: 390000 });
  expect(await status.innerText()).toContain('求解完了');
  const result = panel.getByTestId('pair-result');
  const json = async () =>
    result.locator('a').evaluate(async (a) => (await fetch((a as HTMLAnchorElement).href)).json());
  const first = await json();
  await writeFile(test.info().outputPath(name + '-solve.json'), JSON.stringify(first));
  for (const s of first.stages) {
    expect(s.levels).toHaveLength(4);
    if (merged) {
      for (const level of s.levels) {
        expect(level.answer.cases[0].applied[0]).toBeCloseTo(partial ? -48 : -96, 6);
        expect(level.answer.cases[0].reaction[0]).toBeCloseTo(partial ? 48 : 96, 6);
        expect(level.answer.mapping.map((m: { faces: number[] }) => m.faces.length)).toEqual(
          s.side === 'before' ? [2, partial ? 1 : 2] : [1, 1],
        );
      }
      continue;
    }
    expect(s.cases.map((c: { id: string }) => c.id)).toEqual(['tip-load', 'side-force']);
    expect(s.ranking.worst).toBeTruthy();
    if (prism && s.side === 'before')
      expect(s.cases[0].yield.factor).toBeCloseTo((230 * 48) / 500, 4);
    const c = s.levels[3].answer.cases[0];
    await expect(result).toContainText(c.vm.toPrecision(5));
    if (prism) expect(c.vm).toBeCloseTo(500 / 48, 5);
    else expect(s.cases[0].yield.result).toBe('判定保留');
  }
  await panel.getByText('入力を端末に保存', { exact: true }).click();
  await expect(status).toContainText('保存しました');
  await page.reload();
  await surface.getByText('現在の条件で独立再メッシュ・安全率', { exact: true }).click();
  await study.getByText('STEP面偏差の比較', { exact: true }).click();
  await panel.getByText('入力を復元', { exact: true }).click();
  await expect(status).toContainText('復元しました');
  await expect(study.getByLabel('降伏耐力 MPa')).toHaveValue('230');
  await run.click();
  await expect(status).toContainText('再利用 8 / 8', { timeout: 90000 });
  await result.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath(name + '-resume.png') });
  const restored = await json();
  if (partial)
    expect(restored.destination).toEqual({ rotation: [1, 0, 0, 0], translation: [0, 8, 6] });
  expect(restored.stages.map((s: { cases: unknown }) => s.cases)).toEqual(
    first.stages.map((s: { cases: unknown }) => s.cases),
  );
  await panel.getByText('偏差を3Dで確認').click();
  const dialog = page.getByRole('dialog', { name: 'STEP面偏差' });
  await dialog.getByLabel('比較先を重ねる（緑）').check();
  await expect(dialog).toContainText('出発面 ' + first.report.forward.lowerWitness.face);
  await expect
    .poll(async () => (await viewportPixels(dialog.locator('.cae-stage'), 'foreground')).count)
    .toBeGreaterThan(200);
  await page.screenshot({ path: test.info().outputPath(name + '-overlay.png') });
  await page.keyboard.press('Escape');
  await input.setInputFiles(dir + '/' + (merged ? 'prism.step' : name + 'After.step'));
  await expect(link).toHaveCount(0);
  await submit.click();
  await expect(panel.getByRole('status')).toContainText('判定保留');
}
