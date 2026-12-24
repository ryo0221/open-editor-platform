import { expect, type Locator, type Page } from '@playwright/test';

/** The research Surface is the same in every Host, so its specs share these steps. */
export const researchViews = [
  '質問票',
  'インタビュー',
  'アフィニティマップ',
  '分析マトリクス',
  '集計ダッシュボード',
  'ジャーニーマップ',
  'ペルソナ',
  '施策優先順位',
] as const;
export type ResearchViewName = (typeof researchViews)[number];

export const surface = (page: Page) => page.locator('.research');
export const details = (page: Page) =>
  page.getByRole('complementary', { name: '詳細と根拠', exact: true });
export const region = (page: Page, name: string) =>
  surface(page).getByRole('region', { name, exact: true });
/** A label holds its options too, so a select is found by its own name. */
export const choice = (scope: Locator, name: string) =>
  scope.getByRole('combobox', { name, exact: true });
export const field = (scope: Locator, name: string) =>
  scope.getByRole('textbox', { name, exact: true });

export async function showView(page: Page, name: ResearchViewName) {
  const nav = page.getByRole('navigation', { name: '調査のビュー' });
  await expect(nav).toBeVisible();
  const button = nav.getByRole('button', { name, exact: true });
  if (await button.isVisible()) await button.click();
  else await choice(nav, 'ビュー').selectOption({ label: name });
  await expect(surface(page).getByRole('heading', { level: 2, name, exact: true })).toBeVisible();
}

/** Select a part of an original text the way a pointer or Shift+arrows would. */
export async function selectText(box: Locator, quote: string) {
  await box.evaluate((node, part) => {
    const area = node as HTMLTextAreaElement;
    const start = area.value.indexOf(part);
    if (start < 0) throw new Error(`"${part}" is not in the text`);
    area.focus();
    area.setSelectionRange(start, start + part.length);
  }, quote);
}

const long = 'あ'.repeat(4001);
/** Fill in a field that is refused, and give the action that would take the field away. */
type Loss = (page: Page) => Promise<{ input: Locator; text: string; act: () => Promise<unknown> }>;
const removal = (input: Locator, button: Locator, text = long) => ({
  input,
  text,
  act: () => button.click(),
});
const button = (scope: Locator, name: string | RegExp) => scope.getByRole('button', { name });
async function newPersona(page: Page) {
  await showView(page, 'ペルソナ');
  const chooser = region(page, 'ペルソナの選択');
  const name = field(chooser, '名前');
  if (!(await name.isVisible())) await chooser.locator('summary').click();
  await name.fill('承認する人');
  await button(chooser, 'ペルソナを追加').click();
}
async function draftQuestion(page: Page) {
  await showView(page, '質問票');
  const sheet = region(page, '質問票');
  const next = button(sheet, '次の版を作る');
  if (await next.isVisible()) await next.click();
  await button(sheet, /^問1 /).click();
}
const losses: Record<string, Loss> = {
  'an element with its own field': async (page) => {
    await newPersona(page);
    return removal(
      field(region(page, '限界'), '限界（このペルソナで言えないこと）'),
      button(surface(page), 'ペルソナを削除'),
    );
  },
  'the parent of the selected element': async (page) => {
    await newPersona(page);
    await surface(page)
      .getByRole('button', { name: /を追加$/ })
      .filter({ hasText: '＋ 追加' })
      .first()
      .click();
    return removal(field(details(page), '内容'), button(surface(page), 'ペルソナを削除'));
  },
  'the selected element': async (page) => {
    await showView(page, 'ジャーニーマップ');
    await region(page, 'ジャーニーマップ').locator('td button').first().click();
    return removal(field(details(page), '内容'), button(details(page), '項目を削除'));
  },
  'a part of the selected element': async (page) => {
    await showView(page, '施策優先順位');
    await button(surface(page).getByRole('group', { name: '施策の表' }), /入力の再利用/).click();
    return removal(field(details(page), '基準値'), button(details(page), '指標 1 を削除'), '多い');
  },
  'an attribute that the selected participant has': async (page) => {
    await showView(page, 'インタビュー');
    const people = region(page, '参加者と属性');
    await field(people, '属性の名前').fill('拠点');
    await field(people, 'CSVの列名（英小文字）').fill('site');
    await button(people, '属性を追加').click();
    await button(people, /P03/).first().click();
    return removal(field(details(page), '拠点'), button(people, '属性 拠点 を削除'));
  },
  'an item of a list': async (page) => {
    await showView(page, 'インタビュー');
    const codes = region(page, 'コード');
    await field(codes, 'コードを追加').fill('承認');
    await field(codes, 'コードを追加').press('Enter');
    return removal(field(codes, 'コード 承認'), button(codes, 'コード 承認 を削除'));
  },
  'the format that a field belongs to': async (page) => {
    await draftQuestion(page);
    const format = choice(details(page), '回答の形式');
    return {
      input: field(details(page), '最大'),
      text: '5点',
      act: () => format.selectOption('text'),
    };
  },
  'the ID of the element': async (page) => {
    await draftQuestion(page);
    return removal(field(details(page), '質問文'), button(surface(page), 'この版を確定'));
  },
};
/**
 * No edit takes away a field whose text is refused: not until the text is corrected or cancelled.
 * Then the same action goes through, as one Undo step.
 */
