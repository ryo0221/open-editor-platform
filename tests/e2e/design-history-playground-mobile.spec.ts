import { test } from './fixtures';
import { designHistory3d, designHistoryReplay, designHistoryTable } from './design-history-flow';

// Needs the development kernel (CAD_OCCT_DIST): without it the Playground offers no analysis.
test.skip(!process.env.CAD_OCCT_DIST, 'CAD_OCCT_DIST is not set');

test('design history: the table and charts show the record, with gaps for missing values (C2, mobile)', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await designHistoryTable(page, 'c2-mobile');
});

test('design history: two generations in 3D share the camera, the scale and the legend (C3, mobile)', async ({
  page,
}) => {
  test.setTimeout(420_000);
  await designHistory3d(page, 'c3-mobile');
});

test('design history: replay steps through a branch with its reasons and changes nothing (C4, mobile)', async ({
  page,
}) => {
  test.setTimeout(420_000);
  await designHistoryReplay(page, 'c4-mobile');
});
