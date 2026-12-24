import { readFile } from 'node:fs/promises';
import { contentHash, type Artifact } from '@editor-platform/artifact-core';
import { ReferenceResolver, type ReferenceSnapshot } from '@editor-platform/artifact-references';
import { createDocument, makeBlock } from '@editor-platform/document/model';
import { nativeReferenceAdapters } from '@editor-platform/reference-adapters';
import {
  aggregate,
  aggregateCsv,
  assertResearchContent,
  certifiedId,
  contentHash as meaningHash,
  findingBasis,
  type ResearchContent,
} from '@editor-platform/research-core';
import { sampleResearch } from '@editor-platform/research/sample';
import { parseCsvText } from '@editor-platform/structured-data/model';
import type { Page } from '@playwright/test';
import { create, expect, nativeArtifact, save, test } from './fixtures';
import {
  choice,
  details,
  field,
  keepsUnfinishedText,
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
  await choice(
    region(page, 'テーマ 進捗の把握')
      .getByRole('article')
      .filter({ hasText: '承認がどこで止まったか' }),
    '移動先',
  ).selectOption({ label: '通知の負担' });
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
  // The rebound card went to the other theme, and the merge brought the rest there.
  const moved = second.versions[1]!.content;
  expect(moved.evidence[1]!.anchor).toBe(first.draft.content.evidence[1]!.id);
  expect(moved.placements.find((p) => p.evidenceId === moved.evidence[1]!.id)!.themeId).toBe('T3');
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

test('the source of a local ID is found in its own transcript or response, also after a reload (R02, R20)', async ({
  page,
}) => {
  await page.goto('/');
  await create(page, 'research');
  await save(page, 1);
  const content = (await study(page)).draft.content;
  const ids = content.evidence.map(({ source }) =>
    source.kind === 'segment' ? source.segmentId : source.questionId,
  );
  // s2 is a segment of four transcripts, and Q03 a question that many responses answer.
  expect(ids.slice(0, 5)).toEqual(['s2', 's2', 's2', 's2', 'Q03']);
  const open = async (theme: string, quote: string) => {
    await showView(page, 'アフィニティマップ');
    const card = region(page, `テーマ ${theme}`).getByRole('article').filter({ hasText: quote });
    await card.locator('.research-quote').click();
    // The selected card stays the same one after looking at another view.
    await showView(page, 'ペルソナ');
    await showView(page, 'アフィニティマップ');
    await expect(details(page).getByRole('article')).toContainText(quote);
    await card.getByRole('button', { name: '原文を開く' }).click();
  };
  for (let round = 0; round < 2; round++) {
    for (const [theme, quote, person] of [
      ['入力の重複', '同じ内容を何度も入力する', 'P01'],
      ['通知の負担', '通知が多く重要なものを見落とす', 'P03'],
      ['進捗の把握', '承認状況は確認できています', 'P04'],
    ] as const) {
      await open(theme, quote);
      const record = region(page, 'インタビュー記録');
      await expect(record.locator('[aria-current="true"]')).toContainText(quote);
      await expect(record).toContainText(person);
    }
    const answer = content.evidence[4]!.source.quote;
    await open('入力の重複', answer);
    await expect(details(page)).toContainText('参加者 P05・回答票 R-05');
    await expect(surface(page).locator('.research-main [aria-current="true"]')).toContainText(
      answer,
    );
    if (!round) await page.reload({ waitUntil: 'domcontentloaded' });
  }
});

test('a prepared CSV is refused after Undo, an adopted proposal and a restored version (R06)', async ({
  page,
}) => {
  await page.goto('/');
  await create(page, 'research');
  await save(page, 1);
  await showView(page, '施策優先順位');
  await page.getByRole('button', { name: '＋ 施策を追加' }).click();
  await save(page, 2);
  await showView(page, '集計ダッシュボード');
  const people = region(page, 'CSVの取り込みと出力').getByRole('group', {
    name: '参加者CSVの取り込み',
  });
  const take = people.getByRole('button', { name: '取り込む' });
  const choose = async () => {
    await people.locator('input[type=file]').setInputFiles({
      name: 'people.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('participant_id,pseudonym\r\nP13,参加者 P13\r\n'),
    });
    await expect(people.getByText('参加者 1名を追加します')).toBeVisible();
  };
  const refusedAfter = async (change: () => Promise<void>) => {
    await choose();
    await change();
    const before = (await study(page)).draft.content;
    await take.click();
    await expect(page.getByText(/内容が変わりました/).first()).toBeVisible();
    expect((await study(page)).draft.content).toEqual(before);
    expect(before.participants).toHaveLength(12);
    await people.getByRole('button', { name: '取り消す' }).click();
  };
  const name = field(region(page, '名前付き集計'), '今の条件に名前を付けて保存');
  await name.fill('一つ目');
  await name.press('Enter');
  await refusedAfter(async () => {
    await undo(page).click();
  });
  await save(page, 3);
  await refusedAfter(async () => {
    await page.getByRole('button', { name: 'More artifact actions', exact: true }).click();
    await page.getByRole('button', { name: 'External proposal demo', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'External proposal preview' });
    await dialog.getByRole('button', { name: 'Apply proposal', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await page.keyboard.press('Escape');
  });
  // Looking at the history closes the preview, so nothing prepared is left to take in.
  await choose();
  await page.getByRole('button', { name: 'History and compare', exact: true }).click();
  await page.getByRole('tab', { name: /^History \(/ }).click();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Restore to draft', exact: true }).first().click();
  await showView(page, '集計ダッシュボード');
  await expect(people.locator('input[type=file]')).toBeEnabled();
  await expect(take).toHaveCount(0);
  expect((await study(page)).draft.content.participants).toHaveLength(12);
});

test('screen, CSV, picture and finding agree, also where nothing can be counted (R04, R27)', async ({
  page,
}) => {
  // One group of participants for each case, all answering the number question.
  const content = sampleResearch();
  const set = content.questionSets[0]!;
  const person = (group: string, i: number, answer: object) => {
    const id = `${group}-${i}`;
    content.participants.push({ id, pseudonym: id, attributes: { department: group } });
    const response = {
      key: id,
      participantId: id,
      questionSetId: set.id,
      answers: [{ questionId: 'Q06', ...answer }],
    } as Omit<ResearchContent['responses'][number], 'id'>;
    const responseId = certifiedId.response(response);
    content.responses.push({ ...response, id: responseId });
    return responseId;
  };
  for (const i of [1, 2]) {
    person('missing', i, { missing: 'skipped' });
    const responseId = person('excluded', i, { value: i });
    content.exclusions.push({ id: `X-${i}`, responseId, questionId: 'Q06', reason: '試験' });
    person('extreme', i, { value: i === 1 ? 0 : 1e12 });
  }
  const of = (group: string) => [{ attribute: 'department', values: [group] }];
  const views = [
    ['Q01-line', []],
    ['Q06-line', of('nobody')],
    ['Q06-line', of('missing')],
    ['Q06-line', of('excluded')],
    ['Q06-line', of('extreme')],
    ['Q01-line', of('missing')],
  ] as const;
  content.namedViews.push(
    ...views.map(([lineageId, filters], i) => ({
      id: `N${i}`,
      label: `比較${i}`,
      lineageId,
      questionSetIds: [set.id],
      filters: [...filters],
      base: 'valid' as const,
    })),
    {
      id: 'N6',
      label: '比較6',
      lineageId: 'Q02-line',
      questionSetIds: [set.id],
      filters: [],
      crossBy: { lineageId: 'Q01-line' },
      base: 'target',
    },
    {
      // The rows of the groups without an answer have no valid one to divide by.
      id: 'N7',
      label: '比較7',
      lineageId: 'Q01-line',
      questionSetIds: [set.id],
      filters: [],
      crossBy: { attribute: 'department' },
      base: 'valid',
    },
  );
  assertResearchContent(content);
  await page.goto('/');
  await create(page, 'research');
  const native = await study(page);
  await importFile(page, {
    ...native,
    name: '比較する調査',
    draft: { ...native.draft, content },
    versions: [],
  });
  await expect(page.getByLabel('Artifact name')).toHaveValue('比較する調査');
  await showView(page, '集計ダッシュボード');
  const result = region(page, '集計結果');
  const fact = async (name: string) =>
    (await result
      .locator('dl > *')
      .filter({ has: page.getByText(name, { exact: true }) })
      .locator('strong')
      .textContent())!;
  const adapter = nativeReferenceAdapters.find((a) => a.domain === 'research')!;
  const snapshot = {
    artifactId: 'a',
    domain: 'research',
    versionId: 'v',
    revision: 1,
    contentHash: '',
    content,
    dependencies: [],
  } as ReferenceSnapshot;
  const seen: string[][] = [];
  for (const view of content.namedViews.filter((v) => v.id.startsWith('N'))) {
    await region(page, '名前付き集計')
      .getByRole('button', { name: new RegExp(`^${view.label}`) })
      .click();
    await expect(details(page).getByText('この集計を裏付けにする発見: 0件')).toBeVisible();
    const [valid, target] = (await fact('有効 / 対象')).split(' / ');
    const [missing, excluded, noResponse] = [
      await fact('欠損'),
      await fact('除外'),
      await fact('回答票なし'),
    ];
    const cells = await result
      .getByRole('row')
      .evaluateAll((rows) =>
        rows
          .slice(1)
          .map((row) =>
            [...row.children]
              .filter((cell) => !cell.hasAttribute('aria-hidden'))
              .map((cell) => cell.firstChild!.textContent!.replace(/件$/, '')),
          ),
      );
    const pending = page.waitForEvent('download');
    await result.getByRole('button', { name: 'この集計のCSV' }).click();
    const file = await readFile((await (await pending).path())!, 'utf8');
    expect(file).toBe(aggregateCsv(content, view));
    const table = parseCsvText(file);
    // The CSV has the same counts as the screen.
    expect(table[1]!.slice(1, 6), view.label).toEqual([
      `対象 ${target}`,
      `有効 ${valid}`,
      `欠損 ${missing}`,
      `除外 ${excluded}`,
      `回答票なし ${noResponse}`,
    ]);
    const { src } = adapter.project(snapshot, {
      kind: 'research-aggregate',
      viewId: view.id,
    }) as { src: string };
    const words = Buffer.from(src.split(',')[1]!, 'base64')
      .toString()
      .replace(/(<[^>]*>)+/g, '|');
    // So does the picture, with a dash where there is no number.
    expect(words, view.label).toContain(
      `対象 n=${target}・有効 n=${valid}・欠損 n=${missing}・除外 n=${excluded}・回答票なし n=${noResponse}`,
    );
    for (const text of [file, words, ...cells.flat()]) expect(text).not.toMatch(/NaN|Infinity/);
    if (view.crossBy) {
      expect(
        table.slice(3, 3 + cells.length).map((row) => row.slice(0, 6)),
        view.label,
      ).toEqual(cells.map((row) => row.slice(0, 6)));
      for (const cell of cells) expect(words).toContain(cell[0]!);
      if (view.id === 'N7') {
        const empty = result.getByRole('row', { name: /^missing/ });
        await expect(empty.locator('small')).toHaveText(['—', '—', '—', '—', '—']);
        await expect(empty.getByRole('cell').last()).toHaveText('0');
      }
    } else {
      const rows = table.slice(3, 3 + cells.length);
      expect(
        rows.map(([label, count, percent]) => [label, count, percent ? `${percent}%` : '—']),
        view.label,
      ).toEqual(cells);
      for (const [, count, percent] of cells) expect(words).toContain(`${count}件 ${percent}`);
      const shown = [
        await fact('平均'),
        await fact('中央値'),
        ...(await fact('最小 / 最大')).split(' / '),
      ];
      expect(
        table
          .at(-1)!
          .slice(0, 4)
          .map((v) => v || '—'),
        view.label,
      ).toEqual(shown);
      expect(words, view.label).toContain(shown.join('|'));
      seen.push([valid!, ...shown]);
    }
    // And a finding that rests on this view holds exactly these results.
    const counted = aggregate(content, view);
    if (counted.status !== 'ok') throw new Error(counted.status);
    expect(String(counted.counts.valid)).toBe(valid);
    const rests = (viewIds: string[]) =>
      findingBasis(content, { ...content.findings[2]!, viewIds }).quantitative;
    const tallies = (rows: { key: string; count: number }[]) =>
      Object.fromEntries(rows.map((r) => [r.key, r.count]));
    const { crossBy, lineageId, questionSetIds, base, filters } = view;
    expect(rests([view.id])).toBe(
      meaningHash([
        {
          lineageId,
          questionSetIds,
          filters,
          base,
          crossBy,
          result: {
            status: 'ok',
            counts: counted.counts,
            denominator: counted.denominator,
            rows: tallies(counted.rows),
            statistics: counted.statistics,
            cross:
              counted.cross &&
              counted.cross.rows
                .map(({ kind, key, target, denominator, excluded, missing, cells }) => ({
                  kind,
                  key,
                  target,
                  denominator,
                  excluded,
                  missing,
                  cells: tallies(cells),
                }))
                .sort((a, b) => (`${a.kind} ${a.key}` < `${b.kind} ${b.key}` ? -1 : 1)),
          },
        },
      ]),
    );
  }
  expect(seen.slice(1, 5)).toEqual([
    ['0', '—', '—', '—', '—'],
    ['0', '—', '—', '—', '—'],
    ['0', '—', '—', '—', '—'],
    ['2', '500000000000.0', '500000000000.0', '0', '1000000000000'],
  ]);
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
  // Neither a save nor read-only goes through while the form is unfinished.
  await page.keyboard.press('Control+s');
  await expect(surface(page).locator('[role=alert]')).toContainText('Escで取り消してください');
  await page.getByRole('button', { name: 'More artifact actions', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Read only', exact: true }).click();
  await expect(page.getByRole('checkbox', { name: 'Read only', exact: true })).not.toBeChecked();
  await expect(field(region(page, '参加者と属性'), '参加者ID')).toHaveValue('P13');
  await nav.getByRole('button', { name: 'ペルソナ', exact: true }).click();
  await field(region(page, '参加者と属性'), '参加者ID').press('Escape');
  await expect(surface(page).getByRole('heading', { level: 2 })).toHaveText('ペルソナ');
  // A text field settles by itself when the version is saved.
  await field(region(page, 'ペルソナ'), '名前').fill('申請する人');
  await save(page, 1);
  expect((await study(page)).versions[0]!.content.personas[0]!.name).toBe('申請する人');
});

test('no edit takes unfinished text away (IR-01)', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/');
  await create(page, 'research');
  await keepsUnfinishedText(page, {
    read: async () => (await study(page)).draft.content,
    undo: undo(page),
  });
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

test('a failed local save keeps the edits, and a late one does not replace them (R07)', async ({
  page,
}) => {
  await page.goto('/');
  await create(page, 'research');
  await save(page, 1);
  const status = page.getByRole('status').first();
  const title = field(region(page, '調査の目的'), '調査名');
  const rename = async (text: string) => {
    await title.fill(text);
    await title.press('Enter');
  };
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (sessionStorage.getItem('simulateQuota'))
        throw new DOMException('Injected quota failure', 'QuotaExceededError');
      return put.apply(this, args);
    };
    sessionStorage.setItem('simulateQuota', 'yes');
  });
  await rename('保存できない変更');
  await expect(status).toHaveText('Not saved');
  await expect(page.getByRole('alert')).toContainText('QuotaExceededError');
  await rename('その後の変更');
  await page.evaluate(() => sessionStorage.removeItem('simulateQuota'));
  await page.getByRole('button', { name: 'Retry local save', exact: true }).click();
  await expect(status).toHaveText('Saved locally');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(title).toHaveValue('その後の変更');

  // The version is still being hashed when the next edit is made.
  await page.evaluate(() => {
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    crypto.subtle.digest = async (...args) => {
      await new Promise<void>((resolve) =>
        window.addEventListener('release-test-digest', () => resolve(), { once: true }),
      );
      return digest(...args);
    };
  });
  await page.getByRole('button', { name: 'Save version', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'この版を保存', exact: true }).click();
  await rename('保存中の変更');
  await page.evaluate(() => window.dispatchEvent(new Event('release-test-digest')));
  await expect.poll(async () => (await study(page)).versions.length).toBe(2);
  await expect(status).toHaveText('Saved locally');
  const late = await study(page);
  expect(late.versions[1]!.content.study.title).toBe('その後の変更');
  expect(late.draft.content.study.title).toBe('保存中の変更');
});

test('a proposal can be rejected, and is refused once the study has changed (R10)', async ({
  page,
}) => {
  await page.goto('/');
  await create(page, 'research');
  await save(page, 1);
  const add = page.getByRole('button', { name: '＋ 施策を追加' });
  await showView(page, '施策優先順位');
  await add.click();
  await save(page, 2);
  const before = await study(page);
  const dialog = page.getByRole('dialog', { name: 'External proposal preview' });
  const propose = async () => {
    await page.getByRole('button', { name: 'More artifact actions', exact: true }).click();
    await page.getByRole('button', { name: 'External proposal demo', exact: true }).click();
    await expect(dialog.getByRole('region', { name: 'Proposed changes' })).toBeVisible();
  };
  await propose();
  await dialog.getByRole('button', { name: 'Reject proposal', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await page.keyboard.press('Escape');
  expect((await study(page)).draft.content).toEqual(before.draft.content);

  await propose();
  // The dialog covers the editor, so the change comes from the page, as another entrance would.
  await add.evaluate((button) => (button as HTMLButtonElement).click());
  await dialog.getByRole('button', { name: 'Apply proposal', exact: true }).click();
  await expect(page.getByRole('alert').first()).toBeVisible();
  if (await dialog.isVisible())
    await dialog.getByRole('button', { name: 'Reject proposal', exact: true }).click();
  await page.keyboard.press('Escape');
  const after = (await study(page)).draft.content;
  expect(after.actions).toHaveLength(before.draft.content.actions.length + 1);
  expect(after.findings).toEqual(before.draft.content.findings);
});

test('a version over 2 MiB is not offered as a source (R12)', async ({ page }) => {
  await page.goto('/');
  await create(page, 'research');
  await save(page, 1);
  const large = await study(page);
  for (let i = 0; i < 800; i++)
    large.draft.content.participants.push({
      id: `Z${i}`,
      pseudonym: 'あ'.repeat(1000),
      attributes: {},
    });
  await importFile(page, { ...large, name: '大きな調査', versions: [] });
  await expect(page.getByLabel('Artifact name')).toHaveValue('大きな調査');
  await save(page, 1);
  await create(page, 'document');
  if (!(await page.getByRole('button', { name: '参照を埋め込む', exact: true }).isVisible()))
    await page.getByRole('button', { name: 'More editor tools', exact: true }).click();
  await page.getByRole('button', { name: '参照を埋め込む', exact: true }).click();
  const menu = page.getByRole('dialog', { name: '参照を埋め込む', exact: true });
  await menu.getByRole('button', { name: '参照元を再取得', exact: true }).click();
  const options = menu.getByLabel('埋め込みの参照元').locator('option');
  const from = async (text: string) =>
    (await options.allTextContents()).findIndex((label) => label.includes(text));
  await expect.poll(() => from('大きな調査')).toBeGreaterThan(0);
  await menu.getByLabel('埋め込みの参照元').selectOption({ index: await from('大きな調査') });
  await menu.getByLabel('埋め込みの更新方式').selectOption('fixed');
  await menu.getByRole('button', { name: '参照を配置', exact: true }).click();
  await expect(menu.getByRole('alert')).toContainText('資源上限超過');
  await expect(page.locator('.ProseMirror img')).toHaveCount(0);
});

test('a study that may no longer be read is not drawn (R12)', async ({ page }) => {
  const content = sampleResearch();
  // The reference Host keeps its sources under fixed IDs; the study takes the place of one.
  const snapshot: ReferenceSnapshot = {
    artifactId: 'relations',
    domain: 'research',
    versionId: 'study-v1',
    revision: 1,
    contentHash: await contentHash(content),
    content,
    dependencies: [],
  };
  const resolver = new ReferenceResolver(
    { list: async () => [], subscribe: () => () => {}, read: async () => snapshot },
    nativeReferenceAdapters,
  );
  const reference = await resolver.create(
    {
      artifactId: 'relations',
      domain: 'research',
      target: { kind: 'research-aggregate', viewId: 'V1' },
    },
    'fixed',
  );
  const { src } = resolver.project(reference.snapshot, reference.source.target);
  const document = {
    ...createDocument(),
    blocks: [{ ...makeBlock('image'), reference, src }],
  };
  await page.addInitScript(
    ([native, source]) => {
      localStorage.setItem('reference-host-kind', 'document');
      localStorage.setItem('reference-host:document', native!);
      localStorage.setItem('reference-host-source:relations', source!);
    },
    [JSON.stringify(document), JSON.stringify(snapshot)],
  );
  await page.goto('/reference-host.html');
  const picture = page.locator('.ProseMirror img[src^="data:image/svg+xml"]');
  await expect(picture).toHaveCount(1);
  await page.getByLabel('参照元の接続状態').selectOption('forbidden');
  await expect(page.getByText(/参照権限がありません/).first()).toBeVisible();
  await expect(picture).toHaveCount(0);
  await page.getByLabel('参照元の接続状態').selectOption('online');
  await expect(picture).toHaveCount(1);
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
