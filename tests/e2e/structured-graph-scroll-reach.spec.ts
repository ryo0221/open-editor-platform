import { test, expect, nativeArtifact } from './fixtures';
import {
  dataProjection,
  importRelationData,
  mountFractionalDragGraphHost,
  mountReadingGraphHost,
} from './structured-graph-fixtures';
import { readingSnapshot } from './structured-graph-reading-fixtures';
import { addElement, hostJson, openWorkflowHost } from './workflow-definition-fixtures';
import {
  expectReachable,
  fitGraph,
  graphCanvas,
  graphReach,
  graphZoom,
  screenAt,
  wheelZoom,
  worldAt,
} from './structured-graph-scroll-reach-fixtures';

const closeTo = (p: { x: number; y: number }) => ({
  x: expect.closeTo(p.x, 0),
  y: expect.closeTo(p.y, 0),
});

// #111: zooming in moved the drawing left of and above the scroll origin, where native
// scrolling cannot go. Every route below must leave all four edges reachable by scrolling,
// keep the point under the cursor while zooming, and leave the document untouched.

test('#111 workflow: Fit → ctrl+wheel to 200% reaches every edge; view changes leave the definition alone', async ({
  page,
}, info) => {
  await openWorkflowHost(page);
  const band = page.getByRole('group', { name: 'Flow filter' });
  await band.getByRole('checkbox', { name: '成果物', exact: true }).check();
  const original = await hostJson(page);
  await fitGraph(page);
  await expectReachable(page, 'after Fit');
  // The node under the cursor stays under it while zooming in.
  const node = page.getByRole('button', { name: 'Select node 計画', exact: true });
  const before = (await node.boundingBox())!;
  const canvas = (await graphCanvas(page).boundingBox())!;
  const at = { x: before.x + 10 - canvas.x, y: before.y + 10 - canvas.y };
  await wheelZoom(page, -700, at);
  await expect.poll(() => graphZoom(page)).toBe(200);
  const after = (await node.boundingBox())!;
  const scale = after.width / before.width;
  expect(Math.abs(after.x + 10 * scale - (canvas.x + at.x))).toBeLessThan(2);
  expect(Math.abs(after.y + 10 * scale - (canvas.y + at.y))).toBeLessThan(2);
  await expectReachable(page, 'after ctrl+wheel 200%');
  await page.screenshot({ path: info.outputPath('workflow-zoomed.png') });
  const reach = await graphReach(page);
  await graphCanvas(page).evaluate((el) => {
    el.scrollLeft = 0;
    el.scrollTop = 0;
  });
  await expect(
    page.getByRole('button', { name: 'Select node 進め方', exact: true }),
  ).toBeInViewport({
    ratio: 1,
  });
  await page.screenshot({ path: info.outputPath('workflow-zoomed-top-left.png') });
  await graphCanvas(page).evaluate((el, r) => {
    el.scrollLeft = r.left;
    el.scrollTop = r.top;
  }, reach.scroll);

  // Zooming out and in again from a scrolled position keeps the cursor point and the reach.
  await graphCanvas(page).evaluate((el) => {
    el.scrollLeft = Math.round((el.scrollWidth - el.clientWidth) / 3);
    el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) / 2);
  });
  const cursor = { x: canvas.width / 3, y: canvas.height / 2 };
  const world = await worldAt(page, cursor);
  await wheelZoom(page, 300, cursor);
  await expect.poll(() => graphZoom(page)).toBeLessThan(200);
  expect(await screenAt(page, world)).toEqual(closeTo(cursor));
  await expectReachable(page, 'after zoom out from a scrolled position');
  await wheelZoom(page, -300, cursor);
  expect(await screenAt(page, world)).toEqual(closeTo(cursor));
  await expectReachable(page, 'after zoom in from a scrolled position');

  // At the left and top edges, a pan that shrinks the overhang still moves the drawing
  // (the room already shown is kept instead of clamping the scroll at 0).
  await graphCanvas(page).evaluate((el) => {
    el.scrollLeft = 0;
    el.scrollTop = 0;
  });
  const first = page.getByRole('button', { name: 'Select node 進め方', exact: true });
  const atEdge = (await first.boundingBox())!;
  await page.getByRole('button', { name: 'Pan right', exact: true }).click();
  await page.getByRole('button', { name: 'Pan down', exact: true }).click();
  await expect.poll(async () => (await first.boundingBox())!.x).toBeCloseTo(atEdge.x + 50, 0);
  expect((await first.boundingBox())!.y).toBeCloseTo(atEdge.y + 50, 0);
  await page.getByRole('button', { name: 'Pan left', exact: true }).click();
  await page.getByRole('button', { name: 'Pan up', exact: true }).click();
  await expect.poll(async () => (await first.boundingBox())!.x).toBeCloseTo(atEdge.x, 0);
  expect((await first.boundingBox())!.y).toBeCloseTo(atEdge.y, 0);

  // The same at the right and bottom ends: Pan left/up still moves the drawing.
  await graphCanvas(page).evaluate((el) => {
    el.scrollLeft = el.scrollWidth;
    el.scrollTop = el.scrollHeight;
  });
  const last = page.getByRole('button', { name: 'Select node 振り返り', exact: true });
  const atEnd = (await last.boundingBox())!;
  await page.getByRole('button', { name: 'Pan left', exact: true }).click();
  await page.getByRole('button', { name: 'Pan up', exact: true }).click();
  await expect.poll(async () => (await last.boundingBox())!.x).toBeCloseTo(atEnd.x - 50, 0);
  expect((await last.boundingBox())!.y).toBeCloseTo(atEnd.y - 50, 0);
  await page.getByRole('button', { name: 'Pan right', exact: true }).click();
  await page.getByRole('button', { name: 'Pan down', exact: true }).click();
  await expect.poll(async () => (await last.boundingBox())!.x).toBeCloseTo(atEnd.x, 0);
  expect((await last.boundingBox())!.y).toBeCloseTo(atEnd.y, 0);

  // Pan buttons, Reset, a filter change and a resize keep every edge reachable.
  for (const name of ['Pan right', 'Pan right', 'Pan down', 'Pan left', 'Pan up', 'Pan up'])
    await page.getByRole('button', { name, exact: true }).click();
  await expectReachable(page, 'after pan buttons');
  await band.getByRole('checkbox', { name: '成果物', exact: true }).uncheck();
  await expectReachable(page, 'after a filter change');
  await band.getByRole('checkbox', { name: '成果物', exact: true }).check();
  await wheelZoom(page, -700);
  await page.setViewportSize({ width: 900, height: 700 });
  await expectReachable(page, 'after a resize');
  await page.getByRole('button', { name: /^(Reset view|表示を戻す)$/ }).click();
  await expectReachable(page, 'after Reset');
  expect(await hostJson(page)).toEqual(original);
});

