import type {
  KindOperations,
  OperationRequest,
  OperationSchema,
} from '@editor-platform/artifact-kinds/operations';
import { newId } from '@editor-platform/artifact-core';
import { withCommandReads, type EditorCommand } from '@editor-platform/editor-core';
import { Fragment } from 'prosemirror-model';
import { Transform } from 'prosemirror-transform';
import { contentToNode, documentSchema, documentTextOffset } from './engine';
import { localDocumentCommand } from './local-engine-command';
import type { DocumentContent } from './model';
import { documentProposalDiff } from './proposal-diff';
import { documentText, documentTextEditCommand, documentTextblocks } from './text-access';

/**
 * Document operations (docs/agent-operations-design.md K3, O3b). Every change goes through the
 * Document engine (ProseMirror) and its own local-edit checks (citations, live references,
 * schema), as an edit on screen does. Text is addressed by text element (paragraph, heading,
 * list item or table-cell paragraph) and offsets in its plain text, with the text read there.
 * New blocks name their IDs (deterministic recheck).
 */
const str = (maxLength: number) => ({ type: 'string' as const, maxLength });
const ID = str(128);
const OFFSET = { type: 'integer' as const, minimum: 0, maximum: 1_000_000 };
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
  segment?: string;
  block?: string;
  after?: string;
  type?: 'paragraph' | 'heading';
  level?: number;
  start?: number;
  end?: number;
  expected?: string;
  text?: string;
  delta?: number;
};
const reading = (cmd: EditorCommand<DocumentContent>, ids: string[]) =>
  withCommandReads(cmd, { content: ids });
const context = () => ({ origin: 'proposal' as const, transactionId: newId('transaction') });
const topLevel = (d: DocumentContent, id: string) => {
  const index = d.blocks.findIndex((b) => b.id === id);
  if (index < 0) throw new Error(`no block ${id}`);
  return index;
};
/** Every engine node ID (top-level blocks, list and table-cell paragraphs, inline IDs). */
function engineIds(d: DocumentContent) {
  const ids = new Set<string>();
  contentToNode(d).descendants((node) => {
    if (node.attrs.id != null) ids.add(String(node.attrs.id));
    return true;
  });
  return ids;
}
/** Plain-text ranges of the formatting runs (text nodes) of one text element. */
function textRuns(d: DocumentContent, segment: string) {
  const block = documentTextblocks(contentToNode(d)).find((b) => b.id === segment);
  const runs: { start: number; text: string }[] = [];
  block?.node.forEach((child, pos) => {
    if (child.isText)
      runs.push({ start: documentTextOffset(block.node, pos), text: child.text ?? '' });
  });
  return runs;
}
/** Position of the top-level block at `index` (or the end) in the engine document. */
function blockPos(doc: ReturnType<typeof contentToNode>, index: number) {
  let pos = 0;
  for (let i = 0; i < index; i++) pos += doc.child(i).nodeSize;
  return pos;
}
function engineEdit(
  d: DocumentContent,
  change: (tr: Transform) => void,
): EditorCommand<DocumentContent> {
  const tr = new Transform(contentToNode(d));
  change(tr);
  return localDocumentCommand(d, tr.doc, context()).command;
}

function documentCommand(
  operation: string,
  v: Input,
  d: DocumentContent,
): EditorCommand<DocumentContent> {
  switch (operation) {
    case 'text.replace':
      return reading(
        documentTextEditCommand(
          d,
          [
            {
              segmentId: v.segment!,
              start: v.start!,
              end: v.end!,
              expected: v.expected!,
              text: v.text!,
            },
          ],
          context(),
        ),
        [v.segment!],
      );
    case 'block.insert': {
      if (engineIds(d).has(v.id!)) throw new Error(`${v.id} exists`);
      const index = v.after ? topLevel(d, v.after) + 1 : 0;
      const node =
        v.type === 'heading'
          ? documentSchema.nodes.heading.create(
              { id: v.id, level: v.level ?? 2 },
              v.text ? documentSchema.text(v.text) : null,
            )
          : documentSchema.nodes.paragraph.create(
              { id: v.id },
              v.text ? documentSchema.text(v.text) : null,
            );
      return reading(
        engineEdit(d, (tr) => tr.insert(blockPos(tr.doc, index), Fragment.from(node))),
        v.after ? [v.after] : [],
      );
    }
    case 'block.delete': {
      const index = topLevel(d, v.block!);
      if (d.blocks.length < 2) throw new Error('A document keeps at least one block');
      return reading(
        engineEdit(d, (tr) => {
          const from = blockPos(tr.doc, index);
          tr.delete(from, from + tr.doc.child(index).nodeSize);
        }),
        [v.block!],
      );
    }
    case 'block.move': {
      const index = topLevel(d, v.block!),
        target = index + v.delta!;
      if (target < 0 || target >= d.blocks.length) throw new Error('The block cannot move there');
      return reading(
        engineEdit(d, (tr) => {
          const node = tr.doc.child(index),
            from = blockPos(tr.doc, index);
          tr.delete(from, from + node.nodeSize);
          tr.insert(blockPos(tr.doc, target), node);
        }),
        [v.block!],
      );
    }
    default:
      throw new Error(`unknown operation ${operation}`);
  }
}