export async function keepsUnfinishedText(
  page: Page,
  { read, undo }: { read: () => Promise<unknown>; undo: Locator },
) {
  for (const [name, prepare] of Object.entries(losses)) {
    const { input, text, act } = await prepare(page);
    const before = await read();
    await input.fill(text);
    await act();
    await expect(input, name).toHaveValue(text);
    await expect(input, name).toBeFocused();
    await expect(
      surface(page).locator('[role=alert]', { hasText: 'の入力を確定するか、Escで' }),
      name,
    ).toBeVisible();
    await input.press('Escape');
    expect(await read(), name).toEqual(before);
    await act();
    expect(await read(), name).not.toEqual(before);
    await undo.click();
    expect(await read(), name).toEqual(before);
  }
}

/** Elements that reach past the viewport or a box that cannot scroll. */
export const overflowing = (page: Page) =>
  page.evaluate(() => {
    const found: string[] = [];
    if (document.documentElement.scrollWidth > document.documentElement.clientWidth)
      found.push(`page ${document.documentElement.scrollWidth}`);
    const root = document.querySelector('.research')!;
    const edge = root.getBoundingClientRect().right + 1;
    for (const node of root.querySelectorAll<HTMLElement>('*')) {
      const box = node.getBoundingClientRect();
      if (!node.checkVisibility() || !box.width || !box.height) continue;
      let scroller = node.parentElement;
      while (
        scroller &&
        scroller !== root &&
        !/auto|scroll/.test(getComputedStyle(scroller).overflowX)
      )
        scroller = scroller.parentElement;
      if (box.right > edge && scroller === root)
        found.push(`${node.tagName}.${node.className} ${Math.round(box.right - edge)}px`);
      const style = getComputedStyle(node);
      if (
        /^(BUTTON|SELECT|TH|TD)$/.test(node.tagName) &&
        style.overflowX === 'visible' &&
        node.scrollWidth > node.clientWidth + 2
      )
        found.push(`${node.tagName} "${node.textContent?.slice(0, 20)}" is wider than its box`);
    }
    return found.slice(0, 10);
  });

/** Buttons and fields whose middle is covered by something else. */
export const covered = (page: Page) =>
  page.evaluate(() => {
    const found: string[] = [];
    for (const node of document.querySelectorAll<HTMLElement>(
      '.research :is(button, input, select, textarea)',
    )) {
      const box = node.getBoundingClientRect();
      const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
      if (!node.checkVisibility() || x < 0 || y < 0 || x >= innerWidth || y >= innerHeight)
        continue;
      const top = document.elementFromPoint(x, y);
      if (!top?.closest('.research') || node.contains(top) || top.contains(node)) continue;
      // The button to the details floats over content that scrolls past it.
      if (top.closest('.research-jump')) continue;
      // A part scrolled out of a scroll box is not shown at all.
      let clipped = false;
      for (let up = node.parentElement; up && !clipped; up = up.parentElement) {
        if (!/auto|scroll|hidden/.test(getComputedStyle(up).overflow)) continue;
        const clip = up.getBoundingClientRect();
        clipped = x < clip.left || x > clip.right || y < clip.top || y > clip.bottom;
      }
      if (clipped) continue;
      found.push(
        `${node.tagName} "${node.textContent?.slice(0, 20)}" under ${top.tagName}.${top.className} "${top.textContent?.slice(0, 20)}"`,
      );
    }
    return found;
  });