test('#111 workflow: an empty Section above the drawing stays reachable with Zoom in alone', async ({
  page,
}, info) => {
  await openWorkflowHost(page);
  await addElement(page, 'まとまり', 'empty', '空のまとまり');
  const section = page.locator('[data-section-id="section:empty"]');
  await expect(section).toBeVisible();
  const original = await hostJson(page);
  await fitGraph(page);
  for (let i = 0; i < 8 && (await graphZoom(page)) < 200; i++)
    await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
  await expect.poll(() => graphZoom(page)).toBe(200);
  await expectReachable(page, 'empty Section after Zoom in');
  await section.scrollIntoViewIfNeeded();
  await graphCanvas(page).evaluate((el) => {
    el.scrollTop = 0;
  });
  await expect(section).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath('workflow-empty-section-zoomed.png') });
  for (let i = 0; i < 8; i++)
    await page.getByRole('button', { name: 'Zoom out', exact: true }).click();
  await expectReachable(page, 'empty Section after Zoom out');
  expect(await hostJson(page)).toEqual(original);
});

test('#111 GraphSurface: ctrl+wheel to 200% reaches every edge without changing the document', async ({
  page,
}, info) => {
  await mountReadingGraphHost(page);
  const original = await readingSnapshot(page);
  await fitGraph(page);
  await wheelZoom(page, -900);
  await expect.poll(() => graphZoom(page)).toBe(200);
  await expectReachable(page, 'reading Host at 200%');
  await page.screenshot({ path: info.outputPath('reading-zoomed.png') });
  expect(await readingSnapshot(page)).toEqual(original);
});

test('#111 DataGraphSurface: ctrl+wheel reaches every edge without changing the Data', async ({
  page,
}, info) => {
  await page.goto('/');
  await expect(page.getByRole('status').first()).toHaveText('Saved locally');
  await importRelationData(page);
  await dataProjection(page, 'Graph');
  const original = (await nativeArtifact(page)).draft.content;
  await fitGraph(page);
  await wheelZoom(page, -900);
  await expect.poll(() => graphZoom(page)).toBe(200);
  await expectReachable(page, 'Data graph at 200%');
  await page.screenshot({ path: info.outputPath('data-graph-zoomed.png') });
  expect((await nativeArtifact(page)).draft.content).toEqual(original);
});

test('#111 after zooming past the scroll origin, a node drag still lands where it is dropped', async ({
  page,
}, info) => {
  await mountFractionalDragGraphHost(page, '?width=1000');
  await fitGraph(page);
  await wheelZoom(page, -900);
  await expect.poll(() => graphZoom(page)).toBe(200);
  // Scroll the target Section and the node into view the way a person would.
  await page.locator('[data-section-id="g3"]').scrollIntoViewIfNeeded();
  const handle = page.getByRole('button', { name: 'Move node Item 5', exact: true });
  await handle.scrollIntoViewIfNeeded();
  const from = (await handle.boundingBox())!;
  const target = (await page.locator('[data-section-id="g3"]').boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect(page.getByTestId('edits')).toHaveText('1');
  const after = JSON.parse((await page.getByTestId('source').textContent())!);
  expect(after.nodes.find((n: { id: string }) => n.id === 'n5').sectionId).toBe('g3');
  await expectReachable(page, 'after a drag');
  await page.screenshot({ path: info.outputPath('drag-zoomed.png') });
});
