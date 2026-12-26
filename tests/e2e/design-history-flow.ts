import { viewportPixels } from './viewport-pixels';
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

/** #432: the history is in three parts (比較 / 推移 / 記録); one is shown at a time. */
const openPart = async (view: Locator, name: '比較' | '推移' | '記録') => {
  const tab = view.getByRole('tablist', { name: '設計履歴の切り替え' }).getByRole('tab', { name });
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
};
/** Both generations side by side (a narrow screen starts with one 3D view, #432). */
const sideBySide = (view: Locator) => view.getByRole('radio', { name: '2世代を並べる' }).check();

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
  await expect(view.getByRole('note').filter({ hasText: '合成例' })).toBeVisible();

  const { record, resolved } = designRecordFixtures();
  const path = historyPath(record, 'G4');
  await openPart(view, '推移');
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
  await openPart(view, '比較');
  await expect(from).toHaveValue('G3');
  await expect(to).toHaveValue('G4');
  await openPart(view, '推移');
  await view
    .locator('figure[data-metric="max-displacement"] .design-chart-mark[data-generation="G2"]')
    .click();
  await openPart(view, '比較');
  await expect(to).toHaveValue('G2');
  await from.selectOption('G1');
  await from.press('ArrowLeft');
  await expect(from).toHaveValue('G0');
  await from.press('ArrowRight');
  await expect(from).toHaveValue('G1');
  await openPart(view, '推移');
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

/**
 * C3: the two compared generations in 3D share one camera, one scale (px per mm, whatever the
 * sizes of the panes), one colour range and one deformation scale; a generation with no shape
 * says so instead of drawing one.
 */
