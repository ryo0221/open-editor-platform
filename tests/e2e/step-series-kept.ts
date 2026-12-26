import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import type { LoadCaseComparison } from '../../packages/simulation/src/load-case-series';
import type { StepSeriesComparison } from '../../packages/simulation/src/step-series';
import { nativeArtifact } from './fixtures';
import { viewportPixels } from './viewport-pixels';

/** #385–#387: stages kept, resumed and shown again after a reload, on the real services. */
export function keptSeries(page: Page, panel: Locator, info: TestInfo) {
  const run = panel.locator('.step-series-run');
  const status = run.locator('.step-series-status');
  const kept = run.locator('.step-series-kept');
  const asked: string[] = [];
  page.on('request', (r) => {
    const path = new URL(r.url()).pathname;
    if (/^\/__(cad|step)-/.test(path) && path !== '/__cad-versions') asked.push(path);
  });
  const shot = async (name: string) => {
    await page.screenshot({ path: info.outputPath(name + '.png') });
  };
  // Processes are counted only when no other project solves on this machine.
  const alone = !!process.env.CAD_SOLVE_ALONE;
  const solving = () => {
    try {
      const out = execFileSync('pgrep', ['-fc', 'study-step.py --audit-control'], {
        encoding: 'utf8',
      });
      return Number(out);
    } catch {
      return 0;
    }
  };
  const heap = async () => {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('HeapProfiler.collectGarbage');
    // Typed arrays live beside the JavaScript heap, and nearly all of a skin is typed arrays.
    const { usedSize, backingStorageSize } = await cdp.send('Runtime.getHeapUsage');
    const { nodes, jsEventListeners } = await cdp.send('Memory.getDOMCounters');
    await cdp.detach();
    expect(backingStorageSize).toBeGreaterThan(0);
    return {
      all: usedSize + backingStorageSize,
      arrays: backingStorageSize,
      nodes,
      listeners: jsEventListeners,
    };
  };
  const stored = () =>
    page.evaluate(async () => {
      const cache = await caches.open('cae-results-v1');
      const out: Record<string, number> = {};
      for (const r of await cache.keys())
        out[new URL(r.url).pathname] = Number((await cache.match(r))!.headers.get('x-size'));
      return out;
    });
  const json = async () => {
    const link = run.getByRole('link', { name: '全荷重条件の比較をJSONで保存' });
    return JSON.parse(
      decodeURIComponent((await link.getAttribute('href'))!.split(',').slice(1).join(',')),
    ) as LoadCaseComparison;
  };
  /** Reload, then bring the base study back from what the series kept with it. */
  const reload = async () => {
    await page.reload();
    await restoreBase();
    await panel.getByText('79.60% 独立CAD比較').click();
  };
  /** The panel starts closed for every document it is given. */
  const restoreBase = async (says = '保存結果を復元（再求解なし）') => {
    const summary = panel.locator('summary').first();
    await expect(summary).toBeVisible({ timeout: 120000 });
    await summary.click();
    await panel.getByText('解析結果の保存・復元').click();
    await panel.getByText('解析結果を復元', { exact: true }).click();
    await expect(panel).toContainText(says, { timeout: 60000 });
  };
  const sizes: Record<string, unknown> = {};
  const rounds = 6;

  return {
    reload,
    /** Stops after two stages, reloads, and leaves the rest to the resumed run. */
    async interrupt() {
      await run.getByRole('button', { name: '3系列を多段で再解析して安全率を評価' }).click();
      await expect(status).toContainText('基準 · 1.6 mm', { timeout: 900000 });
      if (alone) await expect.poll(solving, { timeout: 20000 }).toBe(1);
      await run.getByRole('button', { name: '3系列の解析を中止' }).click();
      await expect(status).toHaveText('3系列の解析を中止');
      if (alone) await expect.poll(solving, { timeout: 20000 }).toBe(0);
      await expect(kept).toContainText('保存済み 2 / 12 段', { timeout: 30000 });
      const keys = Object.keys(await stored()).filter((k) => k.startsWith('/__step-series/'));
      expect(keys.map((k) => k.split('/').slice(3).join('/')).sort()).toEqual([
        'base',
        'reference',
        'reference/0',
        'reference/1',
      ]);
      await run.scrollIntoViewIfNeeded();
      await shot('kept-interrupted');
      await reload();
      await expect(kept).toContainText('保存済み 2 / 12 段', { timeout: 30000 });
      asked.length = 0;
      await run.getByRole('button', { name: '続きから解析（残り 10 段）' }).click();
      await expect(status).toContainText('基準 · 1.6 mm · 3 / 4', { timeout: 60000 });
      await run.scrollIntoViewIfNeeded();
      await shot('kept-resumed');
    },
    /**
     * The resumed run asked for the ten missing stages and two STEPs, nothing else. A stage of the
     * reference is three requests: its own mesh and the two moved shapes on it.
     */
    async resumed() {
      const count = (path: string) => asked.filter((a) => a === path).length;
      expect([count('/__cad-audit'), count('/__cad-variant')]).toEqual([2 * 3 + 8, 2]);
      await expect(kept).toContainText('保存済み 12 / 12 段', { timeout: 60000 });
      const held = await stored();
      const own = Object.entries(held).filter(([k]) => k.startsWith('/__step-series/'));
      sizes.entries = own.length;
      sizes.bytes = own.reduce((n, [, v]) => n + v, 0);
      sizes.largest = own.sort((a, b) => b[1] - a[1]).slice(0, 8);
      sizes.listMs = await page.evaluate(async () => {
        const start = performance.now();
        const cache = await caches.open('cae-results-v1');
        for (const r of await cache.keys()) await cache.match(r);
        return performance.now() - start;
      });
      expect(sizes.bytes).toBeLessThan(96 * 1024 * 1024);
    },
    /** The finest meshes in the shared view: fields, comparison, deformation and detail. */
    async inspect(tag: string, all: LoadCaseComparison) {
      const data = all.loads[0]!.comparison;
      const view = page.getByRole('dialog', { name: '解析結果の3D表示' });
      const field = view.getByLabel('表示する物理量');
      const before = await heap();
      const after: (typeof before)[] = [];
      asked.length = 0;
      for (const v of data.variants) {
        const name = tag + '-' + v.variant;
        await run.getByLabel('比較する変更案').selectOption(v.variant);
        await tension();
        await run.getByRole('button', { name: '最細段の応力・変位・変形を3Dで比較' }).click();
        await expect(view).toBeVisible({ timeout: 60000 });
        await expect(view).toHaveAttribute('data-mesh', v.independent.levels.at(-1)!.mesh);
        const canvas = view.locator('canvas').first();
        await expect
          .poll(async () => (await viewportPixels(canvas)).count, { timeout: 30000 })
          .toBeGreaterThan(500);
        await field.selectOption('von-mises');
        await expect(view.locator('.cae-maxima')).toContainText(
          v.independent.levels.at(-1)!.vonMises!.toPrecision(4),
        );
        if (v.independent.holds.length)
          await expect(view.locator('.cae-verdict')).toContainText(v.independent.holds[0]!);
        await shot(name + '-stress');
        const box = (await canvas.boundingBox())!;
        await press(canvas, { x: box.width * 0.7, y: box.height * 0.5 });
        await view.getByText('選択領域の詳細を取得').click({ timeout: 10000 });
        await expect(view).toContainText(/詳細 \d+–\d+ 面/, { timeout: 20000 });
        await shot(name + '-detail');
        await view.getByText('標本を閉じる').click();
        await field.selectOption('split');
        await expect(view.locator('canvas')).toHaveCount(2);
        await expect(view.locator('.cae-deltas')).toContainText('独立STEP');
        await shot(name + '-split');
        await field.selectOption('overlay');
        await expect(view.locator('canvas')).toHaveCount(1);
        await shot(name + '-overlay');
        await field.selectOption('sync');
        await expect(view.locator('canvas')).toHaveCount(2);
        const slider = view.getByLabel('変形補間率');
        for (const i of [0, 5, 10, 15, 20]) {
          await slider.fill(String(i));
          await page.waitForTimeout(150);
          await shot(`${name}-gif-${String(i).padStart(2, '0')}`);
        }
        await field.selectOption('split');
        await view.getByLabel('比較先 B').selectOption('1');
        await field.selectOption('difference');
        await expect(view.locator('[data-delta]')).toBeVisible();
        await shot(name + '-difference');
        await loads(all, v.variant, name);
        sizes[name + '-view'] = Number(await view.getAttribute('data-source-bytes'));
        sizes[name + '-open'] = (await heap()).all - before.all;
        await page.keyboard.press('Escape');
        await expect(view).toHaveCount(0);
        after.push(await heap());
      }
      // The detail came from the browser, not from the host's ten-minute pages.
      expect(asked).toEqual([]);
      const last = after.at(-1)!;
      sizes[tag + '-closed'] = last.all - before.all;
      sizes[tag + '-closed-arrays'] = last.arrays - before.arrays;
      await writeFile(info.outputPath('kept-sizes.json'), JSON.stringify(sizes, null, 2));
      // What the views read is let go of: its arrays are gone, and far less stays than one held.
      const one = sizes[tag + '-shrink30-view'] as number;
      expect(last.arrays - before.arrays).toBeLessThan(one / 10);
      expect(last.all - before.all).toBeLessThan(one / 2);
    },
    /**
     * The same view opened and closed again and again, on a page that has never shown one. The
     * first opening may leave what a program needs once; the later ones may not pile up.
     */
    async reopen(data: StepSeriesComparison) {
      const view = page.getByRole('dialog', { name: '解析結果の3D表示' });
      const field = view.getByLabel('表示する物理量');
      const v = data.variants[0]!;
      await run.getByLabel('比較する変更案').selectOption(v.variant);
      await tension();
      const before = await heap();
      const after: (typeof before)[] = [];
      for (let round = 0; round < rounds; round++) {
        await run.getByRole('button', { name: '最細段の応力・変位・変形を3Dで比較' }).click();
        await expect(view).toHaveAttribute('data-mesh', v.independent.levels.at(-1)!.mesh);
        await field.selectOption('split');
        await expect(view.locator('canvas')).toHaveCount(2);
        await field.selectOption('von-mises');
        await expect(view.locator('canvas')).toHaveCount(1);
        await page.keyboard.press('Escape');
        await expect(view).toHaveCount(0);
        after.push(await heap());
      }
      const left = after.map((h) => ({
        all: h.all - before.all,
        arrays: h.arrays - before.arrays,
        nodes: h.nodes - before.nodes,
        listeners: h.listeners - before.listeners,
      }));
      sizes.reopened = left;
      await writeFile(info.outputPath('kept-sizes.json'), JSON.stringify(sizes, null, 2));
      const [first, last] = [left[0]!, left.at(-1)!];
      // Measured over ten openings: 2.2 MB stays after the first, then 0.45, 0.12, 0.28, 0.12 and
      // 0.04 MB more, still falling. A view that was not let go of adds its 4.9 MB.
      expect(first.all).toBeLessThan(3e6);
      expect(last.all - first.all).toBeLessThan(1.5e6);
      expect((last.all - left.at(-4)!.all) / 3).toBeLessThan(0.25e6);
      for (const h of left) {
        expect(h.arrays).toBeLessThan(0.5e6);
        // Not one element or listener more than after the first opening.
        expect(h.nodes).toBeLessThanOrEqual(first.nodes);
        expect(h.listeners).toBeLessThanOrEqual(first.listeners);
      }
    },
    /** Another variant chosen while the 3D view is still being read: only the chosen one shows. */
    async switched(data: StepSeriesComparison) {
      const view = page.getByRole('dialog', { name: '解析結果の3D表示' });
      const [first, chosen] = [data.variants[0]!, data.variants[1]!];
      const only = async () => {
        await expect(view).toContainText('3系列の最細段 · ' + chosen.label);
        await expect(view).not.toContainText(first.label);
        await expect(view).toHaveAttribute('data-mesh', chosen.independent.levels.at(-1)!.mesh);
        await expect(view.locator('.cae-maxima')).toContainText(
          chosen.independent.levels.at(-1)!.vonMises!.toPrecision(4),
        );
      };
      await tension();
      // Every skin comes late, or only those of the variant that was left.
      for (const held of ['/3/', '/' + first.variant + '/3/']) {
        await page.evaluate((held) => {
          const match = Cache.prototype.match;
          let release = () => {};
          const released = new Promise<void>((done) => (release = done));
          let reads = 0;
          Cache.prototype.match = async function (key, ...rest) {
            if (String(key).includes(held)) {
              reads++;
              await released;
            }
            return match.call(this, key, ...rest);
          };
          Object.assign(window, {
            skinGate: {
              count: () => reads,
              open: () => release(),
              restore: () => void (Cache.prototype.match = match),
            },
          });
        }, held);
        type Gate = { count(): number; open(): void; restore(): void };
        const gate = <T>(use: 'count' | 'open' | 'restore') =>
          page.evaluate(
            (use) => (window as unknown as { skinGate: Gate }).skinGate[use](),
            use,
          ) as Promise<T>;
        await run.getByLabel('比較する変更案').selectOption(first.variant);
        await run.getByRole('button', { name: '最細段の応力・変位・変形を3Dで比較' }).click();
        await expect.poll(() => gate<number>('count')).toBeGreaterThan(0);
        await expect(status).toHaveText('3D表示を準備中');
        await run.getByLabel('比較する変更案').selectOption(chosen.variant);
        if (held === '/3/') await gate('open');
        await only();
        await gate('open');
        await page.waitForTimeout(500);
        await only();
        await expect(status).toHaveText('');
        await gate('restore');
        await page.keyboard.press('Escape');
        await expect(view).toHaveCount(0);
      }
    },
    /** Everything again after a reload, without one solve. */
    async restore(all: LoadCaseComparison) {
      const data = all.loads[0]!.comparison;
      asked.length = 0;
      await reload();
      await expect(kept).toContainText('保存済み 12 / 12 段', { timeout: 60000 });
      await run.getByRole('button', { name: '保存した結果を復元（再求解なし）' }).click();
      await expect(status).toHaveText('保存した結果を復元（再求解なし）', { timeout: 60000 });
      expect(asked).toEqual([]);
      expect(await json()).toEqual(all);
      await run.scrollIntoViewIfNeeded();
      await shot('kept-restored');
      await this.reopen(data);
      await this.inspect('restored', all);
      await this.switched(data);
    },
    /** Keeping and restoring are no edits; an edit makes the results stale, its Undo brings them back. */
    async edit() {
      // The narrow screen has no such buttons; the editor answers to the keys there.
      const button = page.getByRole('button', { name: 'Undo', exact: true });
      const undo = async () => {
        if (await button.isVisible()) return button.click();
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        await page.keyboard.press('Control+z');
      };
      const content = async () => (await nativeArtifact(page)).draft.content;
      const before = await content();
      // There is nothing to undo after all the keeping and restoring.
      if (await button.isVisible()) await expect(button).toBeDisabled();
      else await undo();
      await page.waitForTimeout(500);
      expect(await content()).toEqual(before);
      const modulus = page.getByLabel("Young's modulus (MPa)", { exact: true });
      await modulus.fill('200000');
      await modulus.press('Enter');
      await restoreBase('形状・解析条件が異なります');
      await expect(run).toHaveCount(0);
      await undo();
      await expect(modulus).toHaveValue('196000');
      expect(await content()).toEqual(before);
      await restoreBase();
      await panel.getByText('79.60% 独立CAD比較').click();
      await expect(kept).toContainText('保存済み 12 / 12 段', { timeout: 60000 });
      expect(await content()).toEqual(before);
      expect(asked).toEqual([]);
    },
    /** Another solver version makes every stage unusable, by name; deleting leaves none. */
    async change() {
      await page.route('**/__cad-versions', async (route) => {
        const response = await route.fetch();
        const answer = (await response.json()) as { solver: Record<string, string> };
        answer.solver.ngsolve = '0.0';
        await route.fulfill({ response, json: answer });
      });
      await reload();
      await expect(kept).toContainText('解析器の版が変わったため 12 段は使いません', {
        timeout: 60000,
      });
      await expect(
        run.getByRole('button', { name: '3系列を多段で再解析して安全率を評価' }),
      ).toBeVisible();
      await run.scrollIntoViewIfNeeded();
      await shot('kept-changed');
      await page.unroute('**/__cad-versions');
      // Starting over keeps nothing: every STEP is made again, and every stage solved again.
      await reload();
      await expect(kept).toContainText('保存済み 12 / 12 段', { timeout: 60000 });
      expect(asked).toEqual([]);
      await run.getByRole('button', { name: '最初から解析し直す' }).click();
      await expect(status).toContainText('基準 · 2.5 mm · 1 / 4', { timeout: 120000 });
      await expect.poll(() => asked).toEqual(['/__cad-variant', '/__cad-audit']);
      await run.getByRole('button', { name: '3系列の解析を中止' }).click();
      await expect(status).toHaveText('3系列の解析を中止');
      await expect
        .poll(async () =>
          Object.keys(await stored())
            .filter((k) => k.startsWith('/__step-series/'))
            .map((k) => k.split('/').slice(3).join('/'))
            .sort(),
        )
        .toEqual(['base', 'reference']);
      asked.length = 0;
      await run.getByRole('button', { name: '保存した段を削除' }).click();
      await expect(status).toHaveText('保存した段を削除しました');
      const left = Object.keys(await stored()).filter((k) => k.startsWith('/__step-series/'));
      expect(left).toEqual([]);
      expect(asked).toEqual([]);
    },
  };
  /** The tables and the view start with the hardest load; the figures here are those of tension. */
  async function tension() {
    await run.getByLabel('詳しく見る荷重条件').selectOption('tension');
  }
  /** Every load in the open view, then the hardest one beside tension on the same mesh. */
  async function loads(all: LoadCaseComparison, variant: string, name: string) {
    const view = page.getByRole('dialog', { name: '解析結果の3D表示' });
    const field = view.getByLabel('表示する物理量');
    const choice = view.getByLabel('荷重条件', { exact: true });
    const of = (id: string) =>
      all.loads.find((l) => l.id === id)!.comparison.variants.find((v) => v.variant === variant)!
        .independent;
    await field.selectOption('von-mises');
    // The comparison before this one left the moved mesh as its B.
    await view.getByRole('button', { name: /^独立STEP/ }).click();
    for (const l of all.loads) {
      await choice.selectOption(l.id);
      const { levels, holds } = of(l.id);
      await expect(view.locator('.cae-maxima')).toContainText(
        levels.at(-1)!.vonMises!.toPrecision(4),
      );
      await expect(view.locator('header')).toContainText(l.label);
      if (holds.length) await expect(view.locator('.cae-verdict')).toContainText(holds[0]!);
      await shot(`${name}-load-${l.id}`);
    }
    const worst = all.shapes.find((s) => s.shape === variant)!.worst!;
    await choice.selectOption(worst);
    await expect(choice.locator('option:checked')).toContainText('最も厳しい');
    await view.getByLabel('比較する荷重条件').selectOption('tension');
    await expect(view.locator('canvas')).toHaveCount(2);
    const deltas = view.locator('.cae-deltas');
    for (const id of [worst, 'tension'])
      await expect(deltas).toContainText(of(id).levels.at(-1)!.vonMises!.toPrecision(4));
    await shot(name + '-loads-split');
    await field.selectOption('difference');
    await expect(view.locator('[data-delta]')).toBeVisible();
    await shot(name + '-loads-difference');
    await view.getByLabel('比較する荷重条件').selectOption('');
    await expect(view.locator('canvas')).toHaveCount(1);
  }
  async function press(canvas: Locator, position: { x: number; y: number }) {
    if (info.project.use.hasTouch) await canvas.tap({ position });
    else await canvas.click({ position });
  }
}
