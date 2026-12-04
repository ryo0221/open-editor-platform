/**
 * Document as a citation destination (docs/cross-artifact-citation-design.md 6.2・6.6, stage O2e).
 *
 * - A `display` citation (`oep/image-png@1`, placement `object`) is a figure: an image block owned
 *   by its citation. Address `oep.document.block@1` `{ blockId }`.
 * - A `value` citation (`oep/quantity@1`, placement `inline`) is an inline run of a paragraph or a
 *   heading. Address `oep.document.inline@1` `{ blockId, inlineId }`.
 *
 * Moving a figure among blocks or a value within its block keeps the address; moving a value to
 * another block changes it (and so needs a new handle). Native content keeps only
 * `{ schemaVersion: 1, citationId, handle }` (with the inline ID for a value); the document is
 * schema 3 once it holds one. Where a new citation goes in the document is the surface's choice
 * (`position`), not part of the address.
 */
import { clone, newId } from '@editor-platform/artifact-core';
import {
  IMAGE_PNG_REPRESENTATION,
  QUANTITY_REPRESENTATION,
} from '@editor-platform/artifact-references/citations';
import { immutableCommand } from '@editor-platform/editor-core';
import type {
  AcceptedCitationDeclaration,
  CitationDestinationAdapter,
  CitationOperation,
  CitationPlace,
  CitationRef,
  HeldCitation,
} from '@editor-platform/extension-contract';
import {
  documentCitationEntries,
  documentNodeIds,
  isDocument,
  type DocumentBlock,
  type DocumentContent,
  type InlineSpan,
} from './model';

export const DOCUMENT_BLOCK_ADDRESS = Object.freeze({ kind: 'oep.document.block', version: 1 });
export const DOCUMENT_INLINE_ADDRESS = Object.freeze({ kind: 'oep.document.inline', version: 1 });
/** What Document declares under `citations@0-draft` `accepts`. */
export const documentCitationAccepts: readonly AcceptedCitationDeclaration[] = Object.freeze([
  Object.freeze({
    usage: 'display',
    representation: IMAGE_PNG_REPRESENTATION,
    destination: Object.freeze({ address: DOCUMENT_BLOCK_ADDRESS, placement: 'object' }),
  }),
  Object.freeze({
    usage: 'value',
    representation: QUANTITY_REPRESENTATION,
    destination: Object.freeze({ address: DOCUMENT_INLINE_ADDRESS, placement: 'inline' }),
  }),
]);
export const documentCitationOperations: readonly CitationOperation[] = Object.freeze([
  'insert',
  'update',
  'move',
  'remove',
  'duplicate',
]);

export const documentFigurePlace = (blockId: string): CitationPlace =>
  Object.freeze({
    address: Object.freeze({ ...DOCUMENT_BLOCK_ADDRESS, value: Object.freeze({ blockId }) }),
    placement: 'object',
  });
export const documentValuePlace = (blockId: string, inlineId: string): CitationPlace =>
  Object.freeze({
    address: Object.freeze({
      ...DOCUMENT_INLINE_ADDRESS,
      value: Object.freeze({ blockId, inlineId }),
    }),
    placement: 'inline',
  });

type Address =
  | { kind: 'figure'; blockId: string }
  | { kind: 'value'; blockId: string; inlineId: string };
const id = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 256;
/**
 * A node ID a citation creates (a cited figure's block, a cited value's inline node): no colon,
 * so it never takes an ID the engine derives (`<item>:text`, `<table>:cell:r:c`).
 */
const nodeId = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(v);
function addressOf(place: CitationPlace): Address | undefined {
  const a = place.address;
  const v = a.value as Record<string, unknown> | null;
  if (!v || typeof v !== 'object' || a.version !== 1) return undefined;
  if (a.kind === DOCUMENT_BLOCK_ADDRESS.kind && place.placement === 'object')
    return Object.keys(v).length === 1 && nodeId(v.blockId)
      ? { kind: 'figure', blockId: v.blockId }
      : undefined;
  if (a.kind === DOCUMENT_INLINE_ADDRESS.kind && place.placement === 'inline')
    return Object.keys(v).length === 2 && id(v.blockId) && nodeId(v.inlineId)
      ? { kind: 'value', blockId: v.blockId, inlineId: v.inlineId }
      : undefined;
  return undefined;
}
const textBlock = (b: DocumentBlock | undefined) =>
  !!b && (b.type === 'paragraph' || b.type === 'heading');

/**
 * Where the surface wants a new citation: a figure goes after `afterBlockId` (at the end when
 * absent or gone); a value goes at `runIndex` runs into its block, or at the plain-text offset
 * `textOffset` (splitting the run there; a quoted value is never split), else at the end.
 * Cited values have no text, so `valuesBefore` says how many of those sitting at that offset
 * stay before the new one (the caret's side of them).
 */
export interface DocumentCitationPosition {
  afterBlockId?: string;
  runIndex?: number;
  textOffset?: number;
  valuesBefore?: number;
}

