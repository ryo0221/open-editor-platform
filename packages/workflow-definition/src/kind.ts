import { defineKind } from '@editor-platform/artifact-kinds';
import type { KindOperations } from '@editor-platform/artifact-kinds/operations';
import {
  isOwdDefinition,
  workflowDefinitionCommand,
  type OwdDefinition,
  type WorkflowDefinitionIntent,
} from './model';

/**
 * `definition.intents` (docs/agent-operations-design.md K3, O2): the existing Workflow Definition
 * intent batch (gates included) as one declared operation. The batch is JSON text (the declaration
 * schema has one type per field). Intents name their IDs, so preparing the same request again gives
 * the same result. The whole batch applies or nothing does, and the result must still open as a
 * definition (`applyWorkflowDefinitionIntents`). Gate changes are proposals only; the Host shows
 * them with `workflowDefinitionGateChanges` before a person adopts them.
 */
const DEFINITION_INTENTS = 'definition.intents';
const intentTypes = new Set<string>([
  'add',
  'set-fields',
  'set-definition',
  'delete',
  'rename-id',
  'move',
  'set-rule',
  'add-gate',
  'set-gate',
  'delete-gate',
] satisfies WorkflowDefinitionIntent['type'][]);
function intentsOf(input: unknown): unknown {
  return JSON.parse((input as { intents: string }).intents) as unknown;
}
function intentListProblem(value: unknown): string | undefined {
  if (!Array.isArray(value) || !value.length || value.length > 1000)
    return 'Expected a bounded workflow definition intent batch';
  for (const [i, raw] of value.entries()) {
    const type = (raw as { type?: unknown } | null)?.type;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
      return `intent ${i} is not an object`;
    if (typeof type !== 'string' || !intentTypes.has(type))
      return `intent ${i} has an unknown type`;
  }
  return undefined;
}

export const workflowDefinitionOperations: KindOperations<OwdDefinition> = {
  declarations: [
    {
      id: DEFINITION_INTENTS,
      version: '1.0.0',
      title: 'Apply Workflow Definition intents',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['intents'],
        properties: { intents: { type: 'string', maxLength: 20000 } },
      },
    },
  ],
  adapter: {
    checkInput: (_id, input) => {
      let value: unknown;
      try {
        value = intentsOf(input);
      } catch {
        return ['intents is not JSON text'];
      }
      const problem = intentListProblem(value);
      return problem ? [problem] : [];
    },
    command: (_id, input) =>
      workflowDefinitionCommand(intentsOf(input) as WorkflowDefinitionIntent[]),
  },
};

/**
 * The Workflow Definition kind, headless (docs/kind-registry-design.md): an OWD format 1 or 2
 * definition. Hosts that store definitions as Artifacts register it; the Editor view stays in
 * the package's main entry.
 */
export const workflowDefinitionKind = defineKind<OwdDefinition>({
  kind: 'workflow-definition',
  area: 'office',
  label: 'Workflow Definition',
  icon: '⇢',
  description: 'Edit phases, deliverables, acceptance and gates of a workflow definition',
  creatable: false,
  create: (count) => ({
    name: `Workflow Definition ${count}`,
    content: {
      format: 1,
      id: `definition-${count}`,
      version: '0.1.0',
      title: `Workflow Definition ${count}`,
      purpose: '',
      phases: [],
      deliverables: [],
      acceptance: [],
    } as unknown as OwdDefinition,
  }),
  validate: isOwdDefinition,
  operations: workflowDefinitionOperations,
});