export async function designHistory3d(page: Page, shot: string) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const surface = await savedAnalysis(page);
  const originalArtifact = await nativeArtifact(page);
  await surface.getByRole('tab', { name: '設計', exact: true }).click();
  await surface.getByRole('tab', { name: '設計履歴' }).click();
  const view = surface.getByRole('region', { name: '世代の比較' });
  await sideBySide(view);
  const compare = view.getByRole('region', { name: '2世代の3D比較' });
  await expect(compare.getByRole('note')).toContainText('合成');
  const pane = (side: 'a' | 'b') => compare.locator(`.design-compare-pane[data-side="${side}"]`);
  const viewport = (side: 'a' | 'b') => pane(side).locator('.simulation-viewport');

  // G3 → G4 by default: G4 has no shape, and says so; G3 is drawn with its fields.
  await expect(pane('a')).toHaveAttribute('data-generation', 'G3');
  await expect(pane('a')).toHaveAttribute('data-shown', 'fields', { timeout: 120_000 });
  await expect(pane('b')).toHaveAttribute('data-shown', 'none');
  await expect(pane('b').getByRole('status')).toHaveText('この世代は形状を作れませんでした。');

  await view.getByLabel('比較元の世代').selectOption('G1');
  await view.getByLabel('比較先の世代').selectOption('G2');
  for (const side of ['a', 'b'] as const)
    await expect(pane(side)).toHaveAttribute('data-shown', 'fields', { timeout: 120_000 });
  await expect(pane('a').locator('figcaption')).toContainText('G1');
  await expect(pane('a').locator('figcaption')).toContainText('合成');
  await expect(pane('b')).toHaveAttribute('data-evaluation', 'E-G2-1');

  // One legend: the range spans both sides (G1 52 MPa, G2 61 MPa), with its unit.
  const { record } = designRecordFixtures();
  const stress = (id: string) =>
    record.generations.find((g) => g.id === id)!.evaluations[0].measures['max-von-mises'].value!;
  const legend = compare.locator('.design-compare-legend');
  await expect(legend).toHaveAttribute('data-scalar', 'von-mises');
  await expect(legend).toContainText('MPa');
  expect(Number(await legend.locator('[data-range-hi]').getAttribute('data-range-hi'))).toBeCloseTo(
    Math.max(stress('G1'), stress('G2')),
    3,
  );
  await compare.locator('summary').filter({ hasText: '断面・透過' }).click();
  const axis = compare.getByLabel('断面軸');
  await axis.selectOption('0');
  await compare.getByLabel('透過率').fill('20');
  for (const side of ['a', 'b'] as const) {
    const canvas = viewport(side).locator('canvas').first();
    await expect.poll(async () => (await viewportPixels(canvas)).count).toBeGreaterThan(300);
  }
  await axis.selectOption('none');
  await compare.getByLabel('透過率').fill('0');
  await compare.locator('summary').filter({ hasText: '断面・透過' }).click();
  // Stress is drawn on the shape where it stands; the deformation moves it, by one scale.
  await expect(legend.locator('[data-deformation="0"]')).toBeVisible();
  await compare.getByRole('radio', { name: '変形' }).check();
  await expect(legend).toHaveAttribute('data-scalar', 'displacement');
  await expect(legend).toContainText('mm');
  const scale = compare.getByLabel('変形倍率');
  expect(Number(await scale.inputValue())).toBeGreaterThan(1);
  await legend.getByRole('button', { name: '実寸' }).click();
  await expect(scale).toHaveValue('1');
  // The shapes themselves stay one choice away while results are loaded.
  await compare.getByRole('radio', { name: '形状' }).check();
  for (const side of ['a', 'b'] as const)
    await expect(pane(side)).toHaveAttribute('data-shown', 'shape');
  await expect(legend).toHaveCount(0);
  await compare.getByRole('radio', { name: '応力' }).check();
  for (const side of ['a', 'b'] as const)
    await expect(pane(side)).toHaveAttribute('data-shown', 'fields');

  // The same scale in both panes, read back from each camera.
  const scaleOf = async (side: 'a' | 'b') =>
    Number(await viewport(side).getAttribute('data-px-per-mm'));
  const same = async () => {
    await expect
      .poll(async () => Math.abs((await scaleOf('a')) / (await scaleOf('b')) - 1))
      .toBeLessThan(1e-4);
    for (const name of ['data-view-target', 'data-view-position'])
      await expect
        .poll(async () => viewport('b').getAttribute(name))
        .toBe(await viewport('a').getAttribute(name));
  };
  await expect.poll(() => scaleOf('a')).toBeGreaterThan(0);
  await same();
  // Panes of different sizes: the smaller one shows less, at the same px per mm.
  const before = await scaleOf('a');
  await viewport('b').evaluate((el) => ((el as HTMLElement).style.height = '140px'));
  await expect
    .poll(async () => (await viewport('b').boundingBox())!.height)
    .toBeLessThan((await viewport('a').boundingBox())!.height - 20);
  await same();
  expect(await scaleOf('a')).toBeCloseTo(before, 3);

  // Turning one pane turns the other; zooming one zooms the other.
  await viewport('a').scrollIntoViewIfNeeded();
  const box = (await viewport('a').boundingBox())!;
  const position = await viewport('a').getAttribute('data-view-position');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 + 25, { steps: 6 });
  await page.mouse.up();
  await expect.poll(() => viewport('a').getAttribute('data-view-position')).not.toBe(position);
  await same();
  await page.mouse.wheel(0, -240);
  await expect.poll(() => scaleOf('a')).not.toBeCloseTo(before, 3);
  await same();

  // Another generation keeps the camera the user has.
  const kept = await viewport('a').getAttribute('data-view-position');
  await view.getByLabel('比較先の世代').selectOption('G3');
  await expect(pane('b')).toHaveAttribute('data-generation', 'G3');
  await expect(pane('b')).toHaveAttribute('data-shown', 'fields', { timeout: 120_000 });
  expect(await viewport('a').getAttribute('data-view-position')).toBe(kept);
  await same();

  await compare.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `work/e2e/design-history/${shot}.png` });

  // #432: the comparison has the room of the base CAD view; that view comes back on request,
  // and the two panes stay one comparison either way.
  await viewport('b').evaluate((el) => ((el as HTMLElement).style.height = ''));
  const base = surface.locator('.simulation-view');
  await expect(view).toHaveAttribute('data-wide', 'true');
  await expect(base).toBeHidden();
  await same();
  expect(await view.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await expect(pane('a')).toHaveAttribute('data-shown', 'fields');
  await expect(view.getByRole('region', { name: '履歴の再生' })).toBeVisible();
  await page.screenshot({ path: `work/e2e/design-history/${shot}-wide.png` });
  await view.getByRole('button', { name: '元のCAD（荷重・拘束）を表示' }).click();
  await expect(view).not.toHaveAttribute('data-wide', 'true');
  await expect(base).toBeVisible();
  await expect(pane('a')).toHaveAttribute('data-shown', 'fields');
  await same();
  await view.getByRole('button', { name: '比較を広く表示' }).click();
  await expect(view).toHaveAttribute('data-wide', 'true');
  await expect(base).toBeHidden();
  await same();
  expect(await nativeArtifact(page)).toEqual(originalArtifact);
  expect(errors).toEqual([]);
}

/**
 * C4: replay steps through a branch from its root, shows what each generation changed and why
 * in the record's own words, and touches neither the analysis nor its history.
 */