/** Adjacent runs with the same formatting read as one: removing a cited run joins its sides. */
function joined(spans: InlineSpan[]): InlineSpan[] {
  const out: InlineSpan[] = [];
  for (const span of spans) {
    const last = out.at(-1);
    const { text: _a, ...a } = last ?? { text: '' };
    const { text: _b, ...b } = span;
    if (
      last &&
      !last.citedValue &&
      !span.citedValue &&
      !last.liveQuote &&
      !span.liveQuote &&
      JSON.stringify(a) === JSON.stringify(b)
    )
      out[out.length - 1] = { ...last, text: last.text + span.text };
    else if (span.text || span.citedValue || span.liveQuote) out.push(span);
  }
  return out;
}
const withSchema3 = (content: DocumentContent, blocks: DocumentBlock[]): DocumentContent => {
  const next: DocumentContent = { ...content, schemaVersion: 3, blocks };
  if (!isDocument(next)) throw new Error('The citation edit does not make a valid document');
  return next;
};
function located(content: DocumentContent, citationId: string) {
  const entry = documentCitationEntries(content.blocks).find(
    (e) => e.citation.citationId === citationId,
  );
  if (!entry) throw new Error('Unknown citation');
  return entry;
}
const taken = (content: DocumentContent) =>
  new Set([
    ...documentNodeIds(content.blocks),
    ...documentCitationEntries(content.blocks).flatMap((e) => (e.inlineId ? [e.inlineId] : [])),
  ]);
function figure(blockId: string, ref: CitationRef, like?: DocumentBlock): DocumentBlock {
  return {
    ...(like ? { alt: like.alt, width: like.width, caption: like.caption, align: like.align } : {}),
    id: blockId,
    type: 'image',
    text: '',
    citation: { schemaVersion: 1, citationId: ref.citationId, handle: ref.handle },
  };
}
const valueRun = (inlineId: string, ref: CitationRef): InlineSpan => ({
  text: '',
  citedValue: {
    id: inlineId,
    citation: { schemaVersion: 1, citationId: ref.citationId, handle: ref.handle },
  },
});
/** Splits the block's runs at a run index and puts the cited run there. */
function insertRun(
  block: DocumentBlock,
  run: InlineSpan,
  index?: number,
  textOffset?: number,
  valuesBefore = 0,
): DocumentBlock {
  const rich = [...(block.rich ?? (block.text ? [{ text: block.text }] : []))];
  if (index === undefined && textOffset !== undefined) {
    let left = Math.max(0, textOffset);
    let skip = valuesBefore;
    for (let i = 0; i <= rich.length; i++) {
      const span = rich[i];
      if (left === 0 && span?.citedValue && skip > 0) {
        skip--;
        continue;
      }
      if (!span || left === 0) {
        index = i;
        break;
      }
      if (left < span.text.length && !span.liveQuote && !span.citedValue) {
        rich.splice(
          i,
          1,
          { ...span, text: span.text.slice(0, left) },
          {
            ...span,
            text: span.text.slice(left),
          },
        );
        index = i + 1;
        break;
      }
      left = Math.max(0, left - span.text.length);
    }
  }
  const at = index === undefined ? rich.length : Math.max(0, Math.min(index, rich.length));
  rich.splice(at, 0, run);
  return { ...block, rich };
}

