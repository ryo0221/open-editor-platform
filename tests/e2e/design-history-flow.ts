import { f02Plate, type CadDocument } from '@editor-platform/cad-core';
import {
  compareGenerations,
  designRecordFixtures,
  displayMeasure,
  evaluationHistory,
  historyPath,
  optimizationFixture,
  type MeasureName,
  type SimulationDocument,
} from '@editor-platform/simulation-core';
import type { Locator, Page } from '@playwright/test';
import { create, expect, nativeArtifact, save } from './fixtures';

const cadReady = (page: Page) =>
  expect(page.getByTestId('cad-geometry-state')).toHaveText('Shape up to date', {
    timeout: 90_000,
  });
async function importJson(page: Page, name: string, value: unknown) {
  const input = page.getByLabel('Import artifact', { exact: true });
  if (!(await input.isVisible()))
    await page.getByRole('button', { name: 'Toggle library', exact: true }).click();
  await input.setInputFiles({
    name,
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(value)),
  });
}
/** A saved static analysis of a saved CAD part: where the analysis panel offers its design tools. */
async function savedAnalysis(page: Page) {
  const { cad, doc } = optimizationFixture();
  await page.goto('/');
  await create(page, 'cad');
  await cadReady(page);
  const first = await nativeArtifact(page);
  const kernelProfile = (first.draft.content as CadDocument).kernelProfile;
  await importJson(page, 'plate.json', {
    ...first,
    name: 'Plate',
    draft: { ...first.draft, content: { ...(cad ?? f02Plate()), kernelProfile } },
  });
  await expect(page.getByLabel('Artifact name')).toHaveValue('Plate');
  await cadReady(page);
  await save(page, 1);
  if (!(await page.getByLabel('Artifact type', { exact: true }).isVisible()))
    await page.getByRole('button', { name: 'Toggle library', exact: true }).click();
  await page.getByLabel('Artifact type', { exact: true }).selectOption('simulation');
  await page.getByRole('button', { name: '＋ New artifact' }).click();
  const surface = page.getByRole('region', { name: 'Structural analysis' });
  await expect(surface.getByText('Click faces in the view to select them.')).toBeVisible({
    timeout: 90_000,
  });
  const empty = await nativeArtifact(page);
  doc.source = (empty.draft.content as SimulationDocument).source;
  await importJson(page, 'bar-analysis.json', {
    ...empty,
    name: 'Bar design',
    draft: { ...empty.draft, content: doc },
  });
  await expect(page.getByLabel('Artifact name')).toHaveValue('Bar design');
  await save(page, 1);
  return surface;
}

const charted: MeasureName[] = ['mass', 'max-displacement', 'yield-safety-factor'];
const attribute = async (cell: Locator, name: string) => cell.getAttribute(name);

/**
 * C2 (docs/autonomous-design/comparison-history-design.md): the table and the charts show the
 * record's own values, a missing value is a gap and not a number, and choosing a point changes
 * the compared pair.
 */
