import { test } from './fixtures';
import { designHistoryTable } from './design-history-flow';

// Needs the development kernel (CAD_OCCT_DIST): without it the Playground offers no analysis.
test.skip(!process.env.CAD_OCCT_DIST, 'CAD_OCCT_DIST is not set');

test('design history: the table and charts show the record, with gaps for missing values (C2, mobile)', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await designHistoryTable(page, 'c2-mobile');
});
