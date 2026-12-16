import { describe, expect, it } from 'vitest';
import {
  DISPLAY_CONTRACT,
  displayOf,
  formatChangeSummary,
  kindDisplayConformanceReport,
  displaySampleOf,
  registerKind,
  summarizeChange,
  type RegisteredKind,
} from '@editor-platform/artifact-kinds';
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
const planned: Record<string, string> = {
  estimate: 'D2',
  analysis: 'D2',
  'business-process': 'D2',
  'business-finance': 'D2',
  'kpi-tree': 'D2',
  animation: 'D2',
  'fiction-map': 'D2',
  geo: 'D2',
  'react-ui': 'D2',
  review: 'D2',
  file: 'D2',
  design: 'D2',
  cad: 'D2',
  bim: 'D2',
  character: 'D2',
  simulation: 'D2',
  construction: 'D2',
  pcb: 'D2',
  schematic: 'D2',
  ladder: 'D2',
  cosim: 'D2',
  drawing: 'D2',
  factory: 'D2',
  'workflow-definition': 'D2',
};
const others: readonly RegisteredKind[] = [registerKind(workflowDefinitionKind)];
const kinds = [...kindRegistry.all(), ...others];
const word = (s: string) => ({ pass: 'PASS', fail: 'FAIL', 'not-run': 'NOT RUN' })[s] ?? s;

describe('deliverable-display-design: every kind and how a Host shows it', () => {
  it('lists every kind once: declared and conforming, or planned for a stage', async () => {
    const rows = [
      '| Kind | Family | Icon | Units | Review diff | Sample summary | Check | Stage |',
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
          `| ${entry.kind} | — | — | — | ${basis} | — | NOT RUN (no display yet; shown as other with element counts) | ${planned[entry.kind] ?? '**missing**'} |`,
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
      const report = await kindDisplayConformanceReport(kind);
      problems.push(...report.problems.map((p) => `${entry.kind}: ${p}`));
      for (const [rule, status] of Object.entries(report.rules))
        if (status !== 'pass') problems.push(`${entry.kind}: ${rule} ${status}`);
      const sample = await displaySampleOf(kind);
      const text = sample
        ? formatChangeSummary(summarizeChange(kind, sample.before, sample.after))
        : '—';
      const failed = Object.entries(report.rules).filter(([, v]) => v !== 'pass');
      rows.push(
        `| ${entry.kind} | ${d.family} | ${d.iconName} | ${d.units.map((u) => `${u.id} (${u.label.ja} / ${u.label.en}${u.at ? `, \`${u.at}\`` : ''})`).join(', ') || '—'} | ${basis} | ${text} | ${failed.length ? `FAIL (${failed.map(([k, v]) => `${k} ${word(v)}`).join(', ')})` : `PASS ${Object.keys(report.rules).length}/${Object.keys(report.rules).length}`} | declared |`,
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
        conformance: { rules: report.rules },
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
      "**Sample summary**: the kind's own conformance sample (the same operations the agent-operations check runs), counted from the review diff Hosts review it with. **Check**: the shared display check on that sample (declaration valid, every change counted once, the same input gives the same summary, no change gives none). A kind without a display is still shown (family other, changes counted as elements and settings); **NOT RUN** is never counted as passing.",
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
});
