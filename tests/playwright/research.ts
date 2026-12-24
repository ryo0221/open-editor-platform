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
