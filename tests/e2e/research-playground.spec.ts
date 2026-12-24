import { contentHash, type Artifact } from '@editor-platform/artifact-core';
import type { ResearchContent } from '@editor-platform/research-core';
import type { Page } from '@playwright/test';
import { create, expect, nativeArtifact, save, test } from './fixtures';
import {
  choice,
  details,
  field,
  overflowing,
  region,
  researchViews,
  selectText,
  showView,
  surface,
} from '../playwright/research';

type Study = Artifact<ResearchContent>;
const study = async (page: Page) => (await nativeArtifact(page)) as unknown as Study;
const undo = (page: Page) => page.getByRole('button', { name: 'Undo', exact: true }).first();
const redo = (page: Page) => page.getByRole('button', { name: 'Redo', exact: true }).first();
async function setReadOnly(page: Page, value: boolean) {
  await page.getByRole('button', { name: 'More artifact actions', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Read only', exact: true }).setChecked(value);
  await page.keyboard.press('Escape');
}
const importFile = (page: Page, value: unknown) =>
  page
    .locator('input[type=file]')
    .first()
    .setInputFiles({
      name: 'research.json',
      mimeType: 'application/json',
      buffer: Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)),
    });
async function rebindOldEvidence(page: Page) {
  await showView(page, 'アフィニティマップ');
  await region(page, 'テーマ 進捗の把握')
    .getByRole('button', { name: /承認がどこで止まったか/ })
    .click();
  await details(page).getByRole('button', { name: '付け替えを確認' }).click();
  await details(page).getByRole('button', { name: '同じ観察として付け替える' }).click();
}

test('one piece of evidence through all eight views, saved, reloaded and traced back (R01, R20)', async ({
  page,
}) => {
  await page.goto('/');
  await create(page, 'research');

  // 1. The question that is asked.
  await region(page, '質問票').getByRole('button', { name: /^問3 / }).click();
  await expect(
    details(page).getByRole('heading', { name: '申請業務で困難な点は何ですか？' }),
  ).toBeVisible();
  // 2. What P03 said becomes evidence.
  await showView(page, 'インタビュー');
  await region(page, 'インタビュー一覧').getByRole('button', { name: /P03/ }).click();
  await region(page, 'インタビュー記録')
    .getByRole('button', { name: /^00:14/ })
    .click();
  await selectText(field(details(page), '原文'), '通知が多く');
  await details(page).getByRole('button', { name: '＋ 選択範囲を根拠に追加' }).click();
  await expect(region(page, '根拠の一覧').getByRole('article')).toHaveCount(3);
  // 3. The evidence goes to a new theme, and the theme to a finding.
  await showView(page, 'アフィニティマップ');
  const add = field(surface(page), 'テーマを追加');
  await add.fill('通知の設計');
  await add.press('Enter');
  const theme = region(page, 'テーマ 通知の設計');
  await choice(
    region(page, '未分類')
      .getByRole('article')
      .filter({ has: page.getByText('通知が多く', { exact: true }) }),
    '移動先',
  ).selectOption({ label: '通知の設計' });
  await theme.getByRole('button', { name: '通知の設計', exact: true }).click();
  await details(page).getByRole('checkbox', { name: '申請業務で困難な点は何ですか？' }).check();
  await theme.getByRole('button', { name: '発見を作る' }).click();
  await field(details(page), '発見の文').fill('通知が多すぎて選べない。');
  await field(details(page), '発見の文').press('Control+Enter');
  await choice(details(page), '主張').selectOption({ label: '根拠で支持されている' });
  await details(page).getByRole('checkbox', { name: '満足度の分布' }).check();
  await details(page).getByRole('button', { name: '確認した' }).click();
  await expect(details(page).getByText('根拠で支持（確認済み）')).toBeVisible();
  // 4. The matrix shows whose words they are.
  await showView(page, '分析マトリクス');
  await expect(
    surface(page).getByRole('button', { name: '参加者 P03・通知の設計: 支持、根拠1件' }),
  ).toBeVisible();
  // 5. The numbers behind the finding.
  await showView(page, '集計ダッシュボード');
  await region(page, '名前付き集計')
    .getByRole('button', { name: /^満足度の分布/ })
    .click();
  await expect(details(page).getByText('この集計を裏付けにする発見: 2件')).toBeVisible();
  await expect(region(page, '集計結果').locator('dl')).toContainText('10 / 12');
  // 6. and 7. The same evidence supports the journey and the persona.
  const attach = async () => {
    await details(page).getByText('根拠を選んで追加').click();
    await details(page).getByRole('searchbox').fill('「通知が多く」');
    await details(page)
      .getByRole('button', { name: /「通知が多く」を根拠に追加$/ })
      .click();
    await expect(
      details(page).getByRole('article').getByText('通知が多く', { exact: true }),
    ).toBeVisible();
  };
  await showView(page, 'ジャーニーマップ');
  await surface(page).getByRole('button', { name: '結果確認の課題に項目を追加' }).click();
  await field(details(page), '内容').fill('通知に埋もれる');
  await field(details(page), '内容').press('Control+Enter');
  await attach();
  await showView(page, 'ペルソナ');
  await region(page, '課題').getByRole('button', { name: '課題を追加' }).click();
  await attach();
  await expect(region(page, '課題')).toContainText('根拠 1件');
  // 8. An action follows from the finding.
  await showView(page, '施策優先順位');
  await surface(page).getByRole('button', { name: '＋ 施策を追加' }).click();
  await field(details(page), '施策の名前').fill('通知を1日1回にまとめる');
  await field(details(page), '施策の名前').press('Enter');
  await choice(details(page), '影響（1〜5）').selectOption('5');
  await choice(details(page), '工数（1〜5）').selectOption('1');
  await details(page).getByRole('checkbox', { name: '通知が多すぎて選べない。' }).check();
  await save(page, 1);

  // After a reload the way back from the action still ends at the original words.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await showView(page, '施策優先順位');
  await surface(page)
    .getByRole('group', { name: '施策の表' })
    .getByRole('button', { name: /通知を1日1回/ })
    .click();
  const trace = details(page).getByRole('region', { name: '根拠をたどる' });
  await expect(trace).toContainText('根拠で支持（確認済み）');
  await trace.getByRole('button', { name: '原文を開く' }).click();
  await expect(
    region(page, 'インタビュー記録').locator('[aria-current="true"] mark').first(),
  ).toHaveText('通知が多く');

  const { draft, versions } = await study(page);
  const content = draft.content;
  const evidence = content.evidence.find((e) => e.source.quote === '通知が多く')!;
  const uses = JSON.stringify([
    content.placements,
    content.findings,
    content.journeys,
    content.personas,
  ]).split(evidence.id).length;
  expect(uses - 1).toBe(4);
  expect(versions[0]!.contentHash).toBe(await contentHash(versions[0]!.content));
});