export async function designHistoryReplay(page: Page, shot: string) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const surface = await savedAnalysis(page);
  const before = JSON.stringify(await nativeArtifact(page));
  const undo = page.getByRole('button', { name: 'Undo', exact: true });
  // The narrow header keeps Undo in its menu: there the Artifact's own state is what is compared.
  const undoable = (await undo.isVisible()) ? await undo.isEnabled() : undefined;
  await surface.getByRole('tab', { name: '設計', exact: true }).click();
  await surface.getByRole('tab', { name: '設計履歴' }).click();
  const view = surface.getByRole('region', { name: '世代の比較' });
  const replay = view.getByRole('region', { name: '履歴の再生' });
  const step = replay.locator('.design-replay-step');
  const { record } = designRecordFixtures();
  const generation = (id: string) => record.generations.find((g) => g.id === id)!;
  const button = (name: string) => replay.getByRole('button', { name, exact: true });

  // From the root: the first generation changed nothing and has no generation before it.
  await replay.getByLabel('再生する世代').selectOption('G0');
  await expect(step).toHaveAttribute('data-generation', 'G0');
  await expect(step).toContainText('最初の世代です');
  // There is no generation before the root: a step back stays on it.
  await button('前のコマ').click();
  await expect(step).toHaveAttribute('data-generation', 'G0');
  // One step on: the changed dimension, before and after, with the record's reason and proposal.
  await button('次のコマ').click();
  await expect(step).toHaveAttribute('data-generation', 'G1');
  const g1 = generation('G1');
  const changes = step.getByRole('table', { name: '変更した寸法' });
  await expect(changes.locator('tbody tr')).toHaveCount(g1.changes.length);
  for (const c of g1.changes) {
    const row = changes.locator(`tr[data-parameter="${c.parameterId}"]`);
    expect(Number(await row.locator('td').nth(0).getAttribute('data-value'))).toBe(c.from);
    expect(Number(await row.locator('td').nth(1).getAttribute('data-value'))).toBe(c.to);
    await expect(row.locator('td').nth(2)).toHaveText(c.unit);
    await expect(row.locator('.design-replay-reason')).toHaveText(c.reason);
  }
  await expect(step.locator('[data-field="rationale"]')).toHaveText(g1.proposal!.rationale);
  await expect(step.locator('[data-verdict]')).toHaveAttribute('data-verdict', 'pass');
  // The compared pair follows: the generation beside the one before it.
  await expect(view.getByLabel('比較元の世代')).toHaveValue('G0');
  await expect(view.getByLabel('比較先の世代')).toHaveValue('G1');

  // Playing goes on by itself, can be stopped, and ends at the last generation.
  await button('再生').click();
  await expect(replay).toHaveAttribute('data-playing', 'true');
  await expect(step).toHaveAttribute('data-generation', 'G2', { timeout: 6_000 });
  await button('一時停止').click();
  await expect(replay).toHaveAttribute('data-playing', 'false');
  await page.waitForTimeout(2_500);
  await expect(step).toHaveAttribute('data-generation', 'G2');
  // A generation chosen by hand while playing stops the replay and is kept past the interval.
  await button('再生').click();
  await expect(replay).toHaveAttribute('data-playing', 'true');
  await view.getByLabel('比較先の世代').selectOption('G1');
  await expect(replay).toHaveAttribute('data-playing', 'false');
  await page.waitForTimeout(5_000);
  await expect(step).toHaveAttribute('data-generation', 'G1');
  await expect(view.getByLabel('比較先の世代')).toHaveValue('G1');
  await expect(view.getByRole('region', { name: 'この世代の操作' })).toHaveAttribute(
    'data-generation',
    'G1',
  );
  await button('再生').click();
  await expect(step).toHaveAttribute('data-generation', 'G4', { timeout: 15_000 });
  await expect(replay).toHaveAttribute('data-playing', 'false');
  await button('次のコマ').click();
  await expect(step).toHaveAttribute('data-generation', 'G4');
  await expect(step.locator('[data-field="reasons"]')).toContainText('shape-not-made');
  await expect(view.getByLabel('比較元の世代')).toHaveValue('G3');
  await button('前のコマ').click();
  await expect(step).toHaveAttribute('data-generation', 'G3');
  await replay.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `work/e2e/design-history/${shot}.png` });

  // With reduced motion nothing plays by itself; the steps are taken by hand.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(button('再生')).toBeDisabled();
  await expect(replay.locator('.result-transport')).toContainText('動きを減らす設定');
  await button('次のコマ').click();
  await expect(step).toHaveAttribute('data-generation', 'G4');

  // Replay changed nothing: the same Artifact, draft and history as before it.
  expect(JSON.stringify(await nativeArtifact(page))).toBe(before);
  if (undoable !== undefined) expect(await undo.isEnabled()).toBe(undoable);
  expect(errors).toEqual([]);
}

