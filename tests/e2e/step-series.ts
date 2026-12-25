import { expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { keptSeries } from './step-series-kept';
import type { StepSeriesComparison } from '../../packages/simulation/src/step-series';

/** #378–#380: the three STEP series on the real CAD, mesher and solver, read from the screen. */
export async function verifyStepSeries(page: Page, panel: Locator, info: TestInfo) {
  let frame = 0;
  const shot = async (name?: string) => {
    const file = name ?? 'gif-' + String(frame++).padStart(2, '0');
    await page.screenshot({ path: info.outputPath(file + '.png') });
  };
  const run = panel.locator('.step-series-run');
  await run.scrollIntoViewIfNeeded();
  await shot();
  const kept = keptSeries(page, panel, info);
  // Another project of the same run may be solving beside this one.
  await kept.interrupt(kept.solving());
  await shot();
  await expect(run.locator('.step-series-status')).toHaveText(/^3系列の解析(完了|に失敗)/, {
    timeout: 2400000,
  });
  await expect(run.locator('.step-series-status')).toHaveText('3系列の解析完了');
  const view = run.getByRole('region', { name: '3系列の比較' });
  const link = view.getByRole('link', { name: '3系列の比較をJSONで保存' });
  const saved = async () =>
    JSON.parse(
      decodeURIComponent((await link.getAttribute('href'))!.split(',').slice(1).join(',')),
    ) as StepSeriesComparison;
  const data = await saved();
  await writeFile(info.outputPath('step-series.json'), JSON.stringify(data, null, 2));

  expect(data.reference.levels.map((l) => l.size)).toEqual([2.5, 2, 1.6, 1.28]);
  expect(data.reference.holds).toEqual([]);
  const meshes = new Set(data.reference.levels.map((l) => l.mesh));
  for (const v of data.variants) {
    expect(v.boundary.within).toBe(true);
    expect(v.boundary.upperMm).toBeGreaterThan(0.29);
    expect(v.sensitivity).toBeTruthy();
    for (const l of v.independent.levels) meshes.add(l.mesh);
  }
  // Three shapes on four sizes, every one meshed on its own.
  expect(meshes.size).toBe(12);
  const [shrink, balanced] = data.variants;
  expect(shrink!.errors.displacement.verdict).toBe('exceeded');
  expect(shrink!.independent.yield.result).toBe('判定保留');
  expect(shrink!.independent.brittle.result).toBe('判定保留');
  expect(shrink!.independent.yield).not.toHaveProperty('factor');
  const last = balanced!.independent.levels.at(-1)!;
  // A held shape has no factor; a passed one has exactly strength over its own stress.
  if (balanced!.independent.holds.length)
    expect(balanced!.independent.yield).not.toHaveProperty('factor');
  else {
    expect(balanced!.independent.yield).toMatchObject({ factor: 275 / last.vonMises! });
    expect(balanced!.independent.brittle).toMatchObject({ factor: 340 / last.principal! });
  }

  await kept.resumed();

  const safety = view.getByRole('table', { name: '安全率と判定' });
  const errors = view.getByRole('table', { name: '誤差の内訳' });
  const show = async (target: Locator) => {
    await target.evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await page.waitForTimeout(100);
    await shot();
  };
  await show(view);
  await expect(safety).toContainText('変位の境界誤差超過');
  await shot('series-shrink-safety');
  await show(view.locator('.step-series-charts'));
  await shot('series-shrink-charts');
  const chart = view.locator('[data-measure="displacement"]');
  for (const column of [0, 1, 2, 3]) {
    const hit = chart.locator(`[data-column="${column}"]`);
    if (info.project.use.hasTouch) await hit.tap();
    else await hit.click();
    await expect(chart.locator('.step-series-readout')).toContainText(
      [2.5, 2, 1.6, 1.28][column] + ' mm',
    );
    await shot();
  }
  await show(errors);
  await expect(errors).toContainText('✕ 許容差を超過');
  await shot('series-shrink-errors');
  await view.getByLabel('比較する変更案').selectOption('balanced');
  await show(view);
  await shot('series-balanced-safety');
  await show(view.locator('.step-series-charts'));
  await shot('series-balanced-charts');
  await show(errors);
  await shot('series-balanced-errors');
  await view.getByText('段ごとの数値', { exact: true }).click();
  await show(view.getByText('段ごとの数値', { exact: true }));
  await shot('series-levels');
  // Nothing of the panel is wider than the screen; wide tables scroll inside themselves.
  expect(await view.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await info.attach('step-series.json', { path: info.outputPath('step-series.json') });

  // The factors follow the strength inputs; the solved series stays as it is.
  await panel.getByLabel('き裂条件').selectOption('cracked');
  await panel.getByRole('checkbox').check();
  const cracked = await saved();
  expect(cracked.reference.levels).toEqual(data.reference.levels);
  for (const s of [cracked.reference, ...cracked.variants.map((v) => v.independent)]) {
    expect(s.yield.result).toBe('判定保留');
    expect(s.brittle.result).toBe('判定保留');
  }
  await show(view);
  await panel.getByRole('checkbox').uncheck();
  await panel.getByLabel('き裂条件').selectOption('intact');
  await panel.getByRole('checkbox').check();
  const sound = await saved();
  expect([sound.reference, sound.variants]).toEqual([data.reference, data.variants]);

  await kept.inspect('solved', data);
  await kept.restore(data);
  await kept.change();
}
