import { describe, expect, it } from 'vitest';
import {
  DISPLAY_CONTRACT,
  displayOf,
  formatChangeSummary,
  kindDisplayConformanceReport,
  displaySampleOf,
  registerKind,
  summarizeChange,
  previewCapability,
  renderPreview,
  type RegisteredKind,
} from '@editor-platform/artifact-kinds';
import { contentHash } from '@editor-platform/artifact-core';
import { createHash } from 'node:crypto';
import { externalKindDisplay } from '@editor-platform/artifact-kinds/isolated';
import {
  describeExtensionPackage,
  verifyExtensionPackage,
} from '@editor-platform/extension-runtime/package';
import {
  isTaskList,
  TASK_LIST_DISPLAY_MODULE,
  TASK_LIST_KIND,
  taskListPackage,
} from '@editor-platform/extension-sample/display-sample';
import { reviewDiffOf, type PrepareKind } from '@editor-platform/artifact-kinds/operations';
import { workflowDefinitionKind } from '@editor-platform/workflow-definition/kind';
import { kindRegistry } from '../model';

/**
 * docs/deliverable-display-design.md: every kind either declares how a Host shows it (family,
 * icon, the units a change is counted in) and passes the shared display check on its own sample,
 * or says which stage adds it. docs/deliverable-display-support.md and the machine-readable
 * docs/deliverable-display-catalog.json are written from this test, never by hand
 * (`npx vitest run apps/playground/src/kinds/display-coverage.test.ts -u` after a change).
 */
const planned: Record<string, string> = {};
const others: readonly RegisteredKind[] = [registerKind(workflowDefinitionKind)];
const kinds = [...kindRegistry.all(), ...others];

