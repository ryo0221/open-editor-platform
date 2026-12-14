// Synthetic owner and local self-signed TLS only. Never use a real credential here.
import { chromium, expect } from '@playwright/test';
import process from 'node:process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
export async function browserCheck(rpc, human) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  try {
    for (const [name, width, height] of [
      ['desktop', 1240, 880],
      ['mobile', 390, 844],
    ]) {
      const page = await browser.newPage({ viewport: { width, height }, ignoreHTTPSErrors: true });
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text());
      });
      const { artifactId, versionId } = await rpc('create', {
        kind: 'slide',
        requestId: randomUUID(),
      });
      const { version } = await rpc('read', { artifactId });
      await rpc('prepare', {
        artifactId,
        versionId,
        requestId: randomUUID(),
        summary: '最初のスライドの見出しを変更',
        operations: [
          {
            id: 'slide.set-title',
            version: '1.0.0',
            input: { slide: version.content.slides[0].id, title: '設計レビュー' },
          },
        ],
      });
      const { editor } = await rpc('read', { artifactId });
      await page.goto(editor);
      await page.locator('#key').fill(human);
      await page.getByRole('button', { name: '開く' }).click();
      await page.locator('#latest').click();
      await expect(page.locator('#after')).toContainText('設計レビュー');
      expect(page.url()).not.toBe(editor);
      expect(
        await page.evaluate(() => globalThis.document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
      if (process.env.OEP_SHOTS)
        await page.screenshot({ path: join(process.env.OEP_SHOTS, name + '.png'), fullPage: true });
      await page.locator('#accept').click();
      await expect(page.locator('#message')).toContainText('保存しました', { timeout: 15000 });
      await page.locator('#value').fill('設計レビュー 第2版');
      await page.getByRole('button', { name: '新しい差分を確認' }).click();
      await expect(page.locator('#after')).toContainText('第2版', { timeout: 15000 });
      await page.locator('#accept').click();
      await expect(page.locator('#before')).toContainText('第2版', { timeout: 15000 });
      expect((await rpc('read', { artifactId })).version.content.slides[0].title).toBe(
        '設計レビュー 第2版',
      );
      await page.locator('#undo').click();
      await expect(page.locator('#message')).toContainText('取り消し', { timeout: 15000 });
      expect((await rpc('read', { artifactId })).version.content.slides[0].title).toBe(
        '設計レビュー',
      );
      expect(errors).toEqual([]);
      await page.close();
    }
  } finally {
    await browser.close();
  }
}
