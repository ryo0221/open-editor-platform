import { test, expect } from './fixtures';
import { mountReadingGraphHost } from './structured-graph-fixtures';
import { readingSnapshot } from './structured-graph-reading-fixtures';
import { openWorkflowHost } from './workflow-definition-fixtures';
import { expectReachable, fitGraph, graphZoom } from './structured-graph-scroll-reach-fixtures';

// #111 on a phone-width canvas: Zoom in from Fit, then every edge is reachable by scrolling.
async function zoomTo200(page: import('@playwright/test').Page) {
  for (let i = 0; i < 12 && (await graphZoom(page)) < 200; i++)
    await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
  await expect.poll(() => graphZoom(page)).toBe(200);
}

test('#111 mobile GraphSurface: Zoom in to 200% keeps every edge reachable', async ({
  page,
}, info) => {
  await mountReadingGraphHost(page);
  const original = await readingSnapshot(page);
  await fitGraph(page);
  await expectReachable(page, 'mobile after Fit');
  await zoomTo200(page);
  await expectReachable(page, 'mobile at 200%');
  await page.screenshot({ path: info.outputPath('reading-zoomed-mobile.png') });
  expect(await readingSnapshot(page)).toEqual(original);
});

test('#111 mobile workflow: Zoom in to 200% keeps every edge reachable', async ({ page }, info) => {
  await openWorkflowHost(page);
  await fitGraph(page);
  await zoomTo200(page);
  await expectReachable(page, 'mobile workflow at 200%');
  await page.screenshot({ path: info.outputPath('workflow-zoomed-mobile.png') });
});