describe('deliverable-display-design: every kind and how a Host shows it', () => {
  it('lists every kind once: declared and conforming, or planned for a stage', async () => {
    const rows = [
      '| Kind | Family | Icon | Units | Review diff | Sample summary | Check | Units checked |',
      '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ];
    const problems: string[] = [];
    const catalog: unknown[] = [];
    for (const entry of kinds) {
      const kind = entry as unknown as PrepareKind<unknown> & RegisteredKind;
      const d = displayOf(entry);
      const basis = reviewDiffOf(kind).domain;
      if (!entry.display) {
        if (!planned[entry.kind]) problems.push(`${entry.kind}: no display and no planned stage`);
        rows.push(
          `| ${entry.kind} | — | — | — | ${basis} | — | NOT RUN (no display yet; shown as other with element counts; planned ${planned[entry.kind] ?? '**missing**'}) | NOT RUN |`,
        );
        catalog.push({
          kind: entry.kind,
          label: entry.label,
          status: 'planned',
          stage: planned[entry.kind] ?? null,
          reviewDiff: basis,
        });
        continue;
      }
      if (planned[entry.kind])
        problems.push(`${entry.kind}: declares a display but is still planned`);
      // A kind without operations (no sample) is checked on a newly created content instead.
      const created = kind.operations
        ? undefined
        : (entry as { create?: (n: number) => { content: unknown } }).create?.(1);
      const report = await kindDisplayConformanceReport(kind, created?.content);
      problems.push(...report.problems.map((p) => `${entry.kind}: ${p}`));
      // Not run is allowed only where nothing can run it: a kind without operations has no sample
      // change, and a unit is checked only where its sample content has a member to copy. Both are
      // shown as NOT RUN, never as passing.
      const mayNotRun = new Set([
        'units',
        ...(kind.operations ? [] : ['counted', 'deterministic']),
      ]);
      for (const [rule, status] of Object.entries(report.rules))
        if (status === 'fail' || (status === 'not-run' && !mayNotRun.has(rule)))
          problems.push(`${entry.kind}: ${rule} ${status}`);
      for (const [unit, status] of Object.entries(report.units))
        if (status === 'fail') problems.push(`${entry.kind}: unit ${unit} fail`);
      const sample = await displaySampleOf(kind);
      const text = sample
        ? formatChangeSummary(summarizeChange(kind, sample.before, sample.after))
        : '—';
      const failed = Object.entries(report.rules).filter(([, v]) => v === 'fail');
      const notRun = Object.entries(report.rules).filter(([, v]) => v === 'not-run');
      const unitRows = Object.entries(report.units);
      const unitsChecked = unitRows.filter(([, v]) => v === 'pass').map(([k]) => k);
      const unitsNotRun = unitRows.filter(([, v]) => v === 'not-run').map(([k]) => k);
      const ruleCount = Object.keys(report.rules).length;
      const check = failed.length
        ? `FAIL (${failed.map(([k]) => k).join(', ')})`
        : `PASS ${ruleCount - notRun.length}/${ruleCount}${notRun.length ? `, NOT RUN: ${notRun.map(([k]) => k).join(', ')}` : ''}`;
      const why = (unit: string) => {
        const c = report.unitChecks[unit];
        const notRunChecks = c
          ? (['added', 'changed', 'removed'] as const).filter((k) => c[k] === 'not-run')
          : [];
        const reason = c?.notes.some((n) => n === 'no member to copy')
          ? 'no member to copy'
          : c?.notes.some((n) => n.includes('does not validate'))
            ? `${notRunChecks.join('/')} copy does not validate`
            : c?.notes.join('; ');
        return `${unit} (${reason})`;
      };
      const unitCheck = unitRows.length
        ? `${unitsChecked.length}/${unitRows.length}${unitsNotRun.length ? ` (NOT RUN: ${unitsNotRun.map(why).join(', ')})` : ''}`
        : 'NOT RUN (no collection)';
      rows.push(
        `| ${entry.kind} | ${d.family} | ${d.iconName} | ${d.units.map((u) => `${u.id} (${u.label.ja} / ${u.label.en}${u.at ? `, \`${u.at}\`` : ''})`).join(', ') || '—'} | ${basis} | ${text} | ${check} | ${unitCheck} |`,
      );
      catalog.push({
        kind: entry.kind,
        label: entry.label,
        status: 'declared',
        family: d.family,
        iconName: d.iconName,
        units: d.units.map((u) => ({ id: u.id, label: u.label, ...(u.at ? { at: u.at } : {}) })),
        countsByElementId: !!entry.display.unitOf,
        preview: d.preview,
        reviewDiff: basis,
        conformance: { rules: report.rules, units: report.units, unitChecks: report.unitChecks },
      });
    }
    for (const name of Object.keys(planned))
      if (!kinds.some((k) => k.kind === name)) problems.push(`${name}: listed but not registered`);
    expect(problems).toEqual([]);
    const declared = kinds.filter((k) => k.display).length;
    const doc = [
      '# Deliverable display: every kind',
      '',
      'Written by `apps/playground/src/kinds/display-coverage.test.ts` from the kind registry; do not edit by hand. The same run writes the machine-readable [deliverable-display-catalog.json](deliverable-display-catalog.json).',
      `Design: [deliverable-display-design.md](deliverable-display-design.md). ${declared} of ${kinds.length} kinds declare a display.`,
      "**Sample summary**: the kind's own conformance sample (the same operations the agent-operations check runs), counted from the review diff Hosts review it with. **Check**: the shared display check on that sample (declaration valid, every change counted once, the same input gives the same summary, no change gives none, and every unit counts one member added, one changed and one removed with nothing else added or removed). **Units checked**: units whose three checks all passed on contents the kind's `validate` accepts; a unit is checked on the first of the sample, its changed sample and the kind's `unitContent` (members the sample leaves empty) that has a member of it, and is NOT RUN where none has one or a generated content does not validate (a kind can declare `sampleMember` to make a valid new member, `sampleChange` for a field people edit, and `companions` for what a new member always changes besides itself, checked as exact counts), and a kind without operations has no sample change. A kind without a display is still shown (family other, changes counted as elements and settings); **NOT RUN** is never counted as passing.",
      '',
      ...rows,
      '',
    ].join('\n');
    await expect(doc).toMatchFileSnapshot('../../../../docs/deliverable-display-support.md');
    const json = {
      format: 'oep.deliverable-display-catalog@1',
      contract: DISPLAY_CONTRACT,
      kinds: catalog,
    };
    await expect(`${JSON.stringify(json, null, 2)}\n`).toMatchFileSnapshot(
      '../../../../docs/deliverable-display-catalog.json',
    );
  }, 120_000);

  it('makes each kind its preview from its own sample, or says it has none', async () => {
    const rows = ['| Kind | Preview | On the sample | Check |', '| --- | --- | --- | --- |'];
    const problems: string[] = [];
    for (const entry of kinds) {
      const kind = entry as unknown as PrepareKind<unknown> & RegisteredKind;
      const capability = previewCapability(entry);
      const samples = kind.operations?.conformance as { content(): unknown } | undefined;
      const content =
        samples?.content() ??
        (entry as { create?: (n: number) => { content: unknown } }).create?.(1).content;
      if (content === undefined) {
        rows.push(`| ${entry.kind} | ${capability} | — | NOT RUN (no sample content) |`);
        continue;
      }
      const preview = await renderPreview(entry, content);
      const again = await renderPreview(entry, structuredClone(content));
      const hash = await contentHash(content);
      const shown =
        preview.status !== 'ready'
          ? `${preview.status} (${preview.reason})`
          : preview.format === 'outline'
            ? `${preview.body.lines.length} line${preview.body.lines.length === 1 ? '' : 's'}${preview.body.more ? ` (+${preview.body.more})` : ''}: ${preview.body.lines[0]?.text.replace(/\|/g, '\\|') ?? '—'}`
            : `svg ${preview.body.length} bytes`;
      const failures: string[] = [];
      if (capability === 'none' && preview.status !== 'unsupported')
        failures.push('a kind without a preview must say unsupported');
      if (capability !== 'none') {
        if (preview.status !== 'ready') failures.push(`not ready: ${preview.reason}`);
        else if (preview.contentHash !== hash) failures.push('content hash differs');
      }
      if (JSON.stringify(preview) !== JSON.stringify(again)) failures.push('not deterministic');
      problems.push(...failures.map((f) => `${entry.kind}: ${f}`));
      rows.push(
        `| ${entry.kind} | ${capability} | ${shown} | ${failures.length ? `FAIL (${failures.join('; ')})` : 'PASS'} |`,
      );
    }
    // External Editors: the extension-sample package that declares display@0-draft, shown from its
    // package alone (the declaration checked, the display module run isolated).
    const moduleHash = `sha256:${createHash('sha256').update(TASK_LIST_DISPLAY_MODULE).digest('hex')}`;
    const pkg = taskListPackage(moduleHash);
    const input = {
      ...pkg,
      files: [...pkg.files],
      manifest: structuredClone(pkg.manifest) as never,
    };
    const pin = (await describeExtensionPackage(input)).hash;
    const external = await externalKindDisplay(await verifyExtensionPackage(input, () => pin));
    const sampleTasks = {
      tasks: [
        { id: 'plan', title: 'Plan', done: true },
        { id: 'ship', title: 'Ship', done: false },
      ],
    };
    const externalKind = { kind: TASK_LIST_KIND, validate: isTaskList, display: external?.display };
    const preview = await renderPreview(externalKind, sampleTasks);
    const again = await renderPreview(externalKind, structuredClone(sampleTasks));
    const ok =
      preview.status === 'ready' &&
      preview.contentHash === (await contentHash(sampleTasks)) &&
      JSON.stringify(preview) === JSON.stringify(again);
    if (!ok) problems.push(`${TASK_LIST_KIND}: external preview not ready or not stable`);
    rows.push(
      '',
      'External Editors (from their package alone; display module run in the isolated runtime):',
      '',
      '| Kind | Preview | On the sample | Check |',
      '| --- | --- | --- | --- |',
      `| ${TASK_LIST_KIND} (extension-sample) | ${previewCapability(externalKind)} | ${preview.status === 'ready' ? (preview.format === 'svg' ? `svg ${preview.body.length} bytes` : 'outline') : `${preview.status} (${preview.reason})`} | ${ok ? 'PASS' : 'FAIL'} |`,
    );
    expect(problems).toEqual([]);
    const doc = [
      '# Deliverable display: previews',
      '',
      'Written by `apps/playground/src/kinds/display-coverage.test.ts` from the kind registry; do not edit by hand.',
      "Design: [deliverable-display-design.md](deliverable-display-design.md), section 3. **Preview**: what `renderPreview` makes for the kind (`outline` is the default from its units unless it declares its own). **On the sample**: the preview of the kind's own conformance sample content (a newly created one for a kind without operations). **Check**: a kind with a preview returns it ready, from the same content hash, and the same each time; a kind without one says unsupported.",
      '',
      ...rows,
      '',
    ].join('\n');
    await expect(doc).toMatchFileSnapshot('../../../../docs/deliverable-display-preview.md');
  }, 120_000);
});