/**
 * C5 on the example: a re-evaluation is appended under a new id, a cancelled one leaves the
 * current evaluation as it was, a rejection is written without touching the CAD, and nothing
 * synthetic is adopted. The answers come from the Playground's stand-in until the design run.
 */
export async function designHistoryDecisions(page: Page, shot: string) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const surface = await savedAnalysis(page);
  const before = JSON.stringify(await nativeArtifact(page));
  await surface.getByRole('tab', { name: '設計', exact: true }).click();
  await surface.getByRole('tab', { name: '設計履歴' }).click();
  const view = surface.getByRole('region', { name: '世代の比較' });
  const decisions = view.getByRole('region', { name: 'この世代の操作' });
  const step = view.locator('.design-replay-step');
  const pane = view.locator('figure.design-compare-pane[data-side="b"]');
  const button = (name: string) => decisions.getByRole('button', { name, exact: true });
  // The mass of the generation looked at, as the summary says it.
  const mass = () => view.locator('.design-summary li[data-metric="mass"] .design-summary-value');

  await sideBySide(view);
  await view.getByLabel('比較先の世代').selectOption('G2');
  await expect(decisions).toHaveAttribute('data-generation', 'G2');
  await expect(pane).toHaveAttribute('data-evaluation', 'E-G2-1');
  const shownMass = await mass().textContent();
  // A synthetic evaluation is never adopted, and the screen says why.
  await expect(button('採用…')).toBeDisabled();
  await expect(decisions.locator('[data-reason="synthetic"]')).toContainText('採用');
  await expect(decisions.locator('[data-stand-in]')).toContainText('合成の代用');

  // Evaluated again: a new evaluation at the end, the earlier one kept.
  await button('再評価').click();
  await expect(decisions.locator('[data-running="G2"]')).toBeVisible();
  await expect(button('採用…')).toBeDisabled();
  await expect(button('却下')).toBeDisabled();
  await expect(pane).toHaveAttribute('data-evaluation', 'E-G2-2', { timeout: 30_000 });
  await expect(decisions.locator('[data-running]')).toHaveCount(0);
  await expect(mass()).toHaveText(shownMass!);

  // Cancelled: the attempt is told, and the current evaluation, its values and verdict stay.
  await button('再評価').click();
  await button('再評価を取消').click();
  await expect(step).toContainText('評価あり（再評価は取消）');
  await expect(step.locator('[data-verdict]')).toHaveAttribute('data-verdict', 'pass');
  await expect(pane).toHaveAttribute('data-evaluation', 'E-G2-2');
  await expect(mass()).toHaveText(shownMass!);
  await page.waitForTimeout(2_000);
  await expect(pane).toHaveAttribute('data-evaluation', 'E-G2-2');

  // Rejected: written on the current evaluation, once.
  await button('却下').click();
  await expect(decisions.locator('[data-result="true"]')).toContainText('CADは変えていません');
  const history = decisions.getByRole('list', { name: 'この世代の判断の履歴' });
  await expect(history.locator('li')).toHaveCount(1);
  await expect(history.locator('li')).toHaveAttribute('data-action', 'rejected');
  await expect(history.locator('li')).toHaveAttribute('data-evaluation', 'E-G2-2');
  await expect(button('却下')).toBeDisabled();
  await expect(decisions.locator('[data-reason="rejected"]')).toBeVisible();
  await decisions.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `work/e2e/design-history/${shot}.png` });

  // Another generation has its own entries and no decision of this one.
  await view.getByLabel('比較先の世代').selectOption('G3');
  await expect(decisions).toHaveAttribute('data-generation', 'G3');
  await expect(history).toHaveCount(0);
  await expect(button('採用…')).toBeDisabled();
  await expect(button('却下')).toBeEnabled();

  // None of it touched the Artifact: the same draft and history as before.
  expect(JSON.stringify(await nativeArtifact(page))).toBe(before);
  expect(errors).toEqual([]);
}

/**
 * #432: the summary of the generation looked at stands beside its 3D view, in the room of the
 * base CAD view, and says the record's own values and verdicts; the base view comes back on
 * request.
 */
