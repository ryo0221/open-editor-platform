import { expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { keptSeries } from './step-series-kept';
import type { WorkBoundsReport } from '../../packages/simulation/src/work-bounds';

/** #457: bounds of the mean displacement on the real CAD, mesher and solver, read from the screen. */
export async function verifyWorkBounds(page: Page, panel: Locator, info: TestInfo) {
  const run = panel.locator('.step-series-run');
  const part = run.getByRole('region', { name: '平均変位の上下限' });
  const status = part.locator('.work-bounds-status');
  const shot = async (name: string, target: Locator) => {
    await target.evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await page.waitForTimeout(100);
    await page.screenshot({ path: info.outputPath(name + '.png') });
  };
  const asked: string[] = [];
  page.on('request', (r) => {
    const path = new URL(r.url()).pathname;
    if (/^\/__(cad|step)-/.test(path) && path !== '/__cad-versions') asked.push(path);
  });

  await part.getByRole('button', { name: /^平均変位の上下限を計算/ }).click();
  await expect(status).toContainText('基準形状 · 上下限 2 mm · 1 / 3', { timeout: 120000 });
  // One STEP and one store: the series waits.
  await expect(run.getByRole('button', { name: /^3系列を多段で/ })).toBeDisabled();
  await expect(status).toHaveText(/^(上下限の計算完了|上下限を計算できません)/, {
    timeout: 1500000,
  });
  await expect(status).toHaveText('上下限の計算完了');
  const saved = async () => {
    const link = part.getByRole('link', { name: '上下限と保証範囲をJSONで保存' });
    return JSON.parse(
      decodeURIComponent((await link.getAttribute('href'))!.split(',').slice(1).join(',')),
    ) as WorkBoundsReport;
  };
  const report = await saved();
  await writeFile(info.outputPath('work-bounds.json'), JSON.stringify(report, null, 2));
  expect(report).toMatchObject({
    schema: 'step-work-bounds@1',
    usedInJudgement: false,
    scope: {
      geometry: 'straight-tetrahedra',
      excluded: ['shape', 'maximum-displacement', 'maximum-stress', 'safety-factor'],
    },
  });
  expect(report.shapes.map((s) => s.shape)).toEqual(['reference', 'shrink30', 'balanced']);
  for (const shape of report.shapes)
    for (const { work } of shape.cases) {
      expect(work[1]).toBeGreaterThan(work[0]);
      expect(work[1] / work[0] - 1).toBeLessThan(0.002);
    }

  // What the bounds are for, and what they are not, is on the screen without opening anything.
  const scope = part.getByLabel('上下限の保証範囲');
  await expect(scope).toContainText('辺がまっすぐな四面体でできた近似形状');
  await expect(scope).toContainText('曲面と近似形状との差、最大変位、最大応力、安全率');
  await expect(part.getByRole('table', { name: '平均変位の上下限' }).locator('td')).toHaveCount(15);
  await expect(run.getByRole('region', { name: '荷重条件ごとの判定' })).toHaveCount(0);
  expect(await part.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await shot('work-bounds', part);
  await shot('work-bounds-scope', scope);
  await part.getByText('計算の内訳', { exact: true }).click();
  await shot('work-bounds-numbers', part.getByText('計算の内訳', { exact: true }));

  // Kept: after a reload the same bounds stand there without one request.
  await keptSeries(page, panel, info).reload();
  asked.length = 0;
  await part.getByRole('button', { name: '保存した上下限を表示（再求解なし）' }).click();
  await expect(status).toHaveText('上下限の計算完了', { timeout: 30000 });
  expect(asked).toEqual([]);
  expect(await saved()).toEqual(report);
  await shot('work-bounds-kept', part);
}
