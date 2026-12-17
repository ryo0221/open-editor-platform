import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { contentHash } from '@editor-platform/artifact-core';
import {
  describeExtensionPackage,
  verifyExtensionPackage,
} from '@editor-platform/extension-runtime/package';
import { parseManifest } from '@editor-platform/extension-runtime';
import {
  isTaskList,
  TASK_LIST_DISPLAY_MODULE,
  TASK_LIST_KIND,
  taskListPackage,
  type TaskList,
} from '@editor-platform/extension-sample/display-sample';
import { runIsolatedDisplay } from '@editor-platform/extension-runtime/display-isolation';
import {
  externalKindDisplay,
  isolatedKindDisplay,
  summarizeExternal,
  type ExternalDisplayModule,
} from './isolated';
import { formatChangeSummary, renderPreview } from './index';

/**
 * docs/deliverable-display-design.md section 5 and "既存の全種類と外部 Editor で同じ試験を通す": the
 * extension-sample task list declares `display@0-draft`, and a Host shows it with nothing written
 * for this kind: the declaration is checked, the module runs isolated, the preview is pinned to
 * the content and the summary is counted by OEP from the module's diff.
 */
const sha = (s: string) => `sha256:${createHash('sha256').update(s).digest('hex')}`;
const pins = new Map<string, string | undefined>();
async function verified(
  module = TASK_LIST_DISPLAY_MODULE,
  declared = sha(TASK_LIST_DISPLAY_MODULE),
) {
  const pkg = taskListPackage(declared);
  const input = {
    ...pkg,
    files: pkg.files.map((f) =>
      f.path === 'display.js' ? { ...f, bytes: new TextEncoder().encode(module) } : f,
    ),
    manifest: structuredClone(pkg.manifest) as never,
  };
  const pin = (await describeExtensionPackage(input)).hash;
  pins.set(TASK_LIST_KIND, pin);
  return verifyExtensionPackage(input, (id) => pins.get(id));
}
const before: TaskList = {
  tasks: [
    { id: 'plan', title: 'Plan', done: true },
    { id: 'build', title: 'Build', done: false },
  ],
};
const after: TaskList = {
  tasks: [
    { id: 'plan', title: 'Plan', done: true },
    { id: 'build', title: 'Build it', done: true },
    { id: 'ship', title: 'Ship <now>', done: false },
  ],
};

