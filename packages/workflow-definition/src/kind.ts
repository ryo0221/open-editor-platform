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
const intentsRequest = (list: WorkflowDefinitionIntent[]) => ({
  id: DEFINITION_INTENTS,
  version: '1.0.0',
  input: { intents: JSON.stringify(list) },
});
const blank = (count: number) =>
  ({
    format: 1,
    id: `definition-${count}`,
    version: '0.1.0',
    title: `Workflow Definition ${count}`,
    purpose: '',
    phases: [],
    deliverables: [],
    acceptance: [],
  }) as unknown as OwdDefinition;
/** For the display unit check: two deliverables and two acceptance conditions (blank has none). */
const withDeliverables = () =>
  ({
    ...(blank(1) as object),
    items: [
      { id: 'fact', name: '事実', idForm: 'F-{nn}' },
      { id: 'req', name: '要求', idForm: 'R-{nn}' },
    ],
    deliverables: [
      {
        id: 'notes',
        name: 'メモ',
        form: '文書',
        outline: [{ heading: '事実', describe: '集めた事実', item: 'fact' }],
      },
      {
        id: 'plan-doc',
        name: '計画書',
        form: '文書',
        outline: [{ heading: '要求', describe: '要求', item: 'req' }],
        uses: ['notes'],
      },
    ],
    acceptance: [
      { id: 'notes.ok', text: '事実がある', checkedBy: '人', target: 'notes' },
      { id: 'plan.ok', text: '要求が事実を引く', checkedBy: '人', target: 'plan-doc' },
    ],
  }) as unknown as OwdDefinition;
/** Propose a gate (with a free name) on the first phase, as an outside tool would. */
function example(content: OwdDefinition) {
  const gates = ((content as { gates?: { name?: string }[] }).gates ?? []).map((g) => g.name);
  let n = 1;
  while (gates.includes(`agent-check-${n}`)) n++;
  const phase = (content.phases as { id: string }[] | undefined)?.[0]?.id;
  const gate = {
    name: `agent-check-${n}`,
    run: 'npm test',
    limitSeconds: 120,
    ...(phase ? { phases: [phase] } : {}),
  };
  return {
    summary: `Add the gate ${gate.name}.`,
    operations: [intentsRequest([{ type: 'add-gate', gate }])],
  };
}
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
  // No domain diff adapter: Hosts review with the shared structural diff (reviewDiffOf); the
  // Editor's proposal panel shows the gate changes of the same checked result.
  conformance: {
    content: () => blank(1),
    unitContent: withDeliverables,
    operations: [
      intentsRequest([
        {
          type: 'add',
          kind: 'phase',
          id: 'draft',
          fields: { name: '下書き', purpose: '書く', after: [], deliverables: [], acceptance: [] },
        },
        { type: 'add-gate', gate: { name: 'check', run: 'npm test', phases: ['draft'] } },
      ]),
    ],
    outside: {
      exempt: 'Workflow Definition offers no content.patch; every change goes through intents',
    },
    example,
  },
};

/**
 * The Workflow Definition kind, headless (docs/kind-registry-design.md): an OWD format 1 or 2
 * definition. Hosts that store definitions as Artifacts register it; the Editor view stays in
 * the package's main entry.
 */
export const workflowDefinitionKind = defineKind<OwdDefinition>({
  kind: 'workflow-definition',
  display: {
    family: 'diagram',
    iconName: 'workflow',
    units: [
      { id: 'phase', label: { ja: 'フェーズ', en: 'phase' }, at: '/phases' },
      { id: 'deliverable', label: { ja: '成果物', en: 'deliverable' }, at: '/deliverables' },
      {
        id: 'acceptance',
        label: { ja: '受け入れ条件', en: 'acceptance condition' },
        at: '/acceptance',
      },
      { id: 'gate', label: { ja: 'ゲート', en: 'gate' }, at: '/gates' },
    ],
  },
  area: 'office',
  label: 'Workflow Definition',
  icon: '⇢',
  description: 'Edit phases, deliverables, acceptance and gates of a workflow definition',
  creatable: false,
  create: (count) => ({ name: `Workflow Definition ${count}`, content: blank(count) }),
  validate: isOwdDefinition,
  operations: workflowDefinitionOperations,
});