export async function designHistorySummary(page: Page, shot: string) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const surface = await savedAnalysis(page);
  await surface.getByRole('tab', { name: '設計', exact: true }).click();
  await surface.getByRole('tab', { name: '設計履歴' }).click();
  const view = surface.getByRole('region', { name: '世代の比較' });
  const narrow = page.viewportSize()!.width <= 760;
  const { record, resolved } = designRecordFixtures();

  // The comparison has the room of the base view: that view is away until it is asked for.
  await expect(view).toHaveAttribute('data-wide', 'true');
  const base = surface.locator('.simulation-view');
  await expect(base).toBeHidden();
  // A passing generation beside the one before it.
  const passed = historyPath(record, 'G4').find(
    (g) => evaluationHistory(record, resolved, g.id).current?.verdict === 'pass',
  )!;
  await view.getByLabel('比較先の世代').selectOption(passed.id);
  const summary = view.getByRole('region', { name: `${passed.id} の判定の要約` });
  await expect(summary).toBeVisible();
  const e = evaluationHistory(record, resolved, passed.id).current!;
  await expect(summary).toHaveAttribute('data-tone', 'pass');
  // A value made by hand is never called an analysed one.
  await expect(summary.locator('[data-source="analysis"]')).toHaveText('合成（解析していない値）');
  for (const c of e.checks) {
    const row = summary.locator(`li[data-metric="${c.metric}"][data-kind="constraint"]`);
    expect(Number(await row.locator('.design-summary-value').getAttribute('data-value'))).toBe(
      c.measured,
    );
    await expect(row).toHaveAttribute('data-tone', c.verdict);
  }
  const mass = summary.locator('li[data-kind="objective"]');
  expect(Number(await mass.locator('.design-summary-value').getAttribute('data-value'))).toBe(
    e.measures.mass.value,
  );

  // One 3D view on a narrow screen, two side by side on a wide one.
  const single = view.getByRole('radio', { name: '1つの3Dで切り替え' });
  if (narrow) await expect(single).toBeChecked();
  else await expect(single).not.toBeChecked();
  const shape = view.locator('.simulation-viewport').first();
  await expect(shape).toBeVisible({ timeout: 120_000 });
  await expect(view.getByText('読み込み中')).toHaveCount(0, { timeout: 120_000 });
  // The summary and the shape are both on the first screen.
  const screen = page.viewportSize()!;
  const top = (await summary.boundingBox())!;
  const box = (await shape.boundingBox())!;
  expect(top.y).toBeGreaterThanOrEqual(0);
  expect(top.y + top.height).toBeLessThanOrEqual(box.y + 1);
  // The whole of the 3D view, not its top: the shape is seen before any scrolling (#432).
  expect(box.y + box.height).toBeLessThanOrEqual(screen.height);
  expect(box.height).toBeGreaterThanOrEqual(narrow ? 300 : 320);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    screen.width,
  );
  if (narrow) {
    // Touch: the controls of the history are at least 44 px high.
    for (const control of await view.locator('button:visible, select:visible').all())
      expect(
        (await control.boundingBox())!.height,
        await control.evaluate(
          (el) => `${el.className} ${el.getAttribute('aria-label') ?? el.textContent}`,
        ),
      ).toBeGreaterThanOrEqual(44);
  }
  await page.screenshot({ path: `work/e2e/design-history/${shot}-first.png` });
  await page.screenshot({ path: `work/e2e/design-history/${shot}-full.png`, fullPage: true });

  // The parts of the history, one at a time beside the shapes.
  await view.getByRole('tab', { name: '推移' }).click();
  await expect(view.getByRole('table', { name: '世代の一覧' })).toBeVisible();
  await expect(summary).toBeVisible();
  await view.getByRole('tab', { name: '記録' }).click();
  await expect(view.getByRole('table', { name: 'すべての世代' })).toBeVisible();
  await view.getByRole('tab', { name: '比較' }).click();

  // An unevaluated generation is grey and says so; a held one is orange.
  for (const g of record.generations) {
    const state = evaluationHistory(record, resolved, g.id);
    await view.getByLabel('比較先の世代').selectOption(g.id);
    const at = view.getByRole('region', { name: `${g.id} の判定の要約` });
    const tone = !state.current
      ? 'none'
      : (({ pass: 'pass', fail: 'fail', hold: 'hold' } as Record<string, string>)[
          state.current.verdict ?? ''
        ] ?? 'none');
    await expect(at).toHaveAttribute('data-tone', tone);
  }

  // The base CAD view comes back, and goes away again.
  await view.getByRole('button', { name: '元のCAD（荷重・拘束）を表示' }).click();
  await expect(base).toBeVisible();
  await expect(view).not.toHaveAttribute('data-wide', 'true');
  await view.getByRole('button', { name: '比較を広く表示' }).click();
  await expect(base).toBeHidden();
  expect(errors).toEqual([]);
}
