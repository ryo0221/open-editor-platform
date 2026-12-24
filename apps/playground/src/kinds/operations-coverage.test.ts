import { describe, expect, it, vi } from 'vitest';
import { registerKind, type RegisteredKind } from '@editor-platform/artifact-kinds';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { JSONReport } from '@playwright/test/reporter';
import { runErrors, testEntries, testKey } from '../../../../scripts/e2e/compare.mjs';
import {
  CONTENT_PATCH,
  OPERATIONS_CONTRACT,
  PREPARE_LIMITS,
  kindConformanceReport,
  operationsContractOf,
  reviewDiffOf,
  type ConformanceReport,
  type ConformanceRuleStatus,
  type KindOperations,
  type PrepareKind,
} from '@editor-platform/artifact-kinds/operations';
import { workflowDefinitionKind } from '@editor-platform/workflow-definition/kind';
import { kindRegistry } from '../model';

/**
 * docs/agent-operations-design.md §7: every kind either declares operations and passes the shared
 * conformance check on its own samples (no exceptions), or says which stage adds them. The table
 * docs/agent-operations-support.md is written from this test, never by hand
 * (`npx vitest run apps/playground/src/kinds/operations-coverage.test.ts -u` after a change).
 */
// Kinds that offer no operations on purpose, and why (an agent comments or uploads instead).
const withoutOperations: Record<string, string> = {
  review:
    'none by design: the compared texts are revisions read from their sources; an agent comments through annotations',
  file: 'none by design: the bytes are an upload (images, PDF, text with its original bytes), not JSON content an agent could patch',
};
const planned: Record<string, string> = {};
/**
 * Where each kind's operations are adopted and undone in the browser (the Playground's External
 * proposal demo, or the Host's own proposal panel): spec file and test title. Playwright must list
 * the exact test once; the run results are in each PR's verification record, not here.
 */
const E2E = 'tests/e2e/agent-operations.spec.ts';
const project = 'desktop';
const loop = (label: string) =>
  [E2E, `${label}: declared operations are prepared, applied as checked, then one Undo`] as const;
const uiRuns: Record<
  string,
  readonly [spec: string, title: string, requires?: 'CAD_OCCT_DIST'] | { notRun: string }