describe('extension-sample: an external Editor shown with no Host code for it', () => {
  it('declares display@0-draft, which the manifest parser checks', () => {
    const manifest = taskListPackage(sha(TASK_LIST_DISPLAY_MODULE)).manifest;
    expect(
      parseManifest({ ...manifest, packageHash: `sha256:${'0'.repeat(64)}` }).addons?.display,
    ).toMatchObject({ version: 'display@0-draft', family: 'data' });
    for (const display of [
      { ...manifest.addons.display, version: 'display@9' },
      { ...manifest.addons.display, extra: 1 },
      { ...manifest.addons.display, units: [{ id: 'Task', label: { ja: 'x', en: 'x' } }] },
      {
        ...manifest.addons.display,
        module: { ...manifest.addons.display.module, exports: ['eval'] },
      },
      {
        ...manifest.addons.display,
        module: { ...manifest.addons.display.module, entry: '../x.js' },
      },
      { ...manifest.addons.display, module: undefined },
    ])
      expect(
        () =>
          parseManifest({
            ...manifest,
            addons: { display: JSON.parse(JSON.stringify(display)) },
            packageHash: `sha256:${'0'.repeat(64)}`,
          }),
        JSON.stringify(display).slice(0, 80),
      ).toThrow(/display add-on|add-ons/);
  });

  it('refuses a package whose display module does not match its declared hash', async () => {
    await expect(verified('export function outline() { return ["swapped"]; }')).rejects.toThrow(
      'Invalid display module entry or hash',
    );
  });

  it('previews and summarizes the kind from its package alone', async () => {
    const pkg = await verified();
    const external = await externalKindDisplay(pkg);
    if (!external?.module) throw new Error('no module');
    const kind = { kind: TASK_LIST_KIND, validate: isTaskList, display: external.display };

    const image = await renderPreview(kind, after);
    expect(image).toMatchObject({
      status: 'ready',
      format: 'svg',
      contentHash: await contentHash(after),
    });
    if (image.status !== 'ready' || image.format !== 'svg') throw new Error('not ready');
    expect(image.body).toContain('Ship &lt;now&gt;');
    expect(image.body).toContain('<title>3 tasks</title>');

    const outline = await renderPreview(kind, after, { format: 'outline' });
    if (outline.status !== 'ready' || outline.format !== 'outline') throw new Error('not ready');
    expect(outline.body.lines.map((l) => l.text)).toEqual([
      'タスク 3件（完了 2件）',
      '✓ Plan',
      '✓ Build it',
      '・Ship <now>',
    ]);
    expect(JSON.stringify(await renderPreview(kind, structuredClone(after)))).toBe(
      JSON.stringify(image),
    );

    const summary = await summarizeExternal(kind, external.module, before, after);
    if (!summary.ok) throw new Error(summary.reason);
    expect(formatChangeSummary(summary.summary)).toBe('1タスクを追加・1タスクを修正');
    expect(summary.summary.basis).toBe('structure');
    // The module's own diff is verified against OEP's and kept beside it.
    if (summary.semantic?.status !== 'verified') throw new Error(JSON.stringify(summary.semantic));
    expect(summary.semantic.summary.units[0].labels).toEqual(['Build it', 'Ship <now>']);
    const same = await summarizeExternal(kind, external.module, after, after);
    if (!same.ok) throw new Error(same.reason);
    expect(formatChangeSummary(same.summary)).toBe('変更なし');
    expect(same.semantic).toMatchObject({ status: 'verified' });
  });

  it('stops running the display code once the package pin is revoked or replaced', async () => {
    const pkg = await verified();
    const external = await externalKindDisplay(pkg);
    if (!external?.module) throw new Error('no module');
    const kind = { kind: TASK_LIST_KIND, validate: isTaskList, display: external.display };
    // The module object holds no bytes a caller could change; only the right to load them.
    expect(Object.keys(external.module).sort()).toEqual(['exports', 'load', 'stillTrusted']);
    expect(Object.isFrozen(external.module)).toBe(true);
    const loaded = (await external.module.load()) as Uint8Array;
    loaded.fill(0);
    expect(await renderPreview(kind, after)).toMatchObject({ status: 'ready' });

    for (const pin of [undefined, `sha256:${'1'.repeat(64)}`]) {
      const saved = pins.get(TASK_LIST_KIND);
      pins.set(TASK_LIST_KIND, pin);
      try {
        expect(await renderPreview(kind, after)).toMatchObject({
          status: 'failed',
          reason: 'revoked',
        });
        expect(await renderPreview(kind, after, { format: 'outline' })).toMatchObject({
          status: 'failed',
          reason: 'revoked',
        });
        const summary = await summarizeExternal(kind, external.module, before, after);
        if (!summary.ok) throw new Error(summary.reason);
        expect(summary.semantic).toEqual({ status: 'failed', reason: 'revoked' });
        // OEP's own structural summary still shows the change.
        expect(formatChangeSummary(summary.summary)).toBe('1タスクを追加・1タスクを修正');
        await expect(externalKindDisplay(pkg)).rejects.toThrow();
      } finally {
        pins.set(TASK_LIST_KIND, saved);
      }
    }
    expect(await renderPreview(kind, after)).toMatchObject({ status: 'ready' });
  });

  it('drops a call whose pin is revoked while it waits in the queue or while it runs', async () => {
    const pkg = await verified();
    const external = await externalKindDisplay(pkg);
    if (!external?.module) throw new Error('no module');
    const kind = { kind: TASK_LIST_KIND, validate: isTaskList, display: external.display };
    const saved = pins.get(TASK_LIST_KIND);
    try {
      // Waiting: a slow call holds the runtime; the pin is revoked before ours leaves the queue.
      const slow = runIsolatedDisplay(
        'export function outline() { const t = Date.now(); while (Date.now() - t < 400) {} return []; }',
        'outline',
        [{}, 'ja'],
      );
      const waiting = renderPreview(kind, after);
      pins.set(TASK_LIST_KIND, undefined);
      await slow;
      expect(await waiting).toMatchObject({ status: 'failed', reason: 'revoked' });
      pins.set(TASK_LIST_KIND, saved);

      // Running: the pin is revoked after the call has started; its result is dropped.
      const real = external.module;
      let checks = 0;
      const revokedOnStart: ExternalDisplayModule = {
        exports: real.exports,
        load: () => real.load(),
        stillTrusted: async (source) => {
          checks++;
          const ok = await real.stillTrusted!(source);
          if (checks === 1) pins.set(TASK_LIST_KIND, undefined);
          return ok;
        },
      };
      const running = {
        kind: TASK_LIST_KIND,
        validate: isTaskList,
        display: isolatedKindDisplay(pkg.manifest.addons!.display! as never, revokedOnStart),
      };
      expect(await renderPreview(running, after)).toMatchObject({
        status: 'failed',
        reason: 'revoked',
      });
      expect(checks).toBe(2);
      pins.set(TASK_LIST_KIND, saved);
      checks = 0;
      const summary = await summarizeExternal(kind, revokedOnStart, before, after);
      if (!summary.ok) throw new Error(summary.reason);
      expect(summary.semantic).toEqual({ status: 'failed', reason: 'revoked' });
      expect(formatChangeSummary(summary.summary)).toBe('1タスクを追加・1タスクを修正');
    } finally {
      pins.set(TASK_LIST_KIND, saved);
    }
    expect(await renderPreview(kind, after)).toMatchObject({ status: 'ready' });
  });

  it('shows a package without display@0-draft as other, with structural counts', async () => {
    const pkg = taskListPackage(sha(TASK_LIST_DISPLAY_MODULE));
    const input = {
      ...pkg,
      files: pkg.files.filter((f) => f.path === 'ui.js'),
      manifest: { ...structuredClone(pkg.manifest), addons: undefined } as never,
    };
    const pin = (await describeExtensionPackage(input)).hash;
    const plainPackage = await verifyExtensionPackage(input, () => pin);
    expect(await externalKindDisplay(plainPackage)).toBeUndefined();
    const summary = await summarizeExternal({ kind: TASK_LIST_KIND }, undefined, before, after);
    if (!summary.ok) throw new Error(summary.reason);
    expect(summary.summary.units.length).toBeGreaterThan(0);
    expect(
      await renderPreview({ kind: TASK_LIST_KIND, validate: isTaskList }, after),
    ).toMatchObject({ status: 'unsupported', reason: 'no-preview' });
  });
});
