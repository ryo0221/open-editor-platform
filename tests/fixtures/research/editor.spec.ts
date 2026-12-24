import { readFile } from 'node:fs/promises';
import { contentHash, type Artifact } from '@editor-platform/artifact-core';
import type { ResearchContent } from '@editor-platform/research-core';
import { expect, test as base, type Locator, type Page } from '@playwright/test';
import {
  choice,
  covered,
  details,
  field,
  keepsUnfinishedText,
  overflowing,
  region,
  researchViews,
  selectText,
  showView,
  surface,
  type ResearchViewName,
} from '../../playwright/research';

type Study = Artifact<ResearchContent>;
const storageKey = 'open-editor-platform.research.embed.v1';

const test = base.extend<{ browserErrors: void }>({
  browserErrors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('console', (message) => {
        if (message.type() === 'error') errors.push(message.text());
      });
      await use();
      expect(errors, 'No browser console errors or uncaught exceptions').toEqual([]);
    },
    { auto: true },
  ],
});
test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await expect(surface(page)).toBeVisible();
});

const undo = (page: Page) => page.getByRole('button', { name: '元に戻す', exact: true });
const redo = (page: Page) => page.getByRole('button', { name: 'やり直す', exact: true });
const hostStatus = (page: Page) => page.locator('.host-bar [role=status]');
const hostError = (page: Page) => page.locator('.host-error');
async function menu(page: Page, open = true) {
  const box = page.locator('.host-bar details');
  if ((await box.evaluate((node) => (node as HTMLDetailsElement).open)) !== open)
    await box.locator('summary').click();
  return box;
}
const stored = (page: Page) =>
  page
    .evaluate((key) => localStorage.getItem(key), storageKey)
    .then((v) => JSON.parse(v!) as Study);
async function save(page: Page, version: number) {
  await page.getByRole('button', { name: '版を保存', exact: true }).click();
  await expect(hostStatus(page)).toHaveText(`第${version}版を保存しました`);
  return stored(page);
}
async function restore(page: Page, version: number) {
  await (await menu(page)).getByRole('button', { name: `第${version}版に戻す` }).click();
  await expect(hostStatus(page)).toHaveText(`第${version}版の内容に戻しました`);
  await menu(page, false);
}
async function propose(page: Page, edits: unknown) {
  const box = await menu(page);
  await box.getByRole('textbox', { name: /^提案/ }).fill(JSON.stringify(edits));
  await box.getByRole('button', { name: '提案を確認' }).click();
  await menu(page, false);
}
/** The draft as the Host would save it. */
async function draft(page: Page): Promise<ResearchContent> {
  const pending = page.waitForEvent('download');
  await (await menu(page)).getByRole('button', { name: 'JSONを書き出す' }).click();
  const text = await readFile((await (await pending).path())!, 'utf8');
  await menu(page, false);
  return (JSON.parse(text) as Study).draft.content;
}
async function downloaded(page: Page, button: string) {
  const pending = page.waitForEvent('download');
  await surface(page).getByRole('button', { name: button, exact: true }).click();
  return readFile((await (await pending).path())!, 'utf8');
}
/** The reason that the details give for the last refused change. */
const refusal = (page: Page) => details(page).locator('[role=alert]').filter({ hasText: /./ });
const csvFile = (name: string, text: string) => ({
  name,
  mimeType: 'text/csv',
  buffer: Buffer.from(text),
});

test('questionnaire: purpose, hypotheses, a new version, its lineage and publishing (R21)', async ({
  page,
}) => {
  await field(region(page, '調査の目的'), '調査名').fill('申請の調査');
  await field(region(page, '調査の目的'), '調査名').press('Enter');
  const add = field(surface(page), '仮説を追加');
  await add.fill('通知が多すぎる');
  await add.press('Enter');
  await expect(add).toHaveValue('');
  await expect(field(surface(page), '仮説 3')).toHaveValue('通知が多すぎる');

  const sheet = region(page, '質問票');
  // A published question has facts, not fields.
  await sheet.getByRole('button', { name: /^問1 / }).click();
  await expect(details(page).getByText('申請業務の質問票 v1（確定）')).toBeVisible();
  await expect(details(page).getByRole('textbox')).toHaveCount(0);

  await sheet.getByRole('button', { name: '次の版を作る' }).click();
  await expect(sheet.getByText('下書き', { exact: true })).toBeVisible();
  await sheet.getByRole('button', { name: /^問3 / }).click();
  const relation = details(page).getByRole('group', { name: '前の版との関係' });
  await expect(relation).toContainText('前の版と同じ質問です');
  const words = field(details(page), '質問文');
  await words.fill('申請でどんな点に困りますか？');
  await words.press('Control+Enter');
  await expect(relation).toContainText('別の質問として、集計を分けます');
  await relation.getByRole('checkbox').check();
  await expect(relation).toContainText('同じ意味と確認済み');
  // Another structure is never the same question, whatever the box says.
  await choice(details(page), '回答の形式').selectOption({ label: '単一選択' });
  await expect(details(page).locator('[role=alert]')).toContainText('同じ系統にできません');
  await expect(choice(details(page), '回答の形式')).toHaveValue('text');
  await relation.getByRole('checkbox').uncheck();
  await choice(details(page), '回答の形式').selectOption({ label: '単一選択' });
  await expect(relation).toContainText('別の質問として');
  await undo(page).click();
  await expect(relation).toContainText('同じ意味と確認済み');

  await sheet.getByRole('button', { name: '＋ 質問を追加' }).click();
  await expect(details(page).getByText('この版で追加した質問です。')).toBeVisible();
  await choice(details(page), '回答の形式').selectOption({ label: '単一選択' });
  const option = field(details(page), '選択肢を追加');
  await option.fill('その他');
  await option.press('Enter');
  await expect(field(details(page), '選択肢 3')).toHaveValue('その他');
  await sheet.getByRole('button', { name: '問7を前へ' }).click();
  await expect(sheet.getByRole('button', { name: '問6を後へ' })).toBeEnabled();
  await field(details(page), '質問文').fill('利用する端末は？');
  // Publishing takes the text still in the field with it.
  await sheet.getByRole('button', { name: 'この版を確定' }).click();
  await expect(sheet.getByText('確定した質問は変更できません')).toBeVisible();
  // The selection follows the draft to its certified ID.
  await expect(
    details(page).getByRole('heading', { name: '利用する端末は？', exact: true }),
  ).toBeVisible();
  const { draft: saved } = await save(page, 1);
  const [first, second] = saved.content.questionSets;
  expect(second!.supersedesId).toBe(first!.id);
  const [before, after] = [first!, second!].map((s) => s.questions.find((q) => q.id === 'Q03')!);
  expect(after!.lineageId).toBe(before!.lineageId);
  expect(after!.sameMeaning).toBeTruthy();

  // The first version has answers and evidence, so it stays.
  await choice(sheet, '版').selectOption({ index: 0 });
  await sheet.getByRole('button', { name: '確定版を削除' }).click();
  await expect(sheet.getByText(/参照されているため削除できません/)).toBeVisible();
});

test('interview: evidence from original words, a corrected transcript and rebinding (R21, R22)', async ({
  page,
}) => {
  await showView(page, 'インタビュー');
  const record = region(page, 'インタビュー記録');
  await record.getByRole('button', { name: /^00:42/ }).click();
  await selectText(field(details(page), '原文'), '前回の申請を写して');
  await expect(details(page).getByText('選択中: 「前回の申請を写して」')).toBeVisible();
  await details(page).getByRole('button', { name: '＋ 選択範囲を根拠に追加' }).click();
  await expect(record.locator('mark', { hasText: '前回の申請を写して' })).toBeVisible();
  await details(page)
    .getByRole('button', { name: /前回の申請を写して/ })
    .click();
  await details(page).getByRole('checkbox', { name: '再入力' }).check();
  await field(details(page), 'メモ').fill('改善の希望');
  await field(details(page), 'メモ').press('Control+Enter');
  // The interviewer's words are not evidence.
  await record.getByRole('button', { name: /^00:00/ }).click();
  await expect(details(page).getByText('面接者の発言は根拠にできません。')).toBeVisible();
  await expect(details(page).getByRole('textbox')).toHaveCount(0);

  // The evidence of P02 quotes the replaced transcript. Confirm F2 first, then rebind.
  await showView(page, 'アフィニティマップ');
  await region(page, '発見の一覧')
    .getByRole('button', { name: /進み具合が見えにくい/ })
    .click();
  await details(page).getByRole('button', { name: '確認した' }).click();
  await expect(details(page).getByText('根拠で支持（確認済み）')).toBeVisible();
  await region(page, 'テーマ 進捗の把握')
    .getByRole('article')
    .filter({ hasText: '承認がどこで止まったか' })
    .getByRole('button', { name: '原文を開く' })
    .click();
  await expect(choice(record, '記録の版')).toHaveValue(/.+/);
  await expect(details(page).getByText('旧版の記録には新しい根拠を作れません')).toBeVisible();
  await selectText(field(details(page), '原文'), '承認');
  await expect(
    details(page).getByRole('button', { name: '＋ 選択範囲を根拠に追加' }),
  ).toBeDisabled();
  await details(page)
    .getByRole('button', { name: /承認がどこで止まったか/ })
    .click();
  const rebind = details(page).getByRole('region', { name: '旧版の根拠の付け替え' });
  await rebind.getByRole('button', { name: '付け替えを確認' }).click();
  await expect(rebind.locator('mark')).toHaveCount(2);
  await expect(rebind.locator('dl')).toContainText('確認が保たれる発見1件要再確認になる発見0件');
  await rebind.getByRole('button', { name: '同じ観察として付け替える' }).click();
  await expect(rebind).toHaveCount(0);
  // The selection follows the evidence to its new ID.
  await expect(
    details(page).getByRole('article').filter({ hasText: '承認がどこで止まったか' }),
  ).toBeVisible();
  await expect(details(page).getByText('配置 1件、発見 1件', { exact: false })).toBeVisible();
  await showView(page, 'アフィニティマップ');
  await expect(
    region(page, '発見の一覧').getByRole('button', { name: /進み具合が見えにくい/ }),
  ).toContainText('根拠で支持（確認済み）');

  // A correction is another version; it is previewed as it will be stored.
  await showView(page, 'インタビュー');
  await region(page, 'インタビュー一覧').getByRole('button', { name: /P03/ }).click();
  await record.getByText('訂正した記録を貼り付ける').click();
  const paste = record.getByRole('form', { name: '記録の貼り付け' });
  await paste
    .getByRole('textbox')
    .fill(
      '[00:00] インタビュアー: 困る点は？\n[00:14] P03: 通知が多く重要なものを見落とすことがよくあります。',
    );
  await paste.getByRole('button', { name: '内容を確認' }).click();
  await expect(paste.getByRole('group', { name: '確認' })).toContainText('よくあります');
  expect((await draft(page)).transcripts).toHaveLength(5);
  await paste
    .getByRole('group', { name: /確認/ })
    .or(paste)
    .getByRole('button', { name: '取り消す' })
    .click();
  await expect(paste.getByRole('textbox')).toHaveValue(/P03/);
  await paste.getByRole('button', { name: '内容を確認' }).click();
  await paste.getByRole('button', { name: 'この記録を追加' }).click();
  await expect(record.getByText('第2版（現在）')).toBeAttached();
  await expect(region(page, '根拠の一覧')).not.toContainText('通知が多く');

  // Participants, attributes and codes.
  const people = region(page, '参加者と属性');
  await field(people, '参加者ID').fill('P13');
  await field(people, '仮名').fill('参加者 P13');
  await people.getByRole('button', { name: '参加者を追加' }).click();
  await people.getByRole('button', { name: '参加者 P13', exact: true }).click();
  await field(details(page), '部署').fill('営業');
  await field(details(page), '部署').press('Enter');
  await expect(people.getByRole('row', { name: /P13/ })).toContainText('営業');
  await field(region(page, 'コード'), 'コードを追加').fill('代理承認');
  await field(region(page, 'コード'), 'コードを追加').press('Enter');
  await expect(field(region(page, 'コード'), 'コード 代理承認')).toBeVisible();
  const { draft: saved } = await save(page, 1);
  expect(saved.content.transcripts).toHaveLength(6);
  expect(saved.content.participants.at(-1)).toMatchObject({ attributes: { department: '営業' } });
});

