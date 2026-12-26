import { test } from './fixtures';
import { designHistorySummary } from './design-history-flow';

// Needs the development kernel (CAD_OCCT_DIST): without it the Playground offers no analysis.
test.skip(!process.env.CAD_OCCT_DIST, 'CAD_OCCT_DIST is not set');

test('design history: the summary of a generation stands beside its 3D view (#432, mobile)', async ({
  page,
}) => {
  test.setTimeout(420_000);
  await designHistorySummary(page, 'summary-mobile');
});
