import type { ResearchContent } from '@editor-platform/research-core';
import { create, editorToolbarAction, expect, nativeArtifact, test } from './fixtures';
import {
  choice,
  covered,
  details,
  field,
  overflowing,
  region,
  researchViews,
  showView,
  surface,
} from '../playwright/research';

test('a phone reaches the original words, makes evidence of them and saves (R14)', async ({
  page,
}) => {
  await page.goto('/');
  await create(page, 'research');
  await showView(page, 'インタビュー');
  await region(page, 'インタビュー記録')
    .getByRole('button', { name: /^00:42/ })
    .tap();
  // The details are below the view on a phone, one tap away in both directions.
  await surface(page).getByRole('button', { name: '選んだ項目の詳細へ' }).tap();
  const box = field(details(page), '原文');
  await expect(box).toBeInViewport();
  await details(page).getByRole('button', { name: '全文を選ぶ' }).tap();
  await details(page).getByRole('button', { name: '＋ 選択範囲を根拠に追加' }).tap();
  await details(page).getByRole('button', { name: 'ビューに戻る' }).tap();
  const segment = region(page, 'インタビュー記録').getByRole('button', { name: /^00:42/ });
  await expect(segment).toBeInViewport();
  await expect(segment.locator('mark')).toHaveText('前回の申請を写して使えると助かります。');
  // Cards move without dragging.
  await showView(page, 'アフィニティマップ');
  await choice(
    region(page, '未分類').getByRole('article').filter({ hasText: '前回の申請を写して' }),
    '移動先',
  ).selectOption({ label: '入力の重複' });
  await expect(region(page, 'テーマ 入力の重複').getByRole('article')).toHaveCount(3);
  await editorToolbarAction(page, 'Save version');
  await page
    .getByRole('dialog', { name: 'Save immutable version' })
    .getByRole('button', { name: 'この版を保存' })
    .tap();
  await expect(page.getByRole('status').first()).toHaveText('Saved locally');
  const { versions } = await nativeArtifact(page);
  expect((versions[0]!.content as ResearchContent).placements).toHaveLength(6);
});

test('all eight views fit a phone, with and without a selection (R14)', async ({ page }, info) => {
  await page.goto('/');
  await create(page, 'research');
  for (const [i, view] of researchViews.entries()) {
    await showView(page, view);
    // Every view starts at its top, whatever was scrolled before.
    await expect(surface(page).getByRole('heading', { level: 2 })).toBeInViewport();
    await page.screenshot({ path: info.outputPath(`research-mobile-${i + 1}.png`) });
    expect(await overflowing(page), view).toEqual([]);
    const pick = surface(page)
      .locator(
        '.research-main :is(.research-item,.research-segment,.research-quote,.research-entry,tbody button)',
      )
      .first();
    await pick.scrollIntoViewIfNeeded();
    expect(await covered(page), view).toEqual([]);
    await pick.tap();
    await surface(page).getByRole('button', { name: '選んだ項目の詳細へ' }).tap();
    await expect(details(page)).toBeInViewport();
    expect(await overflowing(page), `${view} selected`).toEqual([]);
    expect(await covered(page), `${view} selected`).toEqual([]);
  }
});