test('affinity map: move, drop, share, merge, and a finding that asks again after a change (R22)', async ({
  page,
}) => {
  await showView(page, 'アフィニティマップ');
  const theme = (name: string) => region(page, `テーマ ${name}`);
  const card = (name: string, text: string) =>
    theme(name).getByRole('article').filter({ hasText: text });
  await choice(card('入力の重複', '同じ内容を何度も'), '移動先').selectOption({
    label: '進捗の把握',
  });
  await expect(card('進捗の把握', '同じ内容を何度も')).toBeVisible();
  await undo(page).click();
  await expect(card('入力の重複', '同じ内容を何度も')).toBeVisible();

  await region(page, '未分類')
    .locator('.research-draggable')
    .filter({ hasText: '自分が対応するもの' })
    .dragTo(theme('通知の負担'));
  await expect(card('通知の負担', '自分が対応するもの')).toBeVisible();
  await card('通知の負担', '自分が対応するもの').getByText('立場・別のテーマ').click();
  await choice(card('通知の負担', '自分が対応するもの'), '別のテーマにも追加').selectOption({
    label: '進捗の把握',
  });
  await expect(card('進捗の把握', '自分が対応するもの')).toBeVisible();
  await choice(card('通知の負担', '自分が対応するもの'), '立場').selectOption({ label: '反証' });
  // One piece of evidence may not both support and counter one theme.
  await theme('通知の負担').getByRole('button', { name: '通知の負担', exact: true }).click();
  await choice(details(page), '統合先').selectOption({ label: '進捗の把握' });
  await details(page).getByRole('button', { name: '「進捗の把握」に統合' }).click();
  await expect(details(page).getByText(/食い違う/)).toBeVisible();
  await choice(card('通知の負担', '自分が対応するもの'), '立場').selectOption({ label: '支持' });
  await details(page).getByRole('button', { name: '「進捗の把握」に統合' }).click();
  await expect(theme('通知の負担')).toHaveCount(0);
  await expect(theme('進捗の把握').getByRole('article')).toHaveCount(4);
  await expect(field(details(page), 'テーマの名前')).toHaveValue('進捗の把握');

  await theme('進捗の把握').getByRole('button', { name: '発見を作る' }).click();
  const list = region(page, '発見の一覧');
  await field(details(page), '発見の文').fill('対応するものが分かりにくい。');
  await field(details(page), '発見の文').press('Control+Enter');
  // With counter-evidence, "supported" needs its limits in words first.
  await choice(details(page), '主張').selectOption({ label: '根拠で支持されている' });
  await expect(details(page).getByText(/限定条件が必要です/)).toBeVisible();
  await field(details(page), '限定条件').fill('通知を受け取る人に限る');
  await field(details(page), '限定条件').press('Control+Enter');
  await choice(details(page), '主張').selectOption({ label: '根拠で支持されている' });
  await details(page).getByRole('button', { name: '確認した' }).click();
  const item = list.getByRole('button', { name: /対応するものが分かりにくい/ });
  await expect(item).toContainText('根拠で支持（確認済み）');
  await field(details(page), '限定条件').fill('聞き取りの範囲');
  await field(details(page), '限定条件').press('Control+Enter');
  await expect(item).toContainText('要再確認');
  await expect(details(page).getByText(/確認の後に変わった点: .*限定条件/)).toBeVisible();
  await undo(page).click();
  await expect(item).toContainText('根拠で支持（確認済み）');
  // A theme's name is only a label.
  await theme('進捗の把握').getByRole('button', { name: '進捗の把握', exact: true }).click();
  await field(details(page), 'テーマの名前').fill('状況の把握');
  await field(details(page), 'テーマの名前').press('Enter');
  await expect(item).toContainText('根拠で支持（確認済み）');
});

test('matrix: states stay apart and a cell leads to the original words (R03)', async ({ page }) => {
  await showView(page, '分析マトリクス');
  const cell = (name: string) => surface(page).getByRole('button', { name, exact: true });
  await expect(cell('参加者 P01・進捗の把握: 言及なし')).toBeVisible();
  await expect(cell('参加者 P04・進捗の把握: 反証、根拠1件')).toBeVisible();
  await expect(cell('参加者 P06・入力の重複: 未観測（回答・記録なし）')).toBeVisible();
  await expect(surface(page).getByRole('row', { name: /^未観測の人数/ })).toHaveText(
    '未観測の人数333',
  );
  await cell('参加者 P05・入力の重複: 支持、根拠1件').click();
  await details(page).getByRole('button', { name: '原文を開く' }).click();
  await expect(
    surface(page).getByRole('heading', { level: 2, name: '集計ダッシュボード' }),
  ).toBeVisible();
  await expect(
    details(page).getByRole('heading', { name: '申請業務で困難な点は何ですか？' }),
  ).toBeVisible();
  await expect(details(page).getByText('参加者 P05・回答票 R-05')).toBeVisible();
  expect(
    await page.evaluate(() => JSON.parse(document.documentElement.dataset.selection!)),
  ).toMatchObject([{ elementId: 'Q03', pageId: (await draft(page)).responses[4]!.id }]);

  await showView(page, '分析マトリクス');
  await surface(page).getByText('対象: 全参加者').click();
  await surface(page).getByRole('checkbox', { name: '承認者' }).check();
  await expect(surface(page).getByRole('heading', { name: /参加者 × テーマ/ })).toContainText(
    '3名',
  );
  await expect(cell('参加者 P01・入力の重複: 支持、根拠1件')).toHaveCount(0);
});

test('dashboard: conditions, denominators, exclusion and named views (R04, R27)', async ({
  page,
}) => {
  await showView(page, '集計ダッシュボード');
  const result = region(page, '集計結果');
  const fact = (name: string) =>
    result.locator('dl > *').filter({ has: page.getByText(name, { exact: true }) });
  await expect(result.getByRole('row', { name: /^2 / })).toContainText('30.0%');
  await expect(fact('平均')).toContainText('3');
  await expect(fact('有効 / 対象')).toContainText('10 / 12');
  await expect(fact('欠損')).toContainText('スキップ 1、記録なし 1');
  const conditions = region(page, '集計条件');
  await choice(conditions, '割合の分母').selectOption({ label: '対象（欠損・除外を含む）' });
  await expect(result.getByRole('row', { name: /^2 / })).toContainText('25.0%');
  await choice(conditions, 'クロス軸').selectOption({ label: '属性: 部署' });
  const cross = result.getByRole('table', { name: /クロス集計/ });
  await expect(cross.getByRole('row', { name: /^営業/ })).toBeVisible();
  await expect(cross.getByRole('row', { name: /属性なし/ })).toBeVisible();
  const name = field(region(page, '名前付き集計'), '今の条件に名前を付けて保存');
  await name.fill('部署別の満足度');
  await name.press('Enter');
  await region(page, '名前付き集計')
    .getByRole('button', { name: /^満足度の分布/ })
    .click();
  await expect(choice(conditions, 'クロス軸')).toHaveValue('');
  await expect(details(page).getByText('この集計を裏付けにする発見: 1件')).toBeVisible();
  await choice(conditions, '割合の分母').selectOption({ label: '対象（欠損・除外を含む）' });
  await details(page).getByRole('button', { name: '今の条件で更新' }).click();
  await expect(details(page).getByText('この集計を裏付けにする発見が 1件あります')).toBeVisible();
  await details(page).getByRole('button', { name: '条件を更新' }).click();
  await region(page, '名前付き集計')
    .getByRole('button', { name: /^部署別の満足度/ })
    .click();
  await expect(choice(conditions, 'クロス軸')).toHaveValue('a:department');

  // Excluding an answer changes the count and keeps the answer.
  await surface(page).getByText('回答票の一覧（12件）').click();
  await surface(page).getByRole('button', { name: /^R-01/ }).click();
  await details(page)
    .getByRole('button', { name: /使いやすさを評価/ })
    .click();
  await field(details(page), '除外する理由').fill('入力の誤りを本人に確認');
  await details(page).getByRole('button', { name: '集計から除外' }).click();
  await expect(fact('有効 / 対象')).toContainText('9 / 12');
  await expect(fact('除外')).toContainText('1');
  await details(page).getByRole('button', { name: '除外を解除' }).click();
  await expect(fact('有効 / 対象')).toContainText('10 / 12');
});

test('CSV: preview, cancel, take in once, and refuse a stale preview (R06, R11)', async ({
  page,
}) => {
  await showView(page, '集計ダッシュボード');
  const box = region(page, 'CSVの取り込みと出力');
  const answers = box.getByRole('group', { name: '回答CSVの取り込み' });
  const file = answers.locator('input[type=file]');
  const set = (await draft(page)).questionSets[0]!.id;
  const exported = await downloaded(page, '回答CSVを出力');
  expect(exported.startsWith('\uFEFF')).toBe(true);
  await file.setInputFiles(csvFile('same.csv', exported));
  await expect(answers.getByText(/既に回答があります|既に.*あります/)).toBeVisible();

  const people = box.getByRole('group', { name: '参加者CSVの取り込み' });
  await people
    .locator('input[type=file]')
    .setInputFiles(
      csvFile('people.csv', 'participant_id,pseudonym,department\r\nP13,参加者 P13,営業\r\n'),
    );
  await expect(people.getByText('参加者 1名を追加します')).toBeVisible();
  expect((await draft(page)).participants).toHaveLength(12);
  await people.getByRole('button', { name: '取り消す' }).click();
  await expect(people.getByText('参加者 1名を追加します')).toHaveCount(0);
  await people
    .locator('input[type=file]')
    .setInputFiles(
      csvFile('people.csv', 'participant_id,pseudonym,department\r\nP13,参加者 P13,営業\r\n'),
    );
  await people.getByRole('button', { name: '取り込む' }).click();
  await expect(page.getByText(/参加者 13名/).first()).toBeVisible();

  const rows = (value: string) =>
    `response_key,participant_id,question_set_id,question_id,value,missing,excluded_reason\r\nR-13,P13,${set},Q01,${value},,\r\n`;
  await file.setInputFiles(csvFile('bad.csv', rows('9')));
  await expect(answers.getByText(/Q01/)).toBeVisible();
  await file.setInputFiles({
    name: 'sjis.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from([0x83, 0x65, 0x83, 0x58]),
  });
  await expect(answers.getByText(/UTF-8のCSVではありません/)).toBeVisible();

  await file.setInputFiles(csvFile('good.csv', rows('5')));
  await expect(answers.getByText('回答票 1件（回答 1件、除外 0件）を追加します')).toBeVisible();
  // A change after the preview: the preview no longer describes what would happen.
  const name = field(region(page, '名前付き集計'), '今の条件に名前を付けて保存');
  await name.fill('後からの変更');
  await name.press('Enter');
  await answers.getByRole('button', { name: '取り込む' }).click();
  await expect(page.getByText(/内容が変わりました/).first()).toBeVisible();
  const kept = await draft(page);
  expect(kept.responses).toHaveLength(12);
  expect(kept.namedViews.at(-1)!.label).toBe('後からの変更');
  await answers.getByRole('button', { name: '取り消す' }).click();
  await file.setInputFiles(csvFile('good.csv', rows('5')));
  await answers.getByRole('button', { name: '取り込む' }).click();
  await expect(region(page, '集計結果').locator('dl')).toContainText('11 / 13');
  await undo(page).click();
  await expect(region(page, '集計結果').locator('dl')).toContainText('10 / 12');
  expect(await downloaded(page, 'この集計のCSV')).toContain('Q01-line');
});