> = {
  estimate: loop('見積・積算'),
  analysis: loop('計算・分析ノート'),
  'business-process': loop('業務プロセス'),
  'business-finance': loop('事業収支'),
  'kpi-tree': loop('KPIツリー'),
  research: loop('リサーチ'),
  animation: loop('Animation'),
  'fiction-map': loop('Fiction Map'),
  geo: loop('Geo'),
  'structured-graph': [
    E2E,
    'Graph: the structural diff shows before/after places and unknown units, then one Undo',
  ],
  'react-ui': [
    E2E,
    'React UI: the edit batch on the Host starter is prepared, applied as checked, then one Undo',
  ],
  document: loop('Document'),
  data: [
    'tests/e2e/proposal-review.spec.ts',
    'Data proposal shows the same record change from Grid, Kanban and Timeline',
  ],
  whiteboard: [
    'tests/e2e/proposal-review.spec.ts',
    'Whiteboard proposal previews a move in board pixels before it is applied',
  ],
  mindmap: [
    E2E,
    'Mind Map: edit-branch is reviewed with the shared structural diff, then one Undo',
  ],
  design: [
    E2E,
    'Design: declared operations are reviewed with the Design diff and applied as checked',
  ],
  slide: loop('Slide Deck'),
  schedule: loop('Schedule'),
  cad: [
    'tests/e2e/cad-playground.spec.ts',
    'agent operations: a CAD parameter change is prepared, applied as checked, then one Undo',
    'CAD_OCCT_DIST',
  ],
  bim: loop('Building'),
  character: [E2E, 'Character: a part rename is prepared, applied as checked, then one Undo'],
  simulation: {
    notRun:
      'a new simulation has no load and needs a saved CAD source; covered by the headless rules only',
  },
  construction: [
    'tests/e2e/construction-playground.spec.ts',
    'agent operations: a task duration change is prepared, applied as checked, then one Undo',
    'CAD_OCCT_DIST',
  ],
  pcb: loop('Circuit board'),
  schematic: loop('Schematic'),
  ladder: loop('Ladder'),
  cosim: loop('Co-simulation'),
  drawing: loop('Drawing'),
  factory: loop('Factory'),
  'workflow-definition': [
    E2E,
    'Workflow Definition: an agent gate proposal applies only as the checked result',
  ],
};
// Listing is discovery only: even runnable tests have status "skipped" in --list JSON.
async function listUiTests() {
  const specs = new Set(Object.values(uiRuns).flatMap((ui) => ('notRun' in ui ? [] : [ui[0]])));
  const dir = await mkdtemp(join(tmpdir(), 'oep-list-'));
  try {
    const file = join(dir, 'list.json');
    await promisify(execFile)(
      process.execPath,
      [
        'node_modules/@playwright/test/cli.js',
        'test',
        '--list',
        '--reporter=json',
        ...specs,
        '--project',
        project,
      ],
      {
        cwd: fileURLToPath(new URL('../../../../', import.meta.url)),
        env: { ...process.env, E2E_SUITE: 'default', PLAYWRIGHT_JSON_OUTPUT_FILE: file },
        timeout: 90_000,
      },
    );
    const report: JSONReport = JSON.parse(await readFile(file, 'utf8'));
    const errors = runErrors(report);
    if (errors.length) throw new Error(errors.join('\n'));
    return testEntries(report);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

type ListedTest = {
  key: string;
  test: Pick<ReturnType<typeof testEntries>[number]['test'], 'annotations' | 'expectedStatus'>;
};
function uiProblem(entries: ListedTest[], spec: string, title: string, requires?: 'CAD_OCCT_DIST') {
  if (!spec.startsWith('tests/e2e/')) return `unexpected UI spec path: ${spec}`;
  const key = testKey(project, spec.replace(/^tests\/e2e\//, ''), title);
  const found = entries.filter((entry) => entry.key === key);
  if (found.length !== 1)
    return `${key}: Playwright listed ${found.length} tests, expected exactly one`;
  const { expectedStatus, annotations } = found[0].test;
  if (expectedStatus === 'passed') return undefined;
  // These two specs are registered even on machines without the optional CAD kernel.
  const skips = annotations.filter((a) => a.type === 'skip' || a.type === 'fixme');
  if (
    expectedStatus === 'skipped' &&
    requires &&
    !process.env[requires] &&
    skips.length === 1 &&
    skips[0].type === 'skip' &&
    skips[0].description === `${requires} is not set`
  )
    return undefined;
  return `${key}: expected status is ${expectedStatus}`;
}

const word = (status: ConformanceRuleStatus) =>
  ({ pass: 'PASS', fail: 'FAIL', 'not-run': 'NOT RUN', exempt: 'exempt' })[status];
/** Adoption holds when the adopted content is the checked one and the recheck before it holds. */
const adoptOf = (report: ConformanceReport): ConformanceRuleStatus =>
  report.rules.identical === 'fail' || report.rules.recheck === 'fail'
    ? 'fail'
    : report.rules.identical === 'pass' && report.rules.recheck === 'pass'
      ? 'pass'
      : 'not-run';
// Kinds Hosts register outside the Playground list (the Workflow Definition reference Host).
const others: readonly RegisteredKind[] = [registerKind(workflowDefinitionKind)];
const kinds = [...kindRegistry.all(), ...others];

describe('agent-operations-design §7: every kind and its operations', () => {
  it('requires one runnable registration with the full project, spec and title', () => {
    const [spec, title] = loop('Geo');
    const key = testKey(project, 'agent-operations.spec.ts', title);
    const entry: ListedTest = { key, test: { expectedStatus: 'passed', annotations: [] } };
    expect(uiProblem([entry], spec, title)).toBeUndefined();
    expect(uiProblem([], spec, title)).toBeTruthy();
    expect(uiProblem([entry, entry], spec, title)).toBeTruthy();
    expect(uiProblem([entry], spec, 'Geo')).toBeTruthy();
    expect(uiProblem([entry], 'tests/e2e/elsewhere.spec.ts', title)).toBeTruthy();
    expect(
      uiProblem(
        [{ ...entry, key: testKey('mobile', 'agent-operations.spec.ts', title) }],
        spec,
        title,
      ),
    ).toBeTruthy();
    expect(
      uiProblem([{ key, test: { ...entry.test, expectedStatus: 'skipped' } }], spec, title),
    ).toBeTruthy();
  });

  it('accepts only the declared missing-kernel condition for a registered CAD test', () => {
    const ui = uiRuns.cad;
    if ('notRun' in ui) throw Error('missing CAD test');
    const [spec, title, requires] = ui;
    const entry: ListedTest = {
      key: testKey(project, 'cad-playground.spec.ts', title),
      test: {
        expectedStatus: 'skipped',
        annotations: [{ type: 'skip', description: 'CAD_OCCT_DIST is not set' }],
      },
    };
    try {
      vi.stubEnv('CAD_OCCT_DIST', undefined);
      expect(uiProblem([entry], spec, title, requires)).toBeUndefined();
      expect(uiProblem([entry], spec, title)).toBeTruthy();
      vi.stubEnv('CAD_OCCT_DIST', 'configured');
      expect(uiProblem([entry], spec, title, requires)).toBeTruthy();
      vi.stubEnv('CAD_OCCT_DIST', undefined);
      entry.test.annotations.push({ type: 'skip', description: 'other reason' });
      expect(uiProblem([entry], spec, title, requires)).toBeTruthy();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('lists every kind once: declared and conforming, or planned for a stage', async () => {
    const entries = await listUiTests();
    const rows = [
      '| Kind | Area | Operations | content.patch | Host inputs | Review diff | Conformance | Adopt (headless) | Undo (headless) | UI E2E (adopt + Undo) | Stage |',
    ];
    rows.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
    const problems: string[] = [];
    const catalog: unknown[] = [];
    const hostInputsOf = (entry: (typeof kinds)[number]) =>
      entry.hostInputs
        ?.map(
          (i) =>
            `\`${i.name}: ${i.type.replaceAll('|', '\\|')}\`${i.required ? '' : ' (optional)'} → ${i.affects.join(', ')}`,
        )
        .join(', ') || 'none';
    for (const entry of kinds) {
      const kind = entry as unknown as PrepareKind<unknown>;
      const ops = entry.operations;
      const hostInputs = (entry.hostInputs ?? []).map((i) => ({ ...i }));
      if (!ops && withoutOperations[entry.kind]) {
        rows.push(
          `| ${entry.kind} | ${entry.area} | — | — | ${hostInputsOf(entry)} | — | NOT RUN (no operations) | — | — | — | ${withoutOperations[entry.kind]} |`,
        );
        if (uiRuns[entry.kind])
          problems.push(`${entry.kind}: has no operations but lists a UI run`);
        catalog.push({
          kind: entry.kind,
          area: entry.area,
          label: entry.label,
          status: 'without-operations',
          reason: withoutOperations[entry.kind],
          hostInputs,
        });
        continue;
      }
      if (!ops) {
        if (!planned[entry.kind])
          problems.push(`${entry.kind}: no operations and no planned stage`);
        rows.push(
          `| ${entry.kind} | ${entry.area} | — | — | ${hostInputsOf(entry)} | — | NOT RUN (no operations yet) | — | — | — | ${planned[entry.kind] ?? '**missing**'} |`,
        );
        catalog.push({
          kind: entry.kind,
          area: entry.area,
          label: entry.label,
          status: 'planned',
          stage: planned[entry.kind] ?? null,
          hostInputs,
        });
        continue;
      }
      if (planned[entry.kind])
        problems.push(`${entry.kind}: declares operations but is still planned`);
      const report = await kindConformanceReport(kind);
      if (!report) {
        problems.push(`${entry.kind}: the kind has no conformance samples`);
        continue;
      }
      problems.push(...report.problems.map((p) => `${entry.kind}: ${p}`));
      // An exempt rule is not run, so it is not counted as passed.
      const ranRules = Object.values(report.rules).filter(
        (r) => r === 'pass' || r === 'fail',
      ).length;
      for (const [rule, status] of Object.entries(report.rules))
        if (status === 'not-run') problems.push(`${entry.kind}: ${rule} was not run`);
      const exemptText = [
        report.outsideExempt && `outside refused exempt: ${report.outsideExempt}`,
        report.diffExempt && `domain diff exempt: ${report.diffExempt}`,
      ]
        .filter(Boolean)
        .join('; ');
      const failedRules = Object.entries(report.rules)
        .filter(([, v]) => v === 'fail')
        .map(([k]) => k);
      const conformance = failedRules.length
        ? `FAIL (${failedRules.join(', ')})`
        : `PASS ${ranRules}/${Object.keys(report.rules).length} run${exemptText ? `, ${exemptText}` : ''}`;
      const ui = uiRuns[entry.kind];
      let uiText: string;
      if (!ui) {
        problems.push(`${entry.kind}: no UI run listed and no reason it is not run`);
        uiText = '**missing**';
      } else if ('notRun' in ui) uiText = `NOT RUN: ${ui.notRun}`;
      else {
        const [spec, title, requires] = ui;
        const problem = uiProblem(entries, spec, title, requires);
        if (problem) problems.push(`${entry.kind}: ${problem}`);
        uiText = `\`${project} › ${spec.replace('tests/e2e/', '')}\` ${title}${requires ? ` (requires ${requires})` : ''}`;
      }
      const adopt = adoptOf(report);
      rows.push(
        [
          entry.kind,
          entry.area,
          ops.declarations.map((d) => `\`${d.id}@${d.version}\``).join(', ') ||
            '— (content.patch only)',
          ops.patch ? ops.patch.writable.map((w) => `\`${w}\``).join(', ') : 'not offered',
          hostInputsOf(entry),
          reviewDiffOf(kind).domain,
          conformance,
          word(adopt),
          word(report.rules.undo),
          uiText,
          'declared',
        ]
          .join(' | ')
          .replace(/^/, '| ')
          .concat(' |'),
      );
      catalog.push({
        kind: entry.kind,
        area: entry.area,
        label: entry.label,
        status: 'declared',
        operationsContract: await operationsContractOf(ops as KindOperations<unknown>),
        operations: ops.declarations.map((d) => ({
          id: d.id,
          version: d.version,
          title: d.title,
          inputSchema: d.inputSchema,
        })),
        contentPatch: ops.patch ? { writable: [...ops.patch.writable] } : null,
        reviewDiff: reviewDiffOf(kind).domain,
        hostInputs,
        conformance: {
          rules: report.rules,
          ...(report.outsideExempt ? { outsideExempt: report.outsideExempt } : {}),
          ...(report.diffExempt ? { diffExempt: report.diffExempt } : {}),
        },
        adoption: { headless: adopt, undo: report.rules.undo },
        ui:
          ui && 'notRun' in ui
            ? { notRun: ui.notRun }
            : ui
              ? { project, spec: ui[0], test: ui[1], ...(ui[2] ? { requires: ui[2] } : {}) }
              : null,
      });
    }
    for (const name of Object.keys(withoutOperations))
      if (kinds.some((k) => k.kind === name && k.operations))
        problems.push(`${name}: declares operations but is listed as without operations`);
    for (const name of [
      ...Object.keys(planned),
      ...Object.keys(withoutOperations),
      ...Object.keys(uiRuns),
    ])
      if (!kinds.some((k) => k.kind === name)) problems.push(`${name}: listed but not registered`);
    expect(problems).toEqual([]);
    const declared = kinds.filter((k) => k.operations).length;
    const text = [
      '# Agent operations: every kind',
      '',
      'Written by `apps/playground/src/kinds/operations-coverage.test.ts` from the kind registry; do not edit by hand. The same run writes the machine-readable [agent-operations-catalog.json](agent-operations-catalog.json).',
      `Design: [agent-operations-design.md](agent-operations-design.md). ${declared} of ${kinds.length} kinds declare operations (Workflow Definition is registered outside the Playground list and counted here).`,
      `Every kind that declares operations runs the shared conformance check (§2.5) on its own samples with the diff Hosts review it with, rule by rule; a rule a kind is exempt from is not run and is shown as exempt, not as passed. \`${CONTENT_PATCH.id}\` is offered only where a kind names writable places.`,
      '**Adopt (headless)**: the adopted content is the checked result, the record and the reviewed diff, and the recheck before adoption holds. **Undo (headless)**: one Undo returns to the source. Both come from this run.',
      '**UI E2E**: the project, spec and full test title listed by Playwright for adoption and Undo. Listing does not execute a test. See each PR verification record for results. **NOT RUN** is never counted as passing.',
      '**Host inputs**: what a Host supplies to build the kind, and what each input changes.',
      '',
      ...rows,
      '',
    ].join('\n');
    await expect(text).toMatchFileSnapshot('../../../../docs/agent-operations-support.md');
    const json = {
      format: 'oep.agent-operations-catalog@1',
      contract: OPERATIONS_CONTRACT,
      sharedOperations: [{ id: CONTENT_PATCH.id, version: CONTENT_PATCH.version }],
      limits: PREPARE_LIMITS,
      kinds: catalog,
    };
    await expect(`${JSON.stringify(json, null, 2)}\n`).toMatchFileSnapshot(
      '../../../../docs/agent-operations-catalog.json',
    );
  }, 120_000);
});
