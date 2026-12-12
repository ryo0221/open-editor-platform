import type { KindOperations, OperationRequest } from '@editor-platform/artifact-kinds/operations';
import {
  NODE_ID,
  createMindmap,
  mindmapProposalCommand,
  mindmapProposalDeclaration,
  mindmapProposalProblems,
  type MindmapContent,
} from '@editor-platform/mindmap-core';

/**
 * Mind Map operations (docs/agent-operations-design.md K3, O3a): the existing branch proposal
 * `edit-branch` (the same declaration and steps PaoBub already publishes), not a new shape. Added
 * branches must name a node ID (`n-` and 32 hex digits) so preparing again gives the same result.
 * The review is the shared structural diff; nodes are keyed by ID there.
 *
 * The `link` step (a link to another artifact) is left out: its field is an object-or-null, which
 * declarations cannot state (one type per field), and links to other artifacts go through the
 * citation flow, not through edits. Every other step is the same as in `edit-branch` 1.1.0.
 */
const EDIT = mindmapProposalDeclaration.id;
const { link: _link, ...stepFields } =
  mindmapProposalDeclaration.inputSchema.properties.steps.items.properties;
const declaration = {
  ...mindmapProposalDeclaration,
  inputSchema: {
    ...mindmapProposalDeclaration.inputSchema,
    properties: {
      ...mindmapProposalDeclaration.inputSchema.properties,
      steps: {
        ...mindmapProposalDeclaration.inputSchema.properties.steps,
        items: {
          ...mindmapProposalDeclaration.inputSchema.properties.steps.items,
          properties: {
            ...stepFields,
            kind: {
              ...stepFields.kind,
              enum: stepFields.kind.enum.filter((k) => k !== 'link'),
            },
          },
        },
      },
    },
  },
};
function unnamed(input: unknown): string | undefined {
  const steps = (input as { steps?: { kind?: string; id?: string }[] }).steps ?? [];
  for (const [i, s] of steps.entries())
    if (s?.kind === 'add' && (typeof s.id !== 'string' || !NODE_ID.test(s.id)))
      return `step ${i} (add) needs an id of the form n-<32 hex digits>`;
  return undefined;
}
const request = (input: unknown): OperationRequest => ({
  id: EDIT,
  version: mindmapProposalDeclaration.version,
  input,
});
/** A free node ID derived from a parent's ID (deterministic, unlike newMindmapNodeId). */
function childId(content: MindmapContent, parent: string) {
  for (let n = 1; ; n++) {
    const id = `n-${parent.slice(2, 26)}${n.toString(16).padStart(8, '0')}`;
    if (!content.nodes[id]) return id;
  }
}

export const mindmapOperations: KindOperations<MindmapContent> = {
  declarations: [declaration],
  adapter: {
    checkInput: (_operation, input, content) => {
      const missing = unnamed(input);
      return missing ? [missing] : mindmapProposalProblems(input, content);
    },
    command: (_operation, input, content) => mindmapProposalCommand(input, content),
  },
  conformance: {
    content: () => createMindmap('Plan'),
    operationsFor: (content) => example(content, [])!.operations,
    outside: { exempt: 'Mind Map offers no content.patch; every change goes through edit-branch' },
    example,
  },
};
/** Add a branch under the selected (or central) topic. */
function example(content: MindmapContent, selected: readonly string[]) {
  const parent = selected.find((id) => content.nodes[id]) ?? content.rootId;
  const id = childId(content, parent);
  return {
    summary: `Add a branch under ${content.nodes[parent].text}.`,
    operations: [request({ steps: [{ kind: 'add', parentId: parent, id, text: 'Next idea' }] })],
  };
}