test('journey: lanes, bases and the last evidence of an observation (R23)', async ({ page }) => {
  await showView(page, 'ジャーニーマップ');
  const map = region(page, 'ジャーニーマップ');
  await map.getByRole('button', { name: '結果確認の感情に項目を追加' }).click();
  await field(details(page), '内容').fill('ほっとする');
  await field(details(page), '内容').press('Control+Enter');
  await choice(details(page), '感情の値').selectOption('2');
  // An observation needs evidence; until then the entry stays an inference.
  await choice(details(page), '根拠の種類').selectOption({ label: '自己申告' });
  await expect(refusal(page).filter({ hasText: 'には根拠が1件以上必要です' })).toBeVisible();
  await expect(choice(details(page), '根拠の種類')).toHaveValue('inferred');
  await details(page).getByText('根拠を選んで追加').click();
  await details(page).getByRole('searchbox').fill('承認状況は確認');
  await details(page)
    .getByRole('button', { name: /を根拠に追加$/ })
    .click();
  await choice(details(page), '根拠の種類').selectOption({ label: '自己申告' });
  await expect(map.getByRole('button', { name: /ほっとする/ })).toContainText('自己申告');

  // Removing that evidence with its references would leave the observation without any.
  await details(page)
    .getByRole('button', { name: /承認状況は確認できています/ })
    .click();
  await details(page).getByRole('button', { name: '根拠を削除' }).click();
  await expect(details(page).getByText(/参照されているため削除できません/)).toBeVisible();
  await details(page).getByRole('button', { name: '参照も外して削除' }).click();
  await expect(refusal(page).filter({ hasText: 'には根拠が1件以上必要です' })).toBeVisible();
  expect((await draft(page)).evidence).toHaveLength(6);

  const stage = field(map, 'ステージを追加');
  await stage.fill('振り返り');
  await stage.press('Enter');
  await map.getByRole('button', { name: '4. 振り返り' }).click();
  await details(page).getByRole('button', { name: 'ステージを前へ' }).click();
  await expect(map.getByRole('button', { name: '3. 振り返り' })).toBeVisible();
  await map.getByRole('button', { name: '4. 結果確認' }).click();
  await details(page).getByRole('button', { name: 'ステージを削除（項目2件も削除）' }).click();
  await expect(map.getByRole('button', { name: /ほっとする/ })).toHaveCount(0);
});

test('persona: segment counts, claims and evidence from outside the segment (R24)', async ({
  page,
}) => {
  await showView(page, 'ペルソナ');
  const card = region(page, 'ペルソナ');
  await expect(card).toContainText('該当 9名 / 参加者 12名');
  await card.getByText('セグメント条件: 役割: 申請者').click();
  await card.getByRole('checkbox', { name: '承認者' }).check();
  await expect(card).toContainText('該当 12名 / 参加者 12名');
  await expect(region(page, '反例')).not.toContainText('セグメント外');
  await undo(page).click();
  await expect(region(page, '反例')).toContainText('セグメント外 1件');
  await region(page, '目標').getByRole('button', { name: '目標を追加' }).click();
  await field(details(page), '内容').fill('早く終えたい');
  await field(details(page), '内容').press('Control+Enter');
  await choice(details(page), '種類').selectOption({ label: 'ニーズ' });
  await expect(region(page, 'ニーズ')).toContainText('早く終えたい');
  const limits = field(region(page, '限界'), '限界（このペルソナで言えないこと）');
  await limits.fill('営業以外は少ない');
  await limits.press('Control+Enter');
  await surface(page).getByText('ペルソナを追加', { exact: true }).first().click();
  await field(region(page, 'ペルソナの選択'), '名前').fill('承認する人');
  await region(page, 'ペルソナの選択')
    .getByRole('button', { name: 'ペルソナを追加', exact: true })
    .click();
  await expect(card).toContainText('該当 12名');
  await expect(choice(region(page, 'ペルソナの選択'), 'ペルソナ')).toContainText('承認する人');
  expect((await draft(page)).personas).toHaveLength(2);
});

test('priorities: order, unrated actions, measures and the way back to the source (R02, R25)', async ({
  page,
}) => {
  await showView(page, '施策優先順位');
  const table = surface(page).getByRole('group', { name: '施策の表' });
  await table.getByRole('button', { name: /進捗の可視化/ }).click();
  await choice(details(page), '影響（1〜5）').selectOption('5');
  await expect(table.getByRole('button').first()).toHaveText(/進捗の可視化/);
  await surface(page).getByRole('button', { name: '＋ 施策を追加' }).click();
  await field(details(page), '施策の名前').fill('通知のまとめ');
  await field(details(page), '施策の名前').press('Enter');
  await expect(table.getByRole('row').last()).toContainText('通知のまとめ');
  await field(details(page), '指標を追加').fill('見落とし');
  await field(details(page), '指標を追加').press('Enter');
  await field(details(page), '基準値').fill('とても多い');
  await field(details(page), '基準値').press('Enter');
  await expect(details(page).getByText('基準値は数値で入力してください')).toBeVisible();
  await field(details(page), '基準値').fill('12');
  await field(details(page), '基準値').press('Enter');
  await expect(table.getByRole('row').last()).toContainText('見落とし: 12（推定） → 未設定');
  await expect(details(page).getByText('発見につなぐと、根拠と原文までたどれます')).toBeVisible();
  await details(page)
    .getByRole('checkbox', { name: /通知の量が/ })
    .check();

  // Action → finding → evidence → original words.
  const trace = details(page).getByRole('region', { name: '根拠をたどる' });
  await expect(trace.getByText('通知が多く重要なものを見落とす')).toBeVisible();
  await trace.getByRole('button', { name: '原文を開く' }).click();
  await expect(surface(page).getByRole('heading', { level: 2 })).toHaveText('インタビュー');
  await expect(region(page, 'インタビュー記録').locator('[aria-current]')).toContainText(
    '通知が多く重要なものを見落とす',
  );
  await expect(region(page, 'インタビュー記録').locator('[aria-current]')).toBeFocused();
});

test('versions: V1, rebinding and merging, V2, reload, Undo/Redo and going back to V1 (R07)', async ({
  page,
}) => {
  const first = await save(page, 1);
  await showView(page, 'アフィニティマップ');
  const old = region(page, 'テーマ 進捗の把握')
    .getByRole('article')
    .filter({ hasText: '承認がどこで止まったか' });
  await old.getByRole('button', { name: /承認がどこで/ }).click();
  await details(page).getByRole('button', { name: '付け替えを確認' }).click();
  await details(page).getByRole('button', { name: '同じ観察として付け替える' }).click();
  await choice(old, '移動先').selectOption({ label: '通知の負担' });
  await region(page, 'テーマ 入力の重複')
    .getByRole('button', { name: '入力の重複', exact: true })
    .click();
  await choice(details(page), '統合先').selectOption({ label: '通知の負担' });
  await details(page).getByRole('button', { name: '「通知の負担」に統合' }).click();
  await expect(hostStatus(page)).toHaveText('未保存の変更があります');
  const second = await save(page, 2);
  expect(second.versions[0]).toEqual(first.versions[0]);
  expect(second.versions[1]!.content.themes).toHaveLength(2);
  for (const version of second.versions)
    expect(await contentHash(version.content)).toBe(version.contentHash);

  await page.reload();
  await showView(page, 'アフィニティマップ');
  await expect(region(page, 'テーマ 入力の重複')).toHaveCount(0);
  await region(page, 'テーマ 通知の負担').getByRole('button', { name: '発見を作る' }).click();
  await expect(region(page, '発見の一覧').getByRole('listitem')).toHaveCount(4);
  await undo(page).click();
  await expect(region(page, '発見の一覧').getByRole('listitem')).toHaveCount(3);
  await redo(page).click();
  await expect(region(page, '発見の一覧').getByRole('listitem')).toHaveCount(4);

  await restore(page, 1);
  await showView(page, 'アフィニティマップ');
  await expect(region(page, 'テーマ 入力の重複')).toBeVisible();
  expect(await contentHash(await draft(page))).toBe(first.versions[0]!.contentHash);
  // The saved versions stay as they were.
  expect((await stored(page)).versions).toEqual(second.versions);
});

test('a failed save keeps the edit, says so and can be tried again (R07)', async ({ page }) => {
  await save(page, 1);
  await field(region(page, '調査の目的'), '調査名').fill('消えない変更');
  await (await menu(page)).getByRole('checkbox', { name: '保存の失敗を模擬' }).check();
  await menu(page, false);
  await page.getByRole('button', { name: '版を保存' }).click();
  await expect(hostError(page)).toContainText('保存に失敗しました');
  await expect(hostStatus(page)).toHaveText('未保存の変更があります');
  await expect(field(region(page, '調査の目的'), '調査名')).toHaveValue('消えない変更');
  expect((await stored(page)).versions).toHaveLength(1);
  await (await menu(page)).getByRole('checkbox', { name: '保存の失敗を模擬' }).uncheck();
  await menu(page, false);
  expect((await save(page, 2)).draft.content.study.title).toBe('消えない変更');
});

test('the selected question keeps its version, and looking around changes nothing (N03, N08)', async ({
  page,
}) => {
  const sheet = region(page, '質問票');
  await sheet.getByRole('button', { name: '次の版を作る' }).click();
  const { questionSets } = await draft(page);
  const selected = () =>
    page.evaluate(() => JSON.parse(document.documentElement.dataset.selection!));
  const before = await contentHash(await draft(page));
  // Both versions have a question Q03; only the version tells them apart.
  for (const [index, set] of questionSets.entries()) {
    await choice(sheet, '版').selectOption({ index });
    await sheet.getByRole('button', { name: /^問3 / }).click();
    expect(await selected()).toMatchObject([{ elementId: 'Q03', pageId: set.id }]);
    for (const view of researchViews) await showView(page, view);
    await showView(page, '質問票');
    expect(await selected()).toMatchObject([{ elementId: 'Q03', pageId: set.id }]);
  }
  expect(await contentHash(await draft(page))).toBe(before);
});

test('Undo of a publish or a rebind does not put the selection on another element (R02)', async ({
  page,
}) => {
  const selected = () =>
    page.evaluate(() => JSON.parse(document.documentElement.dataset.selection ?? '[]'));
  const sheet = region(page, '質問票');
  await sheet.getByRole('button', { name: '次の版を作る' }).click();
  await sheet.getByRole('button', { name: /^問3 / }).click();
  await sheet.getByRole('button', { name: 'この版を確定' }).click();
  const published = (await draft(page)).questionSets[1]!.id;
  expect(await selected()).toMatchObject([{ elementId: 'Q03', pageId: published }]);
  await undo(page).click();
  // The version of that ID is gone, so nothing is selected; the first version has a Q03 too.
  expect(await selected()).toEqual([]);
  await expect(details(page).getByText('一覧や表の項目を選ぶと')).toBeVisible();
  await expect(sheet.getByText('下書き', { exact: true })).toBeVisible();
  await undo(page).click();

  await showView(page, 'アフィニティマップ');
  await region(page, 'テーマ 進捗の把握')
    .getByRole('button', { name: /承認がどこで止まったか/ })
    .click();
  const [old] = (await selected()) as { elementId: string }[];
  await details(page).getByRole('button', { name: '付け替えを確認' }).click();
  await details(page).getByRole('button', { name: '同じ観察として付け替える' }).click();
  expect((await draft(page)).evidence[1]!.anchor).toBe(old!.elementId);
  expect(await selected()).toMatchObject([{ elementId: (await draft(page)).evidence[1]!.id }]);
  await undo(page).click();
  expect(await selected()).toEqual([]);
  expect((await draft(page)).evidence[1]!.id).toBe(old!.elementId);
});

