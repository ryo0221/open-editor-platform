import { describe, expect, it } from 'vitest';
import { registerKind, type RegisteredKind } from '@editor-platform/artifact-kinds';
import {
  CONTENT_PATCH,
  kindConformanceProblems,
  reviewDiffOf,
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
const planned: Record<string, string> = {
  geo: 'O4',
  animation: 'O4',
  cad: 'O4',
  bim: 'O4',
  character: 'O4',
  simulation: 'O4',
  construction: 'O4',
  pcb: 'O4',
  schematic: 'O4',
  ladder: 'O4',
  cosim: 'O4',
  drawing: 'O4',
  factory: 'O4',
};
// Kinds Hosts register outside the Playground list (the Workflow Definition reference Host).
const others: readonly RegisteredKind[] = [registerKind(workflowDefinitionKind)];
const kinds = [...kindRegistry.all(), ...others];

describe('agent-operations-design §7: every kind and its operations', () => {
  it('lists every kind once: declared and conforming, or planned for a stage', async () => {
    const rows = [
      '| Kind | Area | Operations | content.patch | Review diff | Conformance | Demo example | Stage |',
    ];
    rows.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
    const problems: string[] = [];
    for (const entry of kinds) {
      const kind = entry as unknown as PrepareKind<unknown>;
      const ops = entry.operations;
      if (!ops && withoutOperations[entry.kind]) {
        rows.push(
          `| ${entry.kind} | ${entry.area} | — | — | — | NOT RUN (no operations) | — | ${withoutOperations[entry.kind]} |`,
        );
        continue;
      }
      if (!ops) {
        if (!planned[entry.kind])
          problems.push(`${entry.kind}: no operations and no planned stage`);
        rows.push(
          `| ${entry.kind} | ${entry.area} | — | — | — | NOT RUN (no operations yet) | — | ${planned[entry.kind] ?? '**missing**'} |`,
        );
        continue;
      }
      if (planned[entry.kind])
        problems.push(`${entry.kind}: declares operations but is still planned`);
      const found = await kindConformanceProblems(kind);
      problems.push(...found.map((p) => `${entry.kind}: ${p}`));
      const outside = ops.conformance?.outside;
      // An exempt rule is not run, so it is not counted as passed.
      const exempt =
        outside && 'exempt' in outside
          ? `5/6 run, rule 2 (outside refused) exempt: ${outside.exempt}`
          : '6/6 run';
      rows.push(
        [
          entry.kind,
          entry.area,
          ops.declarations.map((d) => `\`${d.id}@${d.version}\``).join(', ') ||
            '— (content.patch only)',
          ops.patch ? ops.patch.writable.map((w) => `\`${w}\``).join(', ') : 'not offered',
          reviewDiffOf(kind).domain,
          found.length ? `FAIL (${found.length})` : `PASS ${exempt}`,
          ops.conformance?.example ? 'yes' : 'no',
          'declared',
        ]
          .join(' | ')
          .replace(/^/, '| ')
          .concat(' |'),
      );
    }
    for (const name of Object.keys(withoutOperations))
      if (kinds.some((k) => k.kind === name && k.operations))
        problems.push(`${name}: declares operations but is listed as without operations`);
    for (const name of [...Object.keys(planned), ...Object.keys(withoutOperations)])
      if (!kinds.some((k) => k.kind === name)) problems.push(`${name}: planned but not registered`);
    expect(problems).toEqual([]);
    const declared = kinds.filter((k) => k.operations).length;
    const text = [
      '# Agent operations: every kind',
      '',
      'Written by `apps/playground/src/kinds/operations-coverage.test.ts` from the kind registry; do not edit by hand.',
      `Design: [agent-operations-design.md](agent-operations-design.md). ${declared} of ${kinds.length} kinds declare operations.`,
      `Every kind that declares operations runs the shared conformance check (the 6 rules of §2.5) on its own samples with the diff Hosts review it with; a rule a kind is exempt from is not run and is shown as exempt, not as passed. \`${CONTENT_PATCH.id}\` is offered only where a kind names writable places.`,
      'A kind without operations is **NOT RUN**, never counted as passing.',
      '',
      ...rows,
      '',
    ].join('\n');
    await expect(text).toMatchFileSnapshot('../../../../docs/agent-operations-support.md');
  });
});