test('V1, rebinding and merging, V2, reload, Undo/Redo and restoring V1 (R07)', async ({
  page,
}) => {
  await page.goto('/');
  await create(page, 'research');
  await save(page, 1);
  const first = await study(page);
  await rebindOldEvidence(page);
  await region(page, 'テーマ 入力の重複')
    .getByRole('button', { name: '入力の重複', exact: true })
    .click();
  await choice(details(page), '統合先').selectOption({ label: '通知の負担' });
  await details(page).getByRole('button', { name: '「通知の負担」に統合' }).click();
  await save(page, 2);
  await page.reload({ waitUntil: 'domcontentloaded' });
  const second = await study(page);
  expect(second.versions[0]).toEqual(first.versions[0]);
  expect(second.versions[1]!.content.themes).toHaveLength(2);
  await showView(page, 'アフィニティマップ');
  await region(page, 'テーマ 通知の負担').getByRole('button', { name: '発見を作る' }).click();
  const findings = region(page, '発見の一覧').getByRole('listitem');
  await expect(findings).toHaveCount(4);
  await undo(page).click();
  await expect(findings).toHaveCount(3);
  await redo(page).click();
  await expect(findings).toHaveCount(4);

  await page.getByRole('button', { name: 'History and compare', exact: true }).click();
  await page.getByRole('tab', { name: /^History \(/ }).click();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Restore to draft', exact: true }).first().click();
  await showView(page, 'アフィニティマップ');
  await expect(region(page, 'テーマ 入力の重複')).toBeVisible();
  const restored = await study(page);
  expect(await contentHash(restored.draft.content)).toBe(first.versions[0]!.contentHash);
  expect(restored.versions.slice(0, 2)).toEqual(second.versions);
});

test('import checks the draft and every version, and names the element (R08)', async ({ page }) => {
  await page.goto('/');
  await create(page, 'research');
  await save(page, 1);
  await rebindOldEvidence(page);
  await save(page, 2);
  const good = await study(page);
  await importFile(page, good);
  await expect.poll(async () => (await study(page)).id).not.toBe(good.id);
  const imported = await study(page);
  expect(imported.draft.content).toEqual(good.draft.content);
  expect(imported.versions.map((v) => v.contentHash)).toEqual(
    good.versions.map((v) => v.contentHash),
  );
  for (const place of ['draft', 'version'] as const) {
    const bad = structuredClone(good);
    const content = place === 'draft' ? bad.draft.content : bad.versions[0]!.content;
    content.responses[0]!.answers = [{ questionId: 'Q01', value: 5 }];
    if (place === 'version')
      bad.versions[0] = { ...bad.versions[0]!, contentHash: await contentHash(content) };
    await importFile(page, bad);
    await expect(
      page.getByText(`${content.responses[0]!.id}: IDが内容と一致しません`, { exact: false }),
    ).toBeVisible();
    expect((await study(page)).id).toBe(imported.id);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(surface(page)).toBeVisible();
  }
});

test('read-only, and entrances that research does not offer (R09, R17)', async ({ page }) => {
  await page.goto('/');
  await create(page, 'research');
  await save(page, 1);
  await page.getByRole('button', { name: 'More artifact actions', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Comments \(/ })).toBeDisabled();
  await expect(page.getByRole('button', { name: /template/i })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Open collaboratively' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await setReadOnly(page, true);
  const before = (await study(page)).draft.content;
  for (const view of researchViews) {
    await showView(page, view);
    for (const button of await surface(page)
      .getByRole('button', { name: /追加|削除|確定|統合|作る/ })
      .all())
      if (await button.isVisible()) await expect(button, view).toBeDisabled();
  }
  await expect(page.getByRole('button', { name: 'Save version', exact: true })).toBeDisabled();
  await page.keyboard.press('Control+z');
  expect((await study(page)).draft.content).toEqual(before);
});

test('unfinished input holds a view, a save and read-only until it is settled', async ({
  page,
}) => {
  await page.goto('/');
  await create(page, 'research');
  await showView(page, 'インタビュー');
  await field(region(page, '参加者と属性'), '参加者ID').fill('P13');
  const nav = page.getByRole('navigation', { name: '調査のビュー' });
  await nav.getByRole('button', { name: 'ペルソナ', exact: true }).click();
  await expect(surface(page).getByRole('heading', { level: 2 })).toHaveText('インタビュー');
  await field(region(page, '参加者と属性'), '参加者ID').press('Escape');
  await expect(surface(page).getByRole('heading', { level: 2 })).toHaveText('ペルソナ');
  // A text field settles by itself when the version is saved.
  await field(region(page, 'ペルソナ'), '名前').fill('申請する人');
  await save(page, 1);
  expect((await study(page)).versions[0]!.content.personas[0]!.name).toBe('申請する人');
});

test('a named view is embedded in a Document and outlives its source (R12)', async ({ page }) => {
  await page.goto('/');
  await create(page, 'research');
  await save(page, 1);
  const source = await study(page);
  await create(page, 'document');
  if (!(await page.getByRole('button', { name: '参照を埋め込む', exact: true }).isVisible()))
    await page.getByRole('button', { name: 'More editor tools', exact: true }).click();
  await page.getByRole('button', { name: '参照を埋め込む', exact: true }).click();
  const menu = page.getByRole('dialog', { name: '参照を埋め込む', exact: true });
  await menu.getByRole('button', { name: '参照元を再取得', exact: true }).click();
  const from = menu.getByLabel('埋め込みの参照元');
  await expect(from.locator('option')).toHaveText([
    /.*/,
    /集計 満足度の分布$/,
    /集計 部署別の困る場面$/,
    /発見の一覧$/,
    /施策の優先順位$/,
  ]);
  await from.selectOption({ index: 1 });
  await menu.getByLabel('埋め込みの更新方式').selectOption('fixed');
  await menu.getByRole('button', { name: '参照を配置', exact: true }).click();
  const picture = page.locator('.ProseMirror img[src^="data:image/svg+xml"]');
  await expect(picture).toHaveCount(1);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  const drawn = await picture.getAttribute('src');
  expect(Buffer.from(drawn!.split(',')[1]!, 'base64').toString()).toContain('対象 n=12・有効 n=10');
  await save(page, 1);
  const documentName = (await nativeArtifact(page)).name;

  // The source loses the named view in a new version. The picture stays what it was.
  const open = async (name: string) => {
    const list = page.getByRole('navigation', { name: 'Artifacts' });
    if (!(await list.isVisible()))
      await page.getByRole('button', { name: 'Toggle library', exact: true }).click();
    await list.getByRole('button', { name }).click();
  };
  await open(source.name);
  await showView(page, 'アフィニティマップ');
  await region(page, '発見の一覧')
    .getByRole('button', { name: /再入力が/ })
    .click();
  await details(page).getByRole('checkbox', { name: '満足度の分布' }).uncheck();
  await showView(page, '集計ダッシュボード');
  await region(page, '名前付き集計')
    .getByRole('button', { name: /^満足度の分布/ })
    .click();
  await details(page).getByRole('button', { name: '名前付き集計を削除' }).click();
  await save(page, 2);
  await open(documentName);
  await expect(picture).toHaveCount(1);
  expect(await picture.getAttribute('src')).toBe(drawn);
});

test('screens of the eight views', async ({ page }, info) => {
  await page.goto('/');
  await create(page, 'research');
  for (const [i, view] of researchViews.entries()) {
    await showView(page, view);
    expect(await overflowing(page), view).toEqual([]);
    await page.screenshot({ path: info.outputPath(`research-${i + 1}.png`) });
  }
});