test('a native file is checked whole, with the element and the reason (R08)', async ({ page }) => {
  const good = await save(page, 1);
  const input = page.locator('.host-menu input[type=file]');
  const load = async (text: string) => {
    await menu(page);
    await input.setInputFiles({
      name: 'research.json',
      mimeType: 'application/json',
      buffer: Buffer.from(text),
    });
  };
  await load('{ broken');
  await expect(hostError(page)).toBeVisible();
  for (const place of ['draft', 'version'] as const) {
    const bad = structuredClone(good);
    const content = place === 'draft' ? bad.draft.content : bad.versions[0]!.content;
    content.responses[0]!.answers = [{ questionId: 'Q01', value: 5 }];
    if (place === 'version')
      bad.versions[0] = { ...bad.versions[0]!, contentHash: await contentHash(content) };
    await load(JSON.stringify(bad));
    await expect(hostError(page)).toContainText(content.responses[0]!.id);
    await expect(hostError(page)).toContainText('IDが内容と一致しません');
  }
  const newer = structuredClone(good) as unknown as {
    draft: { content: { schemaVersion: number } };
  };
  newer.draft.content.schemaVersion = 2;
  await load(JSON.stringify(newer));
  await expect(hostError(page)).toContainText(/schema|版/i);
  expect((await stored(page)).draft).toEqual(good.draft);
  await load(JSON.stringify(good));
  await expect(hostStatus(page)).toHaveText('ファイルを開きました');
});

test('a proposal is previewed, applied once, refused when stale, and can be dropped (R10)', async ({
  page,
}) => {
  await showView(page, '施策優先順位');
  const title = { type: 'order', collection: 'themes', ids: ['T3', 'T1', 'T2'] };
  const shown = page.getByRole('region', { name: '提案の確認' });
  const before = await contentHash(await draft(page));
  await propose(page, [title]);
  await expect(shown).toContainText('調査の設定');
  expect(await contentHash(await draft(page))).toBe(before);
  await shown.getByRole('button', { name: '提案を却下' }).click();
  await expect(shown).toHaveCount(0);
  await expect(undo(page)).toBeDisabled();

  await propose(page, [title]);
  await shown.getByRole('button', { name: '提案を適用' }).click();
  await expect(hostStatus(page)).toHaveText('提案を適用しました');
  expect((await draft(page)).themes.map((t) => t.id)).toEqual(['T3', 'T1', 'T2']);
  await undo(page).click();
  expect(await contentHash(await draft(page))).toBe(before);

  await propose(page, [title]);
  await surface(page).getByRole('button', { name: '＋ 施策を追加' }).click();
  await shown.getByRole('button', { name: '提案を適用' }).click();
  await expect(hostError(page)).toContainText('提案の後に内容が変わりました');
  expect((await draft(page)).themes.map((t) => t.id)).toEqual(['T1', 'T2', 'T3']);
  expect((await draft(page)).actions.at(-1)!.title).toBe('新しい施策');
  await shown.getByRole('button', { name: '提案を却下' }).click();

  // Rebinding shows the words around the quote, before anything is applied.
  const content = await draft(page);
  const evidence = content.evidence[1]!;
  await propose(page, [
    {
      type: 'rebind',
      evidenceId: evidence.id,
      transcriptId: content.transcripts[4]!.id,
      segmentId: 's2',
      start: evidence.source.start,
      end: evidence.source.end,
    },
  ]);
  await expect(shown).toContainText('発言の文脈');
  await shown.getByRole('button', { name: '提案を却下' }).click();
  // The selected element goes with a proposal that removes it.
  await surface(page)
    .getByRole('button', { name: /新しい施策$/ })
    .click();
  await propose(page, [{ type: 'remove', collection: 'actions', id: content.actions.at(-1)!.id }]);
  await shown.getByRole('button', { name: '提案を適用' }).click();
  await expect(details(page).getByText('一覧や表の項目を選ぶと')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.dataset.selection)).toBe('[]');

  await propose(page, [
    { type: 'put', collection: 'responses', item: { ...content.responses[0], answers: [] } },
  ]);
  await expect(hostError(page)).toContainText('IDが内容と一致しません');
  await expect(shown).toHaveCount(0);
});

test('a prepared edit does not survive Undo (R06)', async ({ page }) => {
  await showView(page, '集計ダッシュボード');
  const name = field(region(page, '名前付き集計'), '今の条件に名前を付けて保存');
  await name.fill('一つ目');
  await name.press('Enter');
  const people = region(page, 'CSVの取り込みと出力').getByRole('group', {
    name: '参加者CSVの取り込み',
  });
  await people
    .locator('input[type=file]')
    .setInputFiles(csvFile('people.csv', 'participant_id,pseudonym\r\nP13,参加者 P13\r\n'));
  await expect(people.getByText('参加者 1名を追加します')).toBeVisible();
  await undo(page).click();
  await people.getByRole('button', { name: '取り込む' }).click();
  await expect(page.getByText(/内容が変わりました/).first()).toBeVisible();
  await expect(redo(page)).toBeEnabled();
  expect((await draft(page)).participants).toHaveLength(12);
});

const picks = ':is(.research-item,.research-segment,.research-quote,.research-entry,tbody button)';
/** Where every choice and check box writes. The others only change what is shown. */
const writing: Partial<Record<ResearchViewName, Record<string, (page: Page) => Locator>>> = {
  アフィニティマップ: {
    cards: (page) => region(page, 'テーマ 入力の重複').getByRole('article'),
    details: (page) => details(page),
  },
  ジャーニーマップ: { details: (page) => details(page) },
  ペルソナ: { card: (page) => region(page, 'ペルソナ') },
  施策優先順位: { details: (page) => details(page) },
};
test('a prepared edit does not survive an adopted proposal or a restored version (R06)', async ({
  page,
}) => {
  await save(page, 1);
  await showView(page, '集計ダッシュボード');
  const people = region(page, 'CSVの取り込みと出力').getByRole('group', {
    name: '参加者CSVの取り込み',
  });
  const choose = async () => {
    await people
      .locator('input[type=file]')
      .setInputFiles(csvFile('people.csv', 'participant_id,pseudonym\r\nP13,参加者 P13\r\n'));
    await expect(people.getByText('参加者 1名を追加します')).toBeVisible();
  };
  await choose();
  await propose(page, [{ type: 'order', collection: 'themes', ids: ['T3', 'T1', 'T2'] }]);
  await page
    .getByRole('region', { name: '提案の確認' })
    .getByRole('button', { name: '提案を適用' })
    .click();
  await people.getByRole('button', { name: '取り込む' }).click();
  await expect(hostError(page)).toContainText('内容が変わりました');
  const kept = await draft(page);
  expect(kept.participants).toHaveLength(12);
  expect(kept.themes.map((t) => t.id)).toEqual(['T3', 'T1', 'T2']);
  await people.getByRole('button', { name: '取り消す' }).click();

  await choose();
  await restore(page, 1);
  await people.getByRole('button', { name: '取り込む' }).click();
  await expect(hostError(page)).toContainText('内容が変わりました');
  expect((await draft(page)).participants).toHaveLength(12);
});

test('inputs confirmed together become one edit, or none of them (R06, R09)', async ({ page }) => {
  await showView(page, 'アフィニティマップ');
  await region(page, '発見の一覧')
    .getByRole('button', { name: /進み具合が見えにくい/ })
    .click();
  const [statement, qualification] = [
    field(details(page), '発見の文'),
    field(details(page), '限定条件'),
  ];
  const before = await draft(page);
  await qualification.fill('');
  await statement.fill('承認の進み具合を知る手段がない。');
  // Counter-evidence needs the limits in words, so neither text is taken, by any way of leaving.
  const refused = async () => {
    await expect(refusal(page)).toHaveText(/限定条件が必要です/);
    await expect(qualification).toHaveValue('');
    await expect(statement).toHaveValue('承認の進み具合を知る手段がない。');
    await expect(undo(page)).toBeDisabled();
  };
  // The button is pressed without leaving the field first, as a shortcut of the Host would.
  const press = (button: Locator) =>
    button.evaluate((node) => (node as HTMLButtonElement | HTMLInputElement).click());
  const saving = page.getByRole('button', { name: '版を保存', exact: true });
  await press(saving);
  await expect(hostError(page)).toContainText('限定条件が必要です');
  await refused();
  await statement.focus();
  await press(page.locator('.host-menu').getByLabel('閲覧専用'));
  await refused();
  await statement.focus();
  await press(
    page
      .getByRole('navigation', { name: '調査のビュー' })
      .getByRole('button', { name: 'ペルソナ', exact: true }),
  );
  await expect(surface(page).getByRole('heading', { level: 2 })).toHaveText('アフィニティマップ');
  await refused();
  expect(await draft(page)).toEqual(before);

  // As a hypothesis it needs no limits: both texts are stored, and one Undo takes both back.
  await choice(details(page), '主張').selectOption({ label: '仮説' });
  await statement.fill('進み具合を知る手段が足りない。');
  await press(saving);
  await expect(hostStatus(page)).toHaveText('第1版を保存しました');
  expect((await stored(page)).draft.content.findings[1]).toMatchObject({
    claim: 'hypothesis',
    statement: '進み具合を知る手段が足りない。',
    qualification: '',
  });
  await undo(page).click();
  const back = (await draft(page)).findings[1]!;
  expect(back.qualification).toBe(before.findings[1]!.qualification);
  expect(back.statement).not.toBe('進み具合を知る手段が足りない。');
});

test('refused text stays on the screen when another element is chosen, and no one is replaced (R06)', async ({
  page,
}) => {
  await showView(page, '施策優先順位');
  const table = surface(page).getByRole('group', { name: '施策の表' });
  await table.getByRole('button', { name: /入力の再利用/ }).click();
  const baseline = field(details(page), '基準値');
  await baseline.fill('多い');
  await table.getByRole('button', { name: /通知の設定/ }).click();
  await expect(field(details(page), '施策の名前')).toHaveValue('入力の再利用');
  await expect(baseline).toHaveValue('多い');
  await expect(baseline).toBeFocused();
  await expect(refusal(page)).toHaveText('基準値は数値で入力してください');
  await baseline.press('Escape');
  await table.getByRole('button', { name: /通知の設定/ }).click();
  await expect(field(details(page), '施策の名前')).toHaveValue('通知の設定');

  await showView(page, 'インタビュー');
  const people = region(page, '参加者と属性');
  await field(people, '参加者ID').fill('P01 ');
  await field(people, '仮名').fill('別の人');
  await people.getByRole('button', { name: '参加者を追加' }).click();
  await expect(people.locator('[role=alert]')).toContainText('P01: 既にあります');
  await expect(field(people, '仮名')).toHaveValue('別の人');
  await expect(undo(page)).toBeDisabled();
  await field(people, '参加者ID').fill(' P13 ');
  await people.getByRole('button', { name: '参加者を追加' }).click();
  const { participants } = await draft(page);
  expect(participants).toHaveLength(13);
  expect(participants.at(-1)).toMatchObject({ id: 'P13', pseudonym: '別の人' });
});

test('a pasted transcript and an unfinished reason stay when something else is chosen', async ({
  page,
}) => {
  await showView(page, 'インタビュー');
  const record = region(page, 'インタビュー記録');
  const list = region(page, 'インタビュー一覧');
  await list.getByRole('button', { name: /P01/ }).click();
  await record.getByText('訂正した記録を貼り付ける').click();
  const paste = record.getByRole('form', { name: '記録の貼り付け' });
  const text = paste.getByRole('textbox');
  await text.fill('P01: 訂正した発言です。');
  const other = list.getByRole('button', { name: /P03/ });
  await other.click();
  await expect(record.getByRole('heading', { level: 3 })).toContainText('P01');
  await expect(text).toHaveValue('P01: 訂正した発言です。');
  await expect(text).toBeFocused();
  // Reading the record while the text waits is fine. The preview holds the interview as well.
  await record.getByRole('button', { name: /^00:42/ }).click();
  await expect(field(details(page), '原文')).toBeVisible();
  await paste.getByRole('button', { name: '内容を確認' }).click();
  await other.click();
  await paste.getByRole('button', { name: 'この記録を追加' }).click();
  await expect(record.getByText('第2版（現在）')).toBeAttached();
  await other.click();
  await expect(record.getByRole('heading', { level: 3 })).toContainText('P03');
  const { transcripts } = await draft(page);
  expect(transcripts.at(-1)!.segments[0]!.text).toBe('訂正した発言です。');

  await showView(page, '集計ダッシュボード');
  await surface(page).getByText('回答票の一覧（12件）').click();
  await surface(page).getByRole('button', { name: /^R-01/ }).click();
  await details(page)
    .getByRole('button', { name: /使いやすさを評価/ })
    .click();
  const why = field(details(page), '除外する理由');
  await why.fill('本人に確認中');
  await surface(page).getByRole('button', { name: /^R-02/ }).click();
  await expect(why).toHaveValue('本人に確認中');
  await why.press('Escape');
  await surface(page).getByRole('button', { name: /^R-02/ }).click();
  await expect(why).toHaveCount(0);
});

