import {
  editBatchRequest,
  typedEditOperations,
  type KindOperations,
} from '@editor-platform/artifact-kinds/operations';
import {
  applyLadderOperation,
  assertLadderOperation,
  ladderSelfHoldExample,
  type LadderDocument,
  type LadderOperation,
} from '@editor-platform/ladder-core';

/**
 * Ladder operations (docs/agent-operations-design.md K3, O4): the model's typed operations
 * (`applyLadderOperation`, validated after each) as one batch, limited to the program settings
 * and to replacing, moving or deleting rungs and variables that exist. New rungs and variables
 * stay with people.
 */
const LADDER_EDITS = 'ladder.edits';
export const LADDER_AGENT_TYPES: readonly LadderOperation['type'][] = [
  'setProgram',
  'updateRungs',
  'deleteRungs',
  'moveRung',
  'updateVariable',
  'deleteVariables',
];

function shapeProblem(edit: unknown) {
  try {
    assertLadderOperation(edit);
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

function check(edit: LadderOperation & Record<string, unknown>, content: LadderDocument) {
  const problem = shapeProblem(edit);
  if (problem) return problem;
  if (edit.type === 'updateRungs') {
    const ids = new Set(content.rungs.map((r) => r.id));
    const missing = edit.rungs.find((r) => !ids.has(r.id));
    if (missing) return `updateRungs may only replace an existing rung (${missing.id})`;
  }
  return undefined;
}

/** Add (or remove) "(agent)" at the end of the selected (or first) rung's comment. */
function example(content: LadderDocument, selected: readonly string[]) {
  const rung = content.rungs.find((r) => selected.includes(r.id)) ?? content.rungs[0];
  if (!rung) return undefined;
  const mark = ' (agent)';
  const before = rung.comment ?? '';
  const comment = before.endsWith(mark) ? before.slice(0, -mark.length) : before + mark;
  const op: LadderOperation = { type: 'updateRungs', rungs: [{ ...rung, comment }] };
  return {
    summary: `ラング ${rung.id} の説明を書き換える`,
    operations: [editBatchRequest(LADDER_EDITS, [op])],
  };
}

export const ladderOperations: KindOperations<LadderDocument> = {
  ...typedEditOperations<LadderDocument, LadderOperation>({
    id: LADDER_EDITS,
    title:
      "Change the program, or change, move or delete existing rungs and variables (the model's typed operations as JSON)",
    label: 'Agent ladder edit',
    types: LADDER_AGENT_TYPES,
    apply: applyLadderOperation,
    check,
  }),
  conformance: {
    content: ladderSelfHoldExample,
    operationsFor: (content) => example(content, [])?.operations ?? [],
    // A type the kind does not open to agents.
    outside: [
      editBatchRequest(LADDER_EDITS, [
        { type: 'insertVariable', variable: { name: 'X', type: 'BOOL', role: 'internal' } },
      ]),
    ],
    example,
  },
};
