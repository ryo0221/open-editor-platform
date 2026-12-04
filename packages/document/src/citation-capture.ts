/**
 * What a document's cross-artifact citations draw (stage O2e-2): the Host's resolver answers each
 * figure and value; display shows a placeholder for one that is not resolved; export resolves all
 * of them for `export` as one capture and draws them into a plain (schema 2) document.
 */
import {
  captureCitationDrawings,
  displayCitationDrawings,
  UNRESOLVED_CITATION_TEXT,
  type CitationConnection,
  type CitationDrawing,
  type CitationDrawingItem,
  type CitationInserter,
} from '@editor-platform/artifact-references/citation-drawing';
import type { AcceptedCitation } from '@editor-platform/artifact-references/citations';
import { documentCitationAccepts, documentFigurePlace, documentValuePlace } from './citations';
import {
  documentCitationEntries,
  type DocumentBlock,
  type DocumentContent,
  type InlineSpan,
} from './model';

export type DocumentCitationConnection = CitationConnection<CitationInserter>;
export { UNRESOLVED_CITATION_TEXT, type CitationDrawing };
const accepts = documentCitationAccepts as readonly AcceptedCitation[];

/** Every held citation as a drawing item, keyed by its block ID (figure) or inline ID (value). */
export function documentCitationItems(content: DocumentContent): CitationDrawingItem[] {
  return documentCitationEntries(content.blocks).map((e) => ({
    key: e.inlineId ?? e.blockId,
    citationId: e.citation.citationId,
    handle: e.citation.handle,
    place:
      e.inlineId === undefined
        ? documentFigurePlace(e.blockId)
        : documentValuePlace(e.blockId, e.inlineId),
    draws: e.inlineId === undefined ? 'image' : 'value',
  }));
}

export const displayDocumentCitations = (
  content: DocumentContent,
  connection: DocumentCitationConnection,
  signal: AbortSignal,
) => displayCitationDrawings(documentCitationItems(content), connection, accepts, signal);

/** The figure block as drawn: the resolved image, or a figure holding only the placeholder. */
export function drawnFigure(block: DocumentBlock, drawing?: CitationDrawing): DocumentBlock {
  const { citation: _citation, ...rest } = block;
  if (drawing?.status === 'ready' && 'src' in drawing)
    return { ...rest, src: drawing.src, alt: block.alt ?? 'Cited image' };
  return {
    ...rest,
    type: 'paragraph',
    text: UNRESOLVED_CITATION_TEXT,
    rich: [{ text: UNRESOLVED_CITATION_TEXT }],
  };
}
/** The cited run as drawn: its value as plain text, or the placeholder. */
export const drawnValueText = (drawing?: CitationDrawing) =>
  drawing?.status === 'ready' && 'text' in drawing ? drawing.text : UNRESOLVED_CITATION_TEXT;

/** The document with every citation drawn in (no citation left; schema 2 when it was 3). */
export function drawnDocument(
  content: DocumentContent,
  drawings: ReadonlyMap<string, CitationDrawing>,
): DocumentContent {
  if (!documentCitationEntries(content.blocks).length) return content;
  const run = (span: InlineSpan): InlineSpan =>
    span.citedValue ? { text: drawnValueText(drawings.get(span.citedValue.id)) } : span;
  return {
    ...content,
    schemaVersion: 2,
    blocks: content.blocks.map((block) =>
      block.citation
        ? drawnFigure(block, drawings.get(block.id))
        : block.rich?.some((s) => s.citedValue)
          ? {
              ...block,
              rich: block.rich.map(run),
              text: block.rich.map((s) => run(s).text).join(''),
            }
          : block,
    ),
  };
}

/**
 * Export: resolves every citation for `export` as one capture and returns the drawn document.
 * Throws when any one is not usable, so nothing older or unverified is published.
 */
export async function captureDocumentCitations(
  content: DocumentContent,
  connection: DocumentCitationConnection | undefined,
  signal: AbortSignal,
  stillCurrent: () => boolean = () => true,
  includeHidden = false,
): Promise<DocumentContent> {
  // Only what the chosen format emits is resolved; a hidden block is not published.
  const items = documentCitationItems({
    ...content,
    blocks: content.blocks.filter((block) => includeHidden || !block.hidden),
  });
  if (!items.length) return content;
  if (!connection) throw new Error('引用を含む出力には引用の接続が必要です。');
  const drawings = await captureCitationDrawings(
    items,
    connection,
    accepts,
    'export',
    signal,
    stillCurrent,
  );
  return drawnDocument(content, drawings);
}