/** Open the action that has a baseline and a target, and leave a text that is not a number. */
async function refusedBaseline(page: Page) {
  await showView(page, '施策優先順位');
  await surface(page)
    .getByRole('group', { name: '施策の表' })
    .getByRole('button', { name: /入力の再利用/ })
    .click();
  const baseline = field(details(page), '基準値');
  await baseline.fill('多い');
  return { baseline, target: field(details(page), '目標') };
}
const viewButton = (page: Page, name: ResearchViewName) =>
  page.getByRole('navigation', { name: '調査のビュー' }).getByRole('button', { name, exact: true });

test('typing goes on in the field that was chosen after a view was held back (N05)', async ({
  page,
}) => {
  const { baseline, target } = await refusedBaseline(page);
  await viewButton(page, 'ペルソナ').click();
  await expect(baseline).toBeFocused();
  await expect(refusal(page)).toHaveText('基準値は数値で入力してください');
  await target.click();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('250', { delay: 20 });
  await expect(target).toBeFocused();
  await expect(target).toHaveValue('250');
  await expect(baseline).toHaveValue('多い');
  await expect(undo(page)).toBeDisabled();
  await page.keyboard.press('Enter');
  expect((await draft(page)).actions[0]!.measures[0]).toMatchObject({
    target: 250,
    baseline: { value: 3 },
  });
  // Trying again is one press, and Escape lets the view follow.
  await viewButton(page, 'ペルソナ').click();
  await expect(baseline).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(surface(page).getByRole('heading', { level: 2 })).toHaveText('ペルソナ');

  await showView(page, 'インタビュー');
  const record = region(page, 'インタビュー記録');
  await record.getByText('訂正した記録を貼り付ける').click();
  const paste = record.getByRole('form', { name: '記録の貼り付け' }).getByRole('textbox');
  await paste.fill('P01: 訂正');
  await viewButton(page, 'ペルソナ').click();
  await expect(paste).toBeFocused();
  const code = field(region(page, 'コード'), 'コードを追加');
  await code.click();
  await page.keyboard.type('approval', { delay: 20 });
  await expect(code).toHaveValue('approval');
  await expect(paste).toHaveValue('P01: 訂正');
  await page.keyboard.press('Enter');
  expect((await draft(page)).codes.at(-1)!.label).toBe('approval');
  // A closed section opens again to show what holds the interview.
  await record.getByText('訂正した記録を貼り付ける').click();
  await expect(paste).toBeHidden();
  await region(page, 'インタビュー一覧').getByRole('button', { name: /P03/ }).click();
  await expect(paste).toBeFocused();
  await expect(record.locator('[role=alert]')).toContainText('Escで取り消してください');
});

test('one refusal keeps every field as typed, whichever comes first (N04)', async ({ page }) => {
  const { baseline, target } = await refusedBaseline(page);
  const name = field(details(page), '施策の名前');
  const save = () =>
    page
      .getByRole('button', { name: '版を保存', exact: true })
      .evaluate((node) => (node as HTMLButtonElement).click());
  // Typed before and after the refused field; none is left by hand before the save.
  await name.fill('新しい名前');
  await save();
  await expect(hostError(page)).toContainText('基準値は数値で入力してください');
  await target.focus();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('77');
  await save();
  await expect(baseline).toBeFocused();
  await expect(name).toHaveValue('新しい名前');
  await expect(target).toHaveValue('77');
  await expect(undo(page)).toBeDisabled();
  expect((await draft(page)).actions[0]).toMatchObject({
    title: '入力の再利用',
    measures: [{ target: 1 }],
  });
  await baseline.fill('5');
  await save();
  await expect(hostStatus(page)).toHaveText('第1版を保存しました');
  expect((await stored(page)).draft.content.actions[0]).toMatchObject({
    title: '新しい名前',
    measures: [{ baseline: { value: 5 }, target: 77 }],
  });
  await undo(page).click();
  await expect(undo(page)).toBeDisabled();
  await expect(name).toHaveValue('入力の再利用');
});

test('refused text holds what would replace its field, in every view', async ({ page }) => {
  const long = 'あ'.repeat(4001);
  // Another persona would take the limitations away.
  await showView(page, 'ペルソナ');
  await surface(page).getByText('ペルソナを追加', { exact: true }).first().click();
  await field(region(page, 'ペルソナの選択'), '名前').fill('承認する人');
  await region(page, 'ペルソナの選択')
    .getByRole('button', { name: 'ペルソナを追加', exact: true })
    .click();
  const persona = choice(region(page, 'ペルソナの選択'), 'ペルソナ');
  const limits = field(region(page, '限界'), '限界（このペルソナで言えないこと）');
  await limits.fill(long);
  await persona.selectOption({ index: 0 });
  await expect(limits).toHaveValue(long);
  await expect(limits).toBeFocused();
  await expect(persona.locator('option:checked')).toHaveText('承認する人');
  await limits.press('Escape');
  await persona.selectOption({ index: 0 });
  await expect(persona.locator('option:checked')).toHaveText('申請業務の利用者');

  // A stage typed for one journey is not added to another one.
  await showView(page, 'ジャーニーマップ');
  await surface(page).getByText('ジャーニーを追加', { exact: true }).first().click();
  const add = surface(page).getByRole('form').first();
  await add.getByRole('textbox').first().fill('別のジャーニー');
  await add.getByRole('button').last().click();
  const journey = choice(surface(page), 'ジャーニー');
  await expect(journey.locator('option:checked')).toHaveText('別のジャーニー');
  const stage = field(region(page, 'ジャーニーマップ'), 'ステージを追加');
  await stage.fill(long);
  await journey.selectOption({ index: 0 });
  await expect(journey.locator('option:checked')).toHaveText('別のジャーニー');
  await expect(stage).toHaveValue(long);
  await stage.press('Escape');

  // Publishing and rebinding give the element a new ID, and with it new fields.
  await showView(page, '質問票');
  const sheet = region(page, '質問票');
  await sheet.getByRole('button', { name: '次の版を作る' }).click();
  await sheet.getByRole('button', { name: /^問1 / }).click();
  const max = field(details(page), '最大');
  await max.fill('5点');
  const publish = sheet.getByRole('button', { name: 'この版を確定' });
  await publish.click();
  await expect(sheet.locator('[role=alert]')).toContainText('最大の入力を確定するか');
  await expect(max).toHaveValue('5点');
  await expect(max).toBeFocused();
  expect((await draft(page)).questionSets[1]!.state).toBe('draft');
  await max.press('Escape');
  await publish.click();
  expect((await draft(page)).questionSets[1]!.state).toBe('published');

  await showView(page, 'アフィニティマップ');
  await region(page, 'テーマ 進捗の把握')
    .getByRole('button', { name: /承認がどこで止まったか/ })
    .click();
  const memo = field(details(page), 'メモ');
  await memo.fill(long);
  await memo.blur();
  await details(page).getByRole('button', { name: '付け替えを確認' }).click();
  await details(page).getByRole('button', { name: '同じ観察として付け替える' }).click();
  await expect(memo).toHaveValue(long);
  await expect(memo).toBeFocused();
  expect((await draft(page)).evidence[1]!.anchor).toBeUndefined();
  await memo.press('Escape');

  // Another named view does not lend its conditions to the one that stays open.
  await showView(page, '集計ダッシュボード');
  const views = region(page, '名前付き集計');
  await views.getByRole('button', { name: /^満足度の分布/ }).click();
  await field(details(page), '集計の名前').fill(long);
  await views.getByRole('button', { name: /^部署別の困る場面/ }).click();
  await expect(choice(region(page, '集計条件'), 'クロス軸')).toHaveValue('');
  await expect(details(page).getByRole('button', { name: '今の条件で更新' })).toBeDisabled();
});

test('an exported CSV comes back as it was only when it is said to be from this Editor (R11)', async ({
  page,
}) => {
  await showView(page, '集計ダッシュボード');
  const people = region(page, 'CSVの取り込みと出力').getByRole('group', {
    name: '参加者CSVの取り込み',
  });
  for (const [own, name] of [
    [false, "'=1+1"],
    [true, '=1+1'],
  ] as const) {
    await people.getByRole('checkbox', { name: 'このEditorが出力したCSV' }).setChecked(own);
    await people
      .locator('input[type=file]')
      .setInputFiles(csvFile('people.csv', "participant_id,pseudonym\r\nP13,'=1+1\r\n"));
    await people.getByRole('button', { name: '取り込む' }).click();
    await expect(people.getByRole('button', { name: '取り込む' })).toHaveCount(0);
    expect((await draft(page)).participants.at(-1)!.pseudonym).toBe(name);
    if (own) expect(await downloaded(page, '参加者CSVを出力')).toContain("P13,'=1+1");
    await undo(page).click();
  }
});

test('rebinding into evidence that exists says which findings it reopens (R22)', async ({
  page,
}) => {
  await showView(page, 'アフィニティマップ');
  await region(page, '発見の一覧')
    .getByRole('button', { name: /進み具合が見えにくい/ })
    .click();
  await details(page).getByRole('button', { name: '確認した' }).click();
  await showView(page, 'インタビュー');
  await region(page, 'インタビュー一覧').getByRole('button', { name: /P02/ }).click();
  const quote = '承認がどこで止まったか分からない';
  await region(page, 'インタビュー記録')
    .getByRole('button', { name: new RegExp(quote) })
    .click();
  await selectText(field(details(page), '原文'), quote);
  await details(page).getByRole('button', { name: '＋ 選択範囲を根拠に追加' }).click();
  await showView(page, 'アフィニティマップ');
  await region(page, 'テーマ 進捗の把握')
    .getByRole('button', { name: new RegExp(quote) })
    .click();
  const rebind = details(page).getByRole('region', { name: '旧版の根拠の付け替え' });
  await rebind.getByRole('button', { name: '付け替えを確認' }).click();
  await expect(rebind.locator('dl')).toContainText('確認が保たれる発見0件要再確認になる発見1件');
  await rebind.getByRole('button', { name: '同じ観察として付け替える' }).click();
  await expect(
    region(page, '発見の一覧').getByRole('button', { name: /進み具合が見えにくい/ }),
  ).toContainText('要再確認');
  expect((await draft(page)).evidence).toHaveLength(6);
});