export const documentOperations: KindOperations<DocumentContent> = {
  declarations: [
    declare(
      'text.replace',
      'Replace text in one text element (offsets in its plain text, with the text read there)',
      { segment: ID, start: OFFSET, end: OFFSET, expected: str(20_000), text: str(20_000) },
    ),
    declare(
      'block.insert',
      'Insert a paragraph or heading after a block (or first)',
      {
        id: ID,
        after: ID,
        type: { ...str(16), enum: ['paragraph', 'heading'] },
        level: { type: 'integer', minimum: 1, maximum: 6 },
        text: str(20_000),
      },
      ['id', 'type', 'text'],
    ),
    declare('block.delete', 'Delete a block', { block: ID }),
    declare('block.move', 'Move a block up or down', {
      block: ID,
      delta: { type: 'integer', minimum: -1000, maximum: 1000 },
    }),
  ],
  adapter: {
    checkInput: (operation, input, content) => {
      const v = input as Input;
      if (operation === 'block.insert' && engineIds(content).has(v.id!)) return [`${v.id} exists`];
      if (operation === 'block.move' && !v.delta) return ['nothing to move'];
      if (operation === 'text.replace' && v.start! > v.end!) return ['start is after end'];
      return [];
    },
    command: (operation, input, content) => documentCommand(operation, input as Input, content),
  },
  review: documentProposalDiff,
  conformance: {
    content: () => ({
      schemaVersion: 2,
      blocks: [
        { id: 'title', type: 'heading', level: 1, text: 'Plan' },
        { id: 'body', type: 'paragraph', text: 'Draft the plan.' },
      ],
    }),
    operations: [
      op('text.replace', { segment: 'body', start: 0, end: 5, expected: 'Draft', text: 'Review' }),
      op('block.insert', { id: 'next', after: 'body', type: 'paragraph', text: 'Next step.' }),
    ],
    outside: {
      exempt: 'Document offers no content.patch; every change goes through the engine operations',
    },
    example: (d, selected, selection) => {
      // Uppercase the selected text (or the selected or first text elements), as the earlier demo.
      const text = documentText(d);
      const segments = text.segments.filter(
        (s) => selected.includes(s.id) || selected.includes(s.blockId),
      );
      const chosen = segments.length ? segments : text.segments.filter((s) => s.end > s.start);
      // One replacement per formatting run, so each run keeps its own marks; from the end, so a
      // case change that alters a length never moves a later offset.
      const operations = chosen.slice(0, segments.length ? undefined : 1).flatMap((s) => {
        const own = text.text.slice(s.start, s.end);
        const region = selection?.find((a) => a.elementId === s.id)?.region;
        const [start, end] =
          region?.type === 'text' &&
          region.end > region.start &&
          region.end <= own.length &&
          segments.length === 1
            ? [region.start, region.end]
            : [0, own.length];
        return textRuns(d, s.id)
          .flatMap((run) => {
            const from = Math.max(start, run.start),
              to = Math.min(end, run.start + run.text.length);
            if (from >= to) return [];
            const expected = own.slice(from, to),
              upper = expected.toUpperCase();
            return upper === expected
              ? []
              : [
                  op('text.replace', {
                    segment: s.id,
                    start: from,
                    end: to,
                    expected,
                    text: upper,
                  }),
                ];
          })
          .reverse();
      });
      if (!operations.length) return undefined;
      return { summary: 'Convert selected block text to uppercase.', operations };
    },
  },
};
function op(id: string, input: Input): OperationRequest {
  return { id, version: '1.0.0', input };
}