export function createDocumentCitationDestination(
  position: () => DocumentCitationPosition = () => ({}),
): CitationDestinationAdapter<DocumentContent> {
  const adapter: CitationDestinationAdapter<DocumentContent> = {
    list(content): readonly HeldCitation[] {
      return documentCitationEntries(content.blocks).map((e) => ({
        schemaVersion: 1 as const,
        citationId: e.citation.citationId,
        handle: e.citation.handle,
        place:
          e.inlineId === undefined
            ? documentFigurePlace(e.blockId)
            : documentValuePlace(e.blockId, e.inlineId),
      }));
    },
    withoutCitations(content) {
      // Cited figures and runs belong to their citations; the schema version follows them.
      const { schemaVersion: _version, ...rest } = content;
      return {
        ...rest,
        // A paragraph or heading without runs reads as one run of its text, so a citation
        // inserted into it (which materializes its runs) compares equal to the original.
        blocks: content.blocks
          .filter((b) => !b.citation)
          .map((b) =>
            textBlock(b) || b.rich
              ? {
                  ...b,
                  rich: joined(
                    (b.rich ?? (b.text ? [{ text: b.text }] : [])).filter((s) => !s.citedValue),
                  ),
                }
              : b,
          ),
      };
    },
    checkPlace(content, place) {
      const address = addressOf(place);
      if (!address) return ['place not accepted by this Editor'];
      if (address.kind === 'figure') {
        const own = content.blocks.find((b) => b.id === address.blockId);
        if (own?.citation) return [];
        return taken(content).has(address.blockId) ? ['the block ID is already used'] : [];
      }
      const block = content.blocks.find((b) => b.id === address.blockId);
      if (!textBlock(block)) return ['no such paragraph or heading'];
      const own = documentCitationEntries(content.blocks).find(
        (e) => e.inlineId === address.inlineId,
      );
      if (own) return [];
      return taken(content).has(address.inlineId) ? ['the inline ID is already used'] : [];
    },
    insert(_content, place, ref) {
      const address = addressOf(place)!;
      const where = position();
      return immutableCommand(
        'document.citation.insert',
        'Insert citation',
        (d: DocumentContent) => {
          if (address.kind === 'figure') {
            const blocks = [...d.blocks];
            const after = blocks.findIndex((b) => b.id === where.afterBlockId);
            blocks.splice(after < 0 ? blocks.length : after + 1, 0, figure(address.blockId, ref));
            return withSchema3(d, blocks);
          }
          return withSchema3(
            d,
            d.blocks.map((b) =>
              b.id === address.blockId
                ? insertRun(
                    b,
                    valueRun(address.inlineId, ref),
                    where.runIndex,
                    where.textOffset,
                    where.valuesBefore,
                  )
                : b,
            ),
          );
        },
      );
    },
    update(_content, citationId, handle) {
      return immutableCommand(
        'document.citation.update',
        'Update citation',
        (d: DocumentContent) => {
          located(d, citationId);
          const swap = <T extends { citationId: string; handle: string }>(c: T) =>
            c.citationId === citationId ? { ...c, handle } : c;
          return withSchema3(
            d,
            d.blocks.map((b) => ({
              ...b,
              ...(b.citation ? { citation: swap(b.citation) } : {}),
              ...(b.rich
                ? {
                    rich: b.rich.map((s) =>
                      s.citedValue
                        ? {
                            ...s,
                            citedValue: { ...s.citedValue, citation: swap(s.citedValue.citation) },
                          }
                        : s,
                    ),
                  }
                : {}),
            })),
          );
        },
      );
    },
    move(_content, citationId, place, handle) {
      const to = addressOf(place);
      if (!to) throw new Error('Invalid Document address');
      const where = position();
      return immutableCommand('document.citation.move', 'Move citation', (d: DocumentContent) => {
        const from = located(d, citationId);
        const fromKind = from.inlineId === undefined ? 'figure' : 'value';
        if (fromKind !== to.kind) throw new Error('A citation keeps its kind when it moves');
        const ref = { citationId, handle: handle ?? from.citation.handle };
        if (to.kind === 'figure') {
          const old = d.blocks.find((b) => b.id === from.blockId)!;
          const blocks = d.blocks.filter((b) => b !== old);
          const after = blocks.findIndex((b) => b.id === where.afterBlockId);
          blocks.splice(after < 0 ? blocks.length : after + 1, 0, {
            ...figure(to.blockId, ref, old),
          });
          return withSchema3(d, blocks);
        }
        const stripped = d.blocks.map((b) =>
          b.id === from.blockId && b.rich
            ? { ...b, rich: joined(b.rich.filter((s) => s.citedValue?.id !== from.inlineId)) }
            : b,
        );
        return withSchema3(
          d,
          stripped.map((b) =>
            b.id === to.blockId
              ? insertRun(
                  b,
                  valueRun(to.inlineId, ref),
                  where.runIndex,
                  where.textOffset,
                  where.valuesBefore,
                )
              : b,
          ),
        );
      });
    },
    remove(_content, citationId) {
      return immutableCommand(
        'document.citation.remove',
        'Remove citation',
        (d: DocumentContent) => {
          const from = located(d, citationId);
          return withSchema3(
            d,
            from.inlineId === undefined
              ? d.blocks.filter((b) => b.id !== from.blockId)
              : d.blocks.map((b) =>
                  b.id === from.blockId && b.rich
                    ? {
                        ...b,
                        rich: joined(b.rich.filter((s) => s.citedValue?.id !== from.inlineId)),
                      }
                    : b,
                ),
          );
        },
      );
    },
    duplicate(_content, citationId, place, ref) {
      const to = addressOf(place);
      if (!to) throw new Error('Invalid Document address');
      return immutableCommand(
        'document.citation.duplicate',
        'Duplicate citation',
        (d: DocumentContent) => {
          const from = located(d, citationId);
          if ((from.inlineId === undefined ? 'figure' : 'value') !== to.kind)
            throw new Error('A copy keeps the kind of its citation');
          if (to.kind === 'figure') {
            const old = d.blocks.find((b) => b.id === from.blockId)!;
            const blocks = [...d.blocks];
            blocks.splice(blocks.indexOf(old) + 1, 0, figure(to.blockId, ref, clone(old)));
            return withSchema3(d, blocks);
          }
          return withSchema3(
            d,
            d.blocks.map((b) => {
              if (b.id !== to.blockId) return b;
              const index = (b.rich ?? []).findIndex((s) => s.citedValue?.id === from.inlineId);
              return insertRun(b, valueRun(to.inlineId, ref), index < 0 ? undefined : index + 1);
            }),
          );
        },
      );
    },
  };
  return Object.freeze(adapter);
}

/** Fresh IDs for a new figure block or inline value. */
export const newDocumentCitationBlockId = () => newId('block');
export const newDocumentCitationInlineId = () => newId('inline');