test('read-only stops every entrance and still shows and exports (R09)', async ({ page }) => {
  await (await menu(page)).getByRole('checkbox', { name: '閲覧専用' }).check();
  await menu(page, false);
  const before = await contentHash(await draft(page));
  for (const view of researchViews) {
    await showView(page, view);
    for (const text of await surface(page).locator('details > summary').all())
      if (await text.isVisible()) await text.click();
    // Every field that writes is read-only or disabled; filters only change what is shown.
    const open = await surface(page)
      .locator('.research-main, .research-details')
      .locator('input:not([type=checkbox]):not([type=search]), textarea')
      .evaluateAll((nodes) =>
        nodes
          .filter((n) => !(n as HTMLInputElement).readOnly && !n.matches(':disabled'))
          .map((n) => n.outerHTML.slice(0, 120)),
      );
    expect(open, view).toEqual([]);
    const pick = surface(page).locator('.research-main').locator(picks).first();
    if (await pick.count()) await pick.click();
    for (const [name, within] of Object.entries(writing[view] ?? {})) {
      const controls = within(page).locator('select, input[type=checkbox]');
      expect(await controls.count(), `${view} ${name}`).toBeGreaterThan(0);
      for (const control of await controls.all())
        await expect(control, `${view} ${name}`).toBeDisabled();
    }
    const buttons = surface(page).getByRole('button', { name: /追加|削除|確定|統合|作る|除外/ });
    for (const button of await buttons.all())
      if (await button.isVisible()) await expect(button, view).toBeDisabled();
  }
  await showView(page, '質問票');
  await field(region(page, '調査の目的'), '調査名').focus();
  await page.keyboard.insertText('貼り付け');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await surface(page).getByRole('heading', { level: 2 }).click();
  await page.keyboard.press('Control+z');
  const box = await menu(page);
  await expect(box.getByRole('button', { name: '提案を確認' })).toBeDisabled();
  await menu(page, false);
  await expect(page.getByRole('button', { name: '版を保存' })).toBeDisabled();
  expect(await contentHash(await draft(page))).toBe(before);
  await showView(page, '施策優先順位');
  expect(await downloaded(page, '施策CSV')).toContain('入力の再利用');
});

test('Japanese composition is one edit, and Enter inside it does not confirm (R15)', async ({
  page,
}) => {
  const title = field(region(page, '調査の目的'), '調査名');
  await title.click();
  await title.selectText();
  const client = await page.context().newCDPSession(page);
  const compose = (text: string) =>
    client.send('Input.imeSetComposition', {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    });
  await compose('しんせい');
  await compose('申請');
  // The key that confirms a candidate reaches the page as part of the composition.
  await title.dispatchEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true });
  await expect(undo(page)).toBeDisabled();
  // Saving waits for the composition instead of taking half of it.
  await expect(title).toHaveValue('申請');
  await client.send('Input.insertText', { text: '申請の調査' });
  await expect(title).toHaveValue('申請の調査');
  await expect(undo(page)).toBeDisabled();
  await title.press('Enter');
  await expect(undo(page)).toBeEnabled();
  expect((await draft(page)).study.title).toBe('申請の調査');
  await undo(page).click();
  await expect(title).toHaveValue('申請業務の使いやすさ');
  // Escape gives back the stored text without an edit.
  await title.fill('途中');
  await title.press('Escape');
  await expect(title).toHaveValue('申請業務の使いやすさ');
  await expect(undo(page)).toBeDisabled();
});

test('keyboard alone reaches a view, an element, its fields and Undo (R14)', async ({ page }) => {
  const nav = page.getByRole('navigation', { name: '調査のビュー' });
  await nav.getByRole('button', { name: '質問票', exact: true }).focus();
  for (let i = 0; i < 7; i++) await page.keyboard.press('Tab');
  await expect(nav.getByRole('button', { name: '施策優先順位' })).toBeFocused();
  await page.keyboard.press('Enter');
  const table = surface(page).getByRole('group', { name: '施策の表' });
  const first = table.getByRole('button').first();
  for (let i = 0; i < 40 && !(await first.evaluate((n) => n === document.activeElement)); i++)
    await page.keyboard.press('Tab');
  await expect(first).toBeFocused();
  expect(await first.evaluate((n) => getComputedStyle(n).outlineStyle)).not.toBe('none');
  await page.keyboard.press('Enter');
  const name = field(details(page), '施策の名前');
  for (let i = 0; i < 40 && !(await name.evaluate((n) => n === document.activeElement)); i++)
    await page.keyboard.press('Tab');
  await expect(name).toBeFocused();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('Reuse');
  await page.keyboard.press('Enter');
  await expect(table.getByRole('button').first()).toHaveText(/Reuse/);
  await first.focus();
  await page.keyboard.press('Control+z');
  await expect(first).toHaveText(/入力の再利用/);
  await page.keyboard.press('Control+Shift+z');
  await expect(first).toHaveText(/Reuse/);
});

test('stored text is shown as text, never as markup (R16)', async ({ page }) => {
  const html = '<img src=x onerror="document.title=\'broken\'"><b>太字</b>';
  await field(region(page, '調査の目的'), '調査名').fill(html);
  await field(region(page, '調査の目的'), '調査名').press('Enter');
  await showView(page, 'アフィニティマップ');
  const add = field(surface(page), 'テーマを追加');
  await add.fill(html);
  await add.press('Enter');
  await expect(surface(page).getByRole('button', { name: html, exact: true })).toBeVisible();
  await expect(surface(page).locator('img, b')).toHaveCount(0);
  await expect(page).not.toHaveTitle('broken');
});