export async function designHistoryTable(page: Page, shot: string) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const surface = await savedAnalysis(page);
  // The history is a part of the design side of the panel.
  await surface.getByRole('tab', { name: '設計', exact: true }).click();
  await surface.getByRole('tab', { name: '設計履歴' }).click();
  const view = surface.getByRole('region', { name: '世代の比較' });
  await expect(view.getByRole('note').first()).toContainText('合成例');

  const { record, resolved } = designRecordFixtures();
  const path = historyPath(record, 'G4');
  const table = view.getByRole('table', { name: '世代の一覧' });
  await expect(table.locator('tbody tr')).toHaveCount(path.length);
  for (const g of path) {
    const row = table.locator(`tr[data-generation="${g.id}"]`);
    const e = evaluationHistory(record, resolved, g.id).current!;
    await expect(row.locator('td[data-verdict]')).toHaveAttribute('data-verdict', e.verdict!);
    await expect(row.locator('td[data-verdict]')).toContainText('合成');
    for (const metric of charted) {
      const cell = row.locator(`td[data-metric="${metric}"]`);
      const value = e.measures[metric].value;
      await expect(cell).toHaveText(displayMeasure(metric, value).text);
      if (value === null) {
        // Missing is said as missing: no number is stored for it, least of all 0.
        expect(await attribute(cell, 'data-value')).toBeNull();
        expect(await attribute(cell, 'data-missing')).toBe('');
        await expect(cell).toHaveText('—');
      } else expect(Number(await attribute(cell, 'data-value'))).toBe(value);
    }
    for (const c of e.checks) {
      const span = row.locator(`.design-compare-margin[data-metric="${c.metric}"]`);
      expect(Number(await attribute(span, 'data-limit'))).toBe(c.limit);
    }
  }

  // The safety factor is missing for G3 (held) and G4 (no shape): one line over G0–G2 only.
  const factor = view.locator('figure[data-metric="yield-safety-factor"]');
  await expect(factor.locator('.design-chart-mark')).toHaveCount(3);
  await expect(factor.locator('polyline.design-chart-line')).toHaveCount(1);
  const points = (await factor.locator('polyline.design-chart-line').getAttribute('points'))!;
  expect(points.trim().split(' ')).toHaveLength(3);
  await expect(factor.locator('.design-chart-gap')).toHaveText(['欠測', '欠測']);
  await expect(factor.locator('.design-chart-requirement')).toHaveAttribute(
    'data-requirement',
    '2',
  );
  await expect(factor.getByText('要求: 安全率 2 以上')).toBeVisible();
  const mass = view.locator('figure[data-metric="mass"]');
  await expect(mass.locator('.design-chart-requirement')).toHaveCount(0);
  await expect(mass.locator('.design-chart-mark[data-best]')).toHaveAttribute(
    'data-generation',
    'G2',
  );

  // The default pair is the last two generations; a point of a chart replaces the far side.
  const from = view.getByLabel('比較元の世代');
  const to = view.getByLabel('比較先の世代');
  await expect(from).toHaveValue('G3');
  await expect(to).toHaveValue('G4');
  await view
    .locator('figure[data-metric="max-displacement"] .design-chart-mark[data-generation="G2"]')
    .click();
  await expect(to).toHaveValue('G2');
  await from.selectOption('G1');
  await from.press('ArrowLeft');
  await expect(from).toHaveValue('G0');
  await from.press('ArrowRight');
  await expect(from).toHaveValue('G1');
  const diff = view.getByRole('table', { name: '2世代の差' });
  const expected = compareGenerations(record, resolved, 'G1', 'G2');
  for (const d of expected.dimensions) {
    const cells = diff.locator(`tr[data-parameter="${d.parameterId}"] td`);
    expect(Number(await attribute(cells.nth(0), 'data-value'))).toBe(d.a);
    expect(Number(await attribute(cells.nth(1), 'data-value'))).toBe(d.b);
    expect(Number(await attribute(cells.nth(2), 'data-value'))).toBe(d.delta);
  }
  for (const m of expected.measures) {
    const cells = diff.locator(`tr[data-metric="${m.metric}"] td`);
    expect(Number(await attribute(cells.nth(0), 'data-value'))).toBe(m.a);
    expect(Number(await attribute(cells.nth(2), 'data-value'))).toBe(m.delta);
  }
  await expect(table.locator('tr[data-chosen="b"]')).toHaveAttribute('data-generation', 'G2');

  // The page itself does not scroll sideways; the wide table scrolls in its own box.
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
  // Looked at by a person: the charts, then the tables (work/ is outside Git).
  await view.locator('.design-compare-charts').scrollIntoViewIfNeeded();
  await page.screenshot({ path: `work/e2e/design-history/${shot}-charts.png` });
  await diff.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `work/e2e/design-history/${shot}-tables.png` });
  expect(errors).toEqual([]);
}
