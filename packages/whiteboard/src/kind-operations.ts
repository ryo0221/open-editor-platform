import type {
  KindOperations,
  OperationRequest,
  OperationSchema,
} from '@editor-platform/artifact-kinds/operations';
import {
  command,
  selectedRoots,
  withCommandReads,
  type EditorCommand,
} from '@editor-platform/editor-core';
import {
  arrangeBoard,
  makeWhiteboardNode,
  patchNodes,
  type WhiteboardContent,
  type WhiteboardNodeKind,
} from './model';
import { whiteboardProposalDiff } from './proposal-diff';
import { sectionAt, transformBoardCommand } from './sections';

/**
 * Whiteboard operations (docs/agent-operations-design.md K3, O3a): the board's own commands for
 * nodes and connectors. New nodes and connectors name their IDs (deterministic recheck). Preparing,
 * checks, review, recheck, adoption and Undo are the shared contract.
 */
const str = (maxLength: number) => ({ type: 'string' as const, maxLength });
const num = { type: 'number' as const, minimum: -1_000_000, maximum: 1_000_000 };
// Frames are not part of the current schema (version 3 uses sections), so they are not offered.
const NODE_KINDS: WhiteboardNodeKind[] = ['sticky', 'rectangle', 'ellipse', 'text'];
const declare = (
  id: string,
  title: string,
  properties: Record<string, OperationSchema>,
  required = Object.keys(properties),
) => ({
  id,
  version: '1.0.0',
  title,
  inputSchema: {
    type: 'object' as const,
    additionalProperties: false as const,
    required,
    properties,
  },
});
type Input = {
  id?: string;
  node?: string;
  kind?: string;
  text?: string;
  from?: string;
  to?: string;
  x?: number;
  y?: number;
  dx?: number;
  dy?: number;
};
const reading = (cmd: EditorCommand<WhiteboardContent>, ids: string[]) =>
  withCommandReads(cmd, { content: ids });
/** The board's own lock/hide rule (as patchNodes and arrangeBoard apply it) before a move. */
const editable = (ids: string[], cmd: EditorCommand<WhiteboardContent>) => ({
  ...cmd,
  apply: (d: WhiteboardContent) => {
    patchNodes(ids, {}).apply(d);
    return cmd.apply(d);
  },
});
const taken = (d: WhiteboardContent, id: string) =>
  d.nodes.some((n) => n.id === id) || d.connectors.some((c) => c.id === id);

export const whiteboardOperations: KindOperations<WhiteboardContent> = {
  declarations: [
    declare('node.add', 'Add a node', {
      id: str(64),
      kind: { ...str(16), enum: NODE_KINDS },
      text: str(4000),
      x: num,
      y: num,
    }),
    declare('node.move', 'Move a node (board px)', { node: str(64), dx: num, dy: num }),
    declare('node.set-text', 'Set the text of a node', { node: str(64), text: str(4000) }),
    declare('node.delete', 'Delete a node and its connectors', { node: str(64) }),
    declare('edge.add', 'Connect two nodes', { id: str(64), from: str(64), to: str(64) }),
  ],
  adapter: {
    checkInput: (operation, input, content) => {
      const v = input as Input;
      if ((operation === 'node.add' || operation === 'edge.add') && taken(content, v.id!))
        return [`${v.id} exists`];
      return [];
    },
    command: (operation, input) => {
      const v = input as Input;
      switch (operation) {
        case 'node.add':
          return command('whiteboard.insert', `Add ${v.kind}`, (d: WhiteboardContent) => {
            if (taken(d, v.id!)) throw new Error(`${v.id} exists`);
            const made = makeWhiteboardNode(v.kind as WhiteboardNodeKind);
            const node = {
              ...made,
              id: v.id!,
              text: v.text!,
              bounds: { ...made.bounds, x: v.x!, y: v.y! },
            };
            // Like Surface insertion: the Section at the final bounds holds the node.
            node.sectionId = sectionAt(d, node.bounds)?.id;
            return { ...d, nodes: [...d.nodes, node] };
          });
        case 'node.move':
          return reading(
            editable(
              [v.node!],
              transformBoardCommand([v.node!], { dx: v.dx!, dy: v.dy!, dw: 0, dh: 0 }),
            ),
            [v.node!],
          );
        case 'node.set-text':
          return reading(patchNodes([v.node!], { text: v.text! }), [v.node!]);
        case 'node.delete':
          return reading(arrangeBoard([v.node!], 'delete'), [v.node!]);
        case 'edge.add':
          return reading(
            command('whiteboard.connect', 'Connect nodes', (d: WhiteboardContent) => {
              if (v.from === v.to) throw new Error('Connect two distinct nodes');
              if (taken(d, v.id!)) throw new Error(`${v.id} exists`);
              return {
                ...d,
                connectors: [...d.connectors, { id: v.id!, from: v.from!, to: v.to!, label: '' }],
              };
            }),
            [v.from!, v.to!],
          );
        default:
          throw new Error(`unknown operation ${operation}`);
      }
    },
  },
  review: whiteboardProposalDiff,
  conformance: {
    content: () => {
      const node = makeWhiteboardNode('sticky');
      return {
        schemaVersion: 3,
        sections: [],
        nodes: [{ ...node, id: 'idea', text: 'Idea' }],
        connectors: [],
      };
    },
    operations: [
      op('node.add', { id: 'next', kind: 'sticky', text: 'Next step', x: 400, y: 120 }),
      op('edge.add', { id: 'idea-next', from: 'idea', to: 'next' }),
      op('node.move', { node: 'idea', dx: 20, dy: 10 }),
    ],
    outside: {
      exempt: 'Whiteboard offers no content.patch; every change goes through its operations',
    },
    example: (d, selected) => {
      // Selected roots only (full ancestry, as the Surface moves them): moving a group already
      // moves everything it holds.
      const ids = selectedRoots(
        d.nodes.map((n) => ({ ...n, parentId: n.groupId })),
        selected.filter((id) => d.nodes.some((n) => n.id === id)),
      ).map((n) => n.id);
      const nodes = ids.length ? ids : d.nodes.slice(0, 1).map((n) => n.id);
      if (!nodes.length) return undefined;
      return {
        summary: 'Move the selected items 80 px right and 40 px down.',
        operations: nodes.map((node) => op('node.move', { node, dx: 80, dy: 40 })),
      };
    },
  },
};
function op(id: string, input: Input): OperationRequest {
  return { id, version: '1.0.0', input };
}