for (const [width, height] of [
  [1440, 900],
  [1100, 800],
  [900, 800],
  [640, 800],
  [390, 844],
  [320, 640],
] as const)
  test(`nothing overlaps or runs out at ${width}px, with and without a selection (R14)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    for (const view of researchViews) {
      await showView(page, view);
      expect(await overflowing(page), view).toEqual([]);
      const pick = surface(page)
        .locator(
          '.research-main :is(.research-item,.research-segment,.research-quote,.research-entry,tbody button)',
        )
        .first();
      if (await pick.count()) {
        await pick.scrollIntoViewIfNeeded();
        expect(await covered(page), view).toEqual([]);
        await pick.click();
        await details(page).scrollIntoViewIfNeeded();
        expect(await overflowing(page), `${view} selected`).toEqual([]);
        expect(await covered(page), `${view} selected`).toEqual([]);
      }
    }
  });

test('adding a version or a sheet keeps a refused name on the screen', async ({ page }) => {
  const long = 'あ'.repeat(4001);
  const sheet = region(page, '質問票');
  const name = field(sheet, '質問票の名前');
  const sets = (await draft(page)).questionSets.length;
  for (const [i, add] of ['次の版を作る', '質問票を追加'].entries()) {
    await name.fill(long);
    await sheet.getByRole('button', { name: add }).click();
    await expect(name).toHaveValue(long);
    await expect(name).toBeFocused();
    await expect(sheet.locator('[role=alert]').first()).toBeVisible();
    await name.press('Escape');
    expect((await draft(page)).questionSets).toHaveLength(sets + i + 1);
  }
});

test('a preview of new conditions ends when the conditions change', async ({ page }) => {
  await showView(page, '集計ダッシュボード');
  const conditions = region(page, '集計条件');
  await region(page, '名前付き集計')
    .getByRole('button', { name: /^満足度の分布/ })
    .click();
  const before = (await draft(page)).namedViews;
  const base = choice(conditions, '割合の分母');
  await base.selectOption('target');
  const update = details(page).getByRole('button', { name: '今の条件で更新' });
  const confirm = details(page).getByRole('button', { name: '条件を更新', exact: true });
  await update.click();
  await expect(confirm).toBeVisible();
  await choice(conditions, 'クロス軸').selectOption('a:department');
  await expect(confirm).toBeHidden();
  // It stays closed when the conditions come back.
  await choice(conditions, 'クロス軸').selectOption('');
  await expect(confirm).toBeHidden();
  await choice(conditions, 'クロス軸').selectOption('a:department');
  await update.click();
  await confirm.click();
  expect((await draft(page)).namedViews).toEqual(
    before.map((v) =>
      v.label === '満足度の分布'
        ? { ...v, base: 'target', crossBy: { attribute: 'department' } }
        : v,
    ),
  );
});

test('two ends that are only valid together are confirmed together', async ({ page }) => {
  const sheet = region(page, '質問票');
  await sheet.getByRole('button', { name: '次の版を作る' }).click();
  await sheet.getByRole('button', { name: /^問1 / }).click();
  const min = field(details(page), '最小');
  const max = field(details(page), '最大');
  await min.fill('20');
  await min.press('Tab');
  await expect(refusal(page)).toBeVisible();
  await max.fill('25');
  await max.press('Enter');
  await expect(refusal(page)).toHaveCount(0);
  const scale = async () => (await draft(page)).questionSets.at(-1)!.questions[0]!.scale;
  expect(await scale()).toMatchObject({ min: 20, max: 25 });
  await undo(page).click();
  expect(await scale()).toMatchObject({ min: 1, max: 5 });

  // Another format would take the field away, so refused text holds it.
  await max.fill('5点');
  const format = choice(details(page), '回答の形式');
  await format.selectOption('text');
  await expect(format).toHaveValue('scale');
  await expect(max).toHaveValue('5点');
  await expect(max).toBeFocused();
  await max.press('Escape');
  await format.selectOption('text');
  await expect(max).toBeHidden();
});

/** A press as long as a person's, during which nothing may move. */
async function press(page: Page, button: Locator) {
  await button.scrollIntoViewIfNeeded();
  const at = (await button.boundingBox())!;
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(120);
  expect((await button.boundingBox())!.y).toBe(at.y);
  await page.mouse.up();
}

test('the reason follows the refused field, and a press after it is not lost', async ({ page }) => {
  const { baseline, target } = await refusedBaseline(page);
  await target.fill('少し');
  await viewButton(page, 'ペルソナ').click();
  const status = surface(page).locator('.research-heading [role=status]');
  await expect(status).toContainText('基準値は数値で');
  await expect(baseline).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(status).toContainText('目標は数値で');
  await expect(status).not.toContainText('基準値');
  await expect(target).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(surface(page).getByRole('heading', { level: 2 })).toHaveText('ペルソナ');
});

test('a refusal around a drag gives its reason at once', async ({ page }) => {
  await showView(page, 'アフィニティマップ');
  const theme = (name: string) => region(page, `テーマ ${name}`);
  await field(surface(page), 'テーマを追加').fill('あ'.repeat(4001));
  const cards = theme('通知の負担').locator('.research-draggable');
  const before = await cards.count();
  await theme('進捗の把握').locator('.research-draggable').first().dragTo(theme('通知の負担'));
  await expect(cards).toHaveCount(before + 1);
  await expect(surface(page).locator('.research-main [role=alert]')).toBeVisible();
});

test('Undo returns to the questionnaire that was shown before', async ({ page }) => {
  const sheet = region(page, '質問票');
  const version = choice(sheet, '版').locator('option:checked');
  const first = (await version.textContent())!;
  await sheet.getByRole('button', { name: '質問票を追加' }).click();
  await expect(version).toHaveText(/^新しい質問票/);
  await choice(sheet, '版').selectOption({ label: first });
  await sheet.getByRole('button', { name: '次の版を作る' }).click();
  const next = (await version.textContent())!;
  expect(next).toContain('次の版');
  await sheet.getByRole('button', { name: 'この版を確定' }).click();
  await expect(version).toHaveText(/確定）$/);
  await undo(page).click();
  await expect(version).toHaveText(next);
  await undo(page).click();
  await expect(version).toHaveText(first);
});

test('a proposal is not adopted over unfinished text', async ({ page }) => {
  const name = field(region(page, '質問票'), '質問票の名前');
  await propose(page, [
    {
      type: 'put',
      collection: 'questionSets',
      item: { id: 'proposed', label: '提案', state: 'draft', questions: [] },
    },
  ]);
  await name.fill('あ'.repeat(4001));
  await page.getByRole('button', { name: '提案を適用', exact: true }).click();
  await expect(hostError(page)).toContainText('Escで取り消してください');
  await expect(name).toHaveValue('あ'.repeat(4001));
  await name.press('Escape');
  await page.getByRole('button', { name: '提案を適用', exact: true }).click();
  await expect(hostStatus(page)).toHaveText('提案を適用しました');
  await expect(name).toHaveValue('提案');
});

test('a refused name does not swallow the press that follows it', async ({ page }) => {
  const title = field(region(page, '調査の目的'), '調査名');
  const sets = (await draft(page)).questionSets.length;
  await title.fill('あ'.repeat(4001));
  await press(page, region(page, '質問票').getByRole('button', { name: '質問票を追加' }));
  await expect(region(page, '調査の目的').locator('[role=alert]')).toBeVisible();
  expect((await draft(page)).questionSets).toHaveLength(sets + 1);
});

test('the same number in another form is not an edit', async ({ page }) => {
  const { baseline } = await refusedBaseline(page);
  for (const same of ['３', '3.0']) {
    await baseline.fill(same);
    await baseline.press('Enter');
    await expect(baseline).toHaveValue('3');
    await expect(undo(page)).toBeDisabled();
  }
  await baseline.fill('４');
  await baseline.press('Enter');
  await expect(baseline).toHaveValue('4');
  await expect(undo(page)).toBeEnabled();
});

test('restoring a version waits for refused text', async ({ page }) => {
  await save(page, 1);
  const name = field(region(page, '質問票'), '質問票の名前');
  await name.fill('あ'.repeat(4001));
  await (await menu(page)).getByRole('button', { name: '第1版に戻す' }).click();
  await expect(hostError(page)).toContainText('質問票の名前');
  await expect(name).toHaveValue('あ'.repeat(4001));
  await name.press('Escape');
  await restore(page, 1);
});

test('valid text does not swallow the press that follows it', async ({ page }) => {
  const add = (scope: Locator, label: string, text: string) => field(scope, label).fill(text);
  await add(surface(page), '仮説を追加', '承認の遅れが不満を生む');
  await press(page, region(page, '質問票').getByRole('button', { name: '質問票を追加' }));
  let now = await draft(page);
  expect(now.study.hypotheses.at(-1)!.text).toBe('承認の遅れが不満を生む');
  expect(now.questionSets.at(-1)!.label).toBe('新しい質問票');

  await showView(page, 'インタビュー');
  await add(region(page, 'コード'), 'コードを追加', '承認');
  const person = region(page, '参加者と属性').getByRole('button', { name: /P03/ }).first();
  await press(page, person);
  await expect(person).toHaveAttribute('aria-current', 'true');
  expect((await draft(page)).codes.at(-1)!.label).toBe('承認');

  await refusedBaseline(page);
  await field(details(page), '基準値').press('Escape');
  const actions = (await draft(page)).actions.length;
  await add(details(page), '指標を追加', '問い合わせ件数');
  await press(page, details(page).getByRole('button', { name: '施策を削除' }));
  now = await draft(page);
  expect(now.actions).toHaveLength(actions - 1);
  // The measure and the removal are two steps.
  await undo(page).click();
  expect((await draft(page)).actions[0]!.measures.at(-1)!.name).toBe('問い合わせ件数');
});

test('a choice from a list right after typing is kept, after the text', async ({ page }) => {
  await refusedBaseline(page);
  await field(details(page), '基準値').fill('7');
  // A real pointer sends no mouseup before the choice is made.
  const basis = choice(details(page), '基準値の種類');
  await basis.scrollIntoViewIfNeeded();
  const at = (await basis.boundingBox())!;
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  await page.mouse.down();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await page.mouse.up();
  await expect(basis).toHaveValue('measured');
  const baseline = async () => (await draft(page)).actions[0]!.measures[0]!.baseline;
  expect(await baseline()).toEqual({ value: 7, basis: 'measured' });
  await undo(page).click();
  expect(await baseline()).toEqual({ value: 7, basis: 'estimated' });
});

test('no edit takes unfinished text away (IR-01)', async ({ page }) => {
  await keepsUnfinishedText(page, { read: () => draft(page), undo: undo(page) });
});

test('a form stays while the people it lists are deleted, and sends the choice it shows (IR-01)', async ({
  page,
}) => {
  const { draft: opened, ...rest } = await save(page, 1);
  const [first, second] = opened.content.participants;
  const lists = Object.entries(opened.content).filter(([, value]) => Array.isArray(value));
  const content = {
    ...opened.content,
    ...Object.fromEntries(lists.map(([name]) => [name, []])),
    participants: [first!, second!],
  };
  await menu(page);
  await page.locator('.host-menu input[type=file]').setInputFiles({
    name: 'research.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ ...rest, draft: { ...opened, content } })),
  });
  await expect(hostStatus(page)).toHaveText('ファイルを開きました');
  await menu(page, false);
  await showView(page, 'インタビュー');
  const list = region(page, 'インタビュー一覧');
  await list.getByText('インタビューを追加', { exact: true }).click();
  const title = field(list, '題名');
  const remove = async (name: string) => {
    await region(page, '参加者と属性').getByRole('button', { name }).first().click();
    await details(page).getByRole('button', { name: '参加者を削除' }).click();
  };
  await choice(list, '参加者').selectOption(second!.id);
  await title.fill('初回');
  await remove(second!.pseudonym);
  await expect(choice(list, '参加者')).toHaveValue(first!.id);
  await expect(title).toHaveValue('初回');

  // Without anyone left there is no form, so the last person stays while it is unfinished.
  await remove(first!.pseudonym);
  await expect(title).toHaveValue('初回');
  await expect(details(page).getByRole('alert')).toContainText('の入力を確定するか、Escで');
  expect((await draft(page)).participants).toEqual([first]);

  await list.getByRole('button', { name: '追加', exact: true }).click();
  await expect(title).toHaveValue('');
  expect((await draft(page)).interviews).toMatchObject([
    { participantId: first!.id, title: '初回' },
  ]);
  await undo(page).click();
  await remove(first!.pseudonym);
  await expect(list).toContainText('先に参加者を追加してください');
});

/** How often the Host checked the whole study for an edit since the last call. */
const checks = (page: Page) =>
  page.evaluate(() => {
    const { prepares = '0' } = document.documentElement.dataset;
    document.documentElement.dataset.prepares = '0';
    return Number(prepares);
  });

test('the two ends of a range are confirmed together or not at all (IR-02)', async ({ page }) => {
  const sheet = region(page, '質問票');
  await sheet.getByRole('button', { name: '次の版を作る' }).click();
  await sheet.getByRole('button', { name: '質問を追加' }).click();
  await choice(details(page), '回答の形式').selectOption('number');
  const min = field(details(page), '最小（なしも可）');
  const max = field(details(page), '最大（なしも可）');
  const text = field(details(page), '質問文');
  const range = async () => (await draft(page)).questionSets.at(-1)!.questions.at(-1)!.range;
  await min.fill('0');
  await max.fill('10');
  await max.press('Enter');
  expect(await range()).toEqual({ min: 0, max: 10 });

  // The lower end is refused alone; the upper end is valid alone, but takes the lower one along.
  await min.fill('20');
  await min.press('Enter');
  await expect(refusal(page)).toContainText('数値の範囲が逆です');
  await max.focus();
  await checks(page);
  await max.fill('30');
  await max.press('Enter');
  expect(await checks(page)).toBe(1);
  expect(await range()).toEqual({ min: 20, max: 30 });
  await expect(refusal(page)).toHaveCount(0);
  await undo(page).click();
  expect(await range()).toEqual({ min: 0, max: 10 });

  // In the other order each end is valid as it is left, so each is an edit of its own.
  await max.fill('30');
  await max.press('Enter');
  await min.fill('20');
  await min.press('Enter');
  expect(await range()).toEqual({ min: 20, max: 30 });
  await undo(page).click();
  expect(await range()).toEqual({ min: 0, max: 30 });
  await undo(page).click();

  // A save confirms both as one edit.
  await min.fill('20');
  await max.fill('30');
  await page
    .getByRole('button', { name: '版を保存', exact: true })
    .evaluate((node) => (node as HTMLButtonElement).click());
  await expect(hostStatus(page)).toHaveText('第1版を保存しました');
  expect(await range()).toEqual({ min: 20, max: 30 });
  await undo(page).click();
  expect(await range()).toEqual({ min: 0, max: 10 });

  // An invalid result keeps both texts and changes nothing. Other fields are not bound to them.
  await min.fill('20');
  await max.fill('15');
  await max.press('Enter');
  await expect(min).toHaveValue('20');
  await expect(max).toHaveValue('15');
  await expect(refusal(page).last()).toContainText('数値の範囲が逆です');
  expect(await range()).toEqual({ min: 0, max: 10 });
  await text.fill('経験は何年ですか？');
  await text.press('Enter');
  expect(await range()).toEqual({ min: 0, max: 10 });
  await expect(min).toHaveValue('20');
  await min.press('Escape');
  await max.press('Enter');
  expect(await range()).toEqual({ min: 0, max: 15 });
});

test('many fields are one check, and a refused result few (IR-02)', async ({ page }) => {
  const sheet = region(page, '質問票');
  await sheet.getByRole('button', { name: '次の版を作る' }).click();
  await sheet.getByRole('button', { name: '質問を追加' }).click();
  await choice(details(page), '回答の形式').selectOption('number');
  /** Type in all fields without leaving any, then save. */
  const saveWith = async (values: Record<string, string>) => {
    for (const [name, text] of Object.entries(values))
      await field(details(page), name).evaluate((node, value) => {
        const { set } = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), 'value')!;
        set!.call(node, value);
        node.dispatchEvent(new Event('input', { bubbles: true }));
      }, text);
    await checks(page);
    await page
      .getByRole('button', { name: '版を保存', exact: true })
      .evaluate((node) => (node as HTMLButtonElement).click());
  };
  const before = await draft(page);
  const values = {
    質問文: '経験年数',
    '最小（なしも可）': '20',
    '最大（なしも可）': '15',
    単位: '年',
  };
  await saveWith(values);
  await expect(hostError(page)).toContainText('数値の範囲が逆です');
  // The whole once, then halves of the three: the text, the two ends as one, and the unit.
  expect(await checks(page)).toBeLessThanOrEqual(3);
  expect(await draft(page)).toEqual(before);
  for (const [name, text] of Object.entries(values))
    await expect(field(details(page), name)).toHaveValue(text);
  await saveWith({ '最大（なしも可）': '30' });
  await expect(hostStatus(page)).toHaveText('第1版を保存しました');
  expect(await checks(page)).toBe(1);
  expect((await draft(page)).questionSets.at(-1)!.questions.at(-1)).toMatchObject({
    text: '経験年数',
    range: { min: 20, max: 30, unit: '年' },
  });
  await undo(page).click();
  expect(await draft(page)).toEqual(before);
});

test('a selection that ended does not return with its ID (IR-03)', async ({ page }) => {
  const selected = () =>
    page.evaluate(() => JSON.parse(document.documentElement.dataset.selection ?? '[]'));
  const nothing = details(page).getByText('一覧や表の項目を選ぶと');
  const adopt = async () => {
    await expect(hostError(page)).toHaveCount(0);
    await page.getByRole('button', { name: '提案を適用', exact: true }).click();
  };
  const sheet = region(page, '質問票');
  await sheet.getByRole('button', { name: '次の版を作る' }).click();
  await sheet.getByRole('button', { name: /^問3 / }).click();
  await sheet.getByRole('button', { name: 'この版を確定' }).click();
  const published = await selected();
  expect(published).toHaveLength(1);
  await undo(page).click();
  expect(await selected()).toEqual([]);
  await redo(page).click();
  // The published version and its Q03 are back, but only the user selects it again.
  await expect(sheet.getByText('確定', { exact: true })).toBeVisible();
  expect(await selected()).toEqual([]);
  await expect(nothing).toBeVisible();
  await sheet.getByRole('button', { name: /^問3 / }).click();
  expect(await selected()).toEqual(published);

  // An outside change removes the element, and another one brings the same ID.
  await showView(page, 'アフィニティマップ');
  const theme = { id: 'T-out', label: '外部のテーマ', questionLineageIds: [] };
  await propose(page, [{ type: 'put', collection: 'themes', item: theme }]);
  await adopt();
  const heading = region(page, 'テーマ 外部のテーマ').getByRole('button', {
    name: '外部のテーマ',
    exact: true,
  });
  await heading.click();
  expect(await selected()).toMatchObject([{ elementId: 'T-out' }]);
  await propose(page, [{ type: 'remove', collection: 'themes', id: 'T-out' }]);
  await adopt();
  expect(await selected()).toEqual([]);
  await propose(page, [{ type: 'put', collection: 'themes', item: theme }]);
  await adopt();
  await expect(heading).toBeVisible();
  expect(await selected()).toEqual([]);
  await expect(nothing).toBeVisible();
});

test('one proposal that gives the ID to something else ends the selection (IR-06)', async ({
  page,
}) => {
  const selected = () =>
    page.evaluate(() => JSON.parse(document.documentElement.dataset.selection ?? '[]'));
  const nothing = details(page).getByText('一覧や表の項目を選ぶと');
  const adopt = async (edits: unknown) => {
    await propose(page, edits);
    await expect(hostError(page)).toHaveCount(0);
    await page.getByRole('button', { name: '提案を適用', exact: true }).click();
  };
  const theme = { id: 'T-out', label: '外部のテーマ', questionLineageIds: [] };
  const code = { id: 'T-out', label: '外部のコード' };
  const heading = region(page, 'テーマ 外部のテーマ').getByRole('button', {
    name: '外部のテーマ',
    exact: true,
  });
  await adopt([{ type: 'put', collection: 'themes', item: theme }]);
  await showView(page, 'アフィニティマップ');
  await heading.click();
  expect(await selected()).toMatchObject([{ elementId: 'T-out' }]);
  await adopt([
    { type: 'remove', collection: 'themes', id: 'T-out' },
    { type: 'put', collection: 'codes', item: code },
  ]);
  expect((await draft(page)).codes).toContainEqual(code);
  expect(await selected()).toEqual([]);
  await expect(nothing).toBeVisible();
  // Going back does not select the theme again.
  await undo(page).click();
  await expect(heading).toBeVisible();
  expect(await selected()).toEqual([]);

  // The same for a cell of the matrix, which stands on a participant and a theme.
  await showView(page, '分析マトリクス');
  await surface(page)
    .getByRole('button', { name: /^参加者 P01・外部のテーマ: / })
    .click();
  await expect(details(page)).toContainText('外部のテーマ');
  await adopt([
    { type: 'remove', collection: 'themes', id: 'T-out' },
    { type: 'put', collection: 'codes', item: code },
  ]);
  await expect(nothing).toBeVisible();
  await undo(page).click();
  await expect(nothing).toBeVisible();

  // A stage that moves to another journey is not the one that was selected.
  const stage = { id: 'S-out', label: '外部のステージ' };
  const [from, to] = ['J-a', 'J-b'].map((id) => ({ id, label: id, stages: [], entries: [] }));
  const own = { id: 'S-own', label: '自分のステージ' };
  const put = (journey: object, stages: object[]) => ({
    type: 'put',
    collection: 'journeys',
    item: { ...journey, stages },
  });
  await adopt([put(from!, [own, stage]), put(to!, [{ ...own, id: 'S-b' }])]);
  await showView(page, 'ジャーニーマップ');
  await choice(surface(page), 'ジャーニー').selectOption('J-a');
  await region(page, 'ジャーニーマップ')
    .getByRole('button', { name: '2. 外部のステージ', exact: true })
    .click();
  expect(await selected()).toMatchObject([{ elementId: 'S-out' }]);
  await adopt([put(from!, [own]), put(to!, [{ ...own, id: 'S-b' }, stage])]);
  expect(await selected()).toEqual([]);
  await expect(nothing).toBeVisible();
});

test('another item is shown together with its selection, or neither changes (IR-05)', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const long = 'あ'.repeat(4001);
  const selected = () =>
    page.evaluate(() => JSON.parse(document.documentElement.dataset.selection ?? '[]'));
  const add = async (place: Locator, summary: string, name: string) => {
    await place.getByText(summary, { exact: true }).first().click();
    await place.getByRole('form').getByRole('textbox').fill(name);
    await place.getByRole('form').getByRole('button').click();
  };
  const cases: {
    view: ResearchViewName;
    /** Open an item with a selected element: its field, one in the middle, and what is shown. */
    open: () => Promise<{ detail: Locator; middle: Locator; shown: Locator; text: string }>;
    leave: () => Promise<unknown>;
    after: number;
  }[] = [
    {
      view: '質問票',
      open: async () => {
        const sheet = region(page, '質問票');
        await sheet.getByRole('button', { name: '次の版を作る' }).click();
        await sheet.getByRole('button', { name: /^問1 / }).click();
        return {
          detail: field(details(page), '質問文'),
          middle: field(sheet, '質問票の名前'),
          shown: choice(sheet, '版').locator('option:checked'),
          text: '（下書き）',
        };
      },
      leave: () => choice(region(page, '質問票'), '版').selectOption({ index: 0 }),
      after: 0,
    },
    {
      view: 'インタビュー',
      open: async () => {
        await region(page, 'インタビュー一覧').getByRole('button', { name: /P01/ }).click();
        const record = region(page, 'インタビュー記録');
        await record.locator('summary').click();
        return {
          detail: field(details(page), '題名'),
          middle: record.locator('form textarea'),
          shown: record.getByRole('heading'),
          text: 'P01',
        };
      },
      leave: () => region(page, 'インタビュー一覧').getByRole('button', { name: /P02/ }).click(),
      after: 1,
    },
    {
      view: 'ジャーニーマップ',
      open: async () => {
        await add(region(page, 'ジャーニーの選択'), 'ジャーニーを追加', '別のジャーニー');
        await region(page, 'ジャーニーマップ')
          .getByRole('button', { name: '1. 最初のステージ', exact: true })
          .click();
        return {
          detail: field(details(page), 'ステージの名前'),
          middle: field(region(page, 'ジャーニーの選択'), 'ジャーニーの名前'),
          shown: choice(surface(page), 'ジャーニー').locator('option:checked'),
          text: '別のジャーニー',
        };
      },
      leave: () => choice(surface(page), 'ジャーニー').selectOption({ index: 0 }),
      after: 0,
    },
    {
      view: 'ペルソナ',
      open: async () => {
        await add(region(page, 'ペルソナの選択'), 'ペルソナを追加', '承認する人');
        await surface(page)
          .getByRole('button', { name: /を追加$/ })
          .filter({ hasText: '＋' })
          .first()
          .click();
        return {
          detail: field(details(page), '内容'),
          middle: field(region(page, '限界'), '限界（このペルソナで言えないこと）'),
          shown: choice(surface(page), 'ペルソナ').locator('option:checked'),
          text: '承認する人',
        };
      },
      leave: () => choice(surface(page), 'ペルソナ').selectOption({ index: 0 }),
      after: 0,
    },
  ];
  for (const { view, open, leave, after } of cases) {
    await showView(page, view);
    const { detail, middle, shown, text } = await open();
    const at = await selected();
    expect(at, view).toHaveLength(1);
    for (const inputs of [[detail], [middle], [detail, middle]]) {
      for (const input of inputs) await input.fill(long);
      await leave();
      await expect(shown, view).toContainText(text);
      expect(await selected(), view).toEqual(at);
      for (const input of inputs) await expect(input, view).toHaveValue(long);
      for (const input of inputs) await input.press('Escape');
    }
    await expect(detail, view).toBeVisible();
    await leave();
    await expect(shown, view).not.toContainText(text);
    expect(await selected(), view).toHaveLength(after);
    expect(await selected(), view).not.toEqual(at);
  }
});

test('a deleted item that Undo brings back does not come beside the details of another', async ({
  page,
}) => {
  const selection = page.locator('html');
  // A questionnaire, then a journey: delete the shown one, select inside the other, and Undo.
  const sheet = region(page, '質問票');
  const version = choice(sheet, '版').locator('option:checked');
  await sheet.getByRole('button', { name: '次の版を作る' }).click();
  await expect(version).toContainText('下書き');
  await sheet.getByRole('button', { name: '下書きを削除' }).click();
  await expect(version).toContainText('確定');
  await sheet.getByRole('button', { name: /^問2 / }).click();
  await undo(page).click();
  await expect(choice(sheet, '版').locator('option')).toHaveCount(2);
  await expect(version).toContainText('確定');
  await expect(selection).toHaveAttribute('data-selection', /"Q02"/);

  await showView(page, 'ジャーニーマップ');
  const chooser = region(page, 'ジャーニーの選択');
  const shown = choice(chooser, 'ジャーニー').locator('option:checked');
  const first = (await shown.textContent())!;
  await chooser.getByText('ジャーニーを追加', { exact: true }).first().click();
  await field(chooser, '名前').fill('別のジャーニー');
  await field(chooser, '名前').press('Enter');
  await expect(shown).toHaveText('別のジャーニー');
  await chooser.getByRole('button', { name: 'ジャーニーを削除' }).click();
  await expect(shown).toHaveText(first);
  await region(page, 'ジャーニーマップ').getByRole('button', { name: '2. 承認待ち' }).click();
  await undo(page).click();
  await expect(choice(chooser, 'ジャーニー').locator('option')).toHaveCount(2);
  await expect(shown).toHaveText(first);
  await expect(field(details(page), 'ステージの名前')).toHaveValue('承認待ち');

  // Evidence has no parent in its address, but it lies in a record.
  await showView(page, 'インタビュー');
  const list = region(page, 'インタビュー一覧');
  const record = region(page, 'インタビュー記録').getByRole('heading');
  await list.getByText('インタビューを追加', { exact: true }).click();
  await choice(list, '参加者').selectOption({ label: '参加者 P04' });
  await field(list, '題名').fill('二回目');
  await field(list, '題名').press('Enter');
  await expect(record).toContainText('P04');
  await details(page)
    .getByRole('button', { name: /^インタビューを削除/ })
    .click();
  await expect(record).toContainText('P01');
  await region(page, '根拠の一覧').getByRole('button').first().click();
  await expect(details(page)).toContainText('同じ内容を何度も入力する');
  await undo(page).click();
  await expect(list.getByRole('button', { name: /二回目/ })).toBeVisible();
  await expect(record).toContainText('P01');
});

test('a cross axis that the chosen versions lack stays visible until it is changed', async ({
  page,
}) => {
  const sheet = region(page, '質問票');
  const first = (await draft(page)).questionSets[0]!;
  await sheet.getByRole('button', { name: '次の版を作る' }).click();
  await field(sheet, '質問票の名前').fill('第2版');
  await field(sheet, '質問票の名前').press('Enter');
  await sheet.getByRole('button', { name: '質問を追加' }).click();
  await field(details(page), '質問文').fill('経験の長さ');
  await choice(details(page), '回答の形式').selectOption('scale');
  await sheet.getByRole('button', { name: 'この版を確定' }).click();
  await showView(page, '集計ダッシュボード');
  const conditions = region(page, '集計条件');
  const versions = conditions.getByRole('group', { name: '質問票の版' });
  await versions.getByRole('checkbox', { name: '第2版' }).check();
  await versions.getByRole('checkbox', { name: first.label }).uncheck();
  const axis = choice(conditions, 'クロス軸');
  await axis.selectOption({ label: '質問: 経験の長さ' });
  await versions.getByRole('checkbox', { name: first.label }).check();
  await expect(axis.locator('option:checked')).toContainText('経験の長さ（選んだ版に');
  await axis.selectOption('');
  await expect(region(page, '集計結果')).not.toContainText('選んだ版に質問がありません');
  await expect(axis.locator('option', { hasText: '経験の長さ' })).toHaveCount(0);

  // Without any version that has the question, the axis ends like one of a deleted attribute.
  await versions.getByRole('checkbox', { name: first.label }).uncheck();
  await axis.selectOption({ label: '質問: 経験の長さ' });
  await showView(page, '質問票');
  await sheet.getByRole('button', { name: '確定版を削除' }).click();
  await showView(page, '集計ダッシュボード');
  await expect(axis).toHaveValue('');
  await expect(axis.locator('option', { hasText: 'そろっていません' })).toHaveCount(0);
});
