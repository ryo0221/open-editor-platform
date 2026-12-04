/**
 * Turning a deck's citations into what is drawn (stage O2d-2): every citation object of the deck
 * is resolved through the Host's resolver as one capture (`captureCitations`), each answer is
 * verified against the envelope and the destination's `accepts`, and an image's pixels are
 * decoded before it counts (16.2-3). Display shows a placeholder for anything not resolved; export
 * stops instead of drawing an older or unverified value.
 */
import {
  captureCitations,
  IMAGE_PNG_REPRESENTATION,
  QUANTITY_REPRESENTATION,
  sameRepresentation,
  type AcceptedCitation,
  type CitationPurpose,
  type CitationResolver,
  type DestinationVersion,
  type ImagePngValue,
  type QuantityValue,
  type RepresentationRegistry,
  type ResolveRequest,
} from '@editor-platform/artifact-references/citations';
import { slideCitationAccepts, slideCitationPlace } from './citations';
import type { SlideCitationInserter } from './citation-insert';
import type { Slide, SlideContent, SlideObject } from './model';

/** What the Host gives the Slide surface for its citations. */
export interface SlideCitationConnection {
  /** The destination artifact (this deck). */
  destinationArtifactId: string;
  /** The version being shown: the editing generation, or a saved version. */
  version(): DestinationVersion;
  resolver: Pick<CitationResolver, 'resolve' | 'subscribe'>;
  registry: RepresentationRegistry;
  hostPurposes?: readonly CitationPurpose[];
  /** Decodes the image's pixels (in a browser, `createImageBitmap`); rejects when it cannot. */
  decodeImage(src: string, signal: AbortSignal): Promise<void>;
  /** Present when the person may insert new citations into this deck. */
  inserter?: SlideCitationInserter;
}
/** What a citation object draws once resolved. */
export type SlideCitationDrawing =
  | { status: 'ready'; src: string; width: number; height: number }
  | { status: 'ready'; text: string }
  | { status: 'unresolved' };

export const UNRESOLVED_CITATION_TEXT = '〔引用を解決できません〕';

/** `12.5 kg`, `JPY 1200`, or the bare amount without a dimension. */
export function formatCitedQuantity(q: QuantityValue): string {
  const currency = /^currency:([A-Z]{3}):\d+$/.exec(q.unit);
  if (currency) return `${currency[1]} ${q.amount}`;
  return q.unit === 'dimensionless' ? q.amount : `${q.amount} ${q.unit}`;
}

export function slideCitationObjects(content: SlideContent) {
  return content.slides.flatMap((slide) =>
    slide.objects.flatMap((object) => (object.citation ? [{ slideId: slide.id, object }] : [])),
  );
}

function requestFor(
  connection: SlideCitationConnection,
  slideId: string,
  object: SlideObject,
  purpose: CitationPurpose,
  version: DestinationVersion,
): ResolveRequest {
  const place = slideCitationPlace(
    slideId,
    object.id,
    object.type === 'image' ? 'object' : 'inline',
  );
  return {
    handle: object.citation!.handle,
    destination: {
      artifactId: connection.destinationArtifactId,
      citationId: object.citation!.citationId,
      address: {
        kind: place.address.kind,
        version: place.address.version,
        value: place.address.value,
      },
      version,
    },
    purpose,
  };
}

/**
 * Resolves and verifies every citation object of the deck as one capture. Throws (with a reason
 * a person can read) when any one is not usable for the purpose, when the context changed before
 * the end, or when an image cannot be decoded; nothing partial is returned.
 */
export async function captureSlideCitations(
  content: SlideContent,
  connection: SlideCitationConnection,
  purpose: CitationPurpose,
  signal: AbortSignal,
  stillCurrent: () => boolean = () => true,
): Promise<Map<SlideObject, SlideCitationDrawing>> {
  const entries = slideCitationObjects(content);
  const drawings = new Map<SlideObject, SlideCitationDrawing>();
  if (!entries.length) return drawings;
  const version = connection.version();
  const requests = entries.map(({ slideId, object }) =>
    requestFor(connection, slideId, object, purpose, version),
  );
  const captured = await captureCitations({
    requests,
    resolver: connection.resolver,
    accepts: slideCitationAccepts as readonly AcceptedCitation[],
    registry: connection.registry,
    hostPurposes: connection.hostPurposes,
    stillCurrent,
    signal,
  });
  if (!captured.ok) {
    const failed = entries[captured.failed]?.object;
    throw new Error(
      `引用を解決できません（${captured.reason}${failed ? `、${failed.id}` : ''}）。`,
    );
  }
  for (const [i, item] of captured.items.entries()) {
    const object = entries[i].object;
    // The answer must be what this object draws: an image object shows a display image, a text
    // object a value (a native edit could have changed the object's type under its handle).
    const image = object.type === 'image';
    if (
      item.envelope.usage !== (image ? 'display' : 'value') ||
      !sameRepresentation(
        item.envelope.representation,
        image ? IMAGE_PNG_REPRESENTATION : QUANTITY_REPRESENTATION,
      )
    )
      throw new Error(`引用の形がオブジェクトと合いません（${object.id}）。`);
    if (image) {
      const image = item.value as ImagePngValue;
      try {
        await connection.decodeImage(image.src, signal);
      } catch {
        signal.throwIfAborted();
        throw new Error(`引用の画像を復号できません（${object.id}）。`);
      }
      drawings.set(object, {
        status: 'ready',
        src: image.src,
        width: image.width,
        height: image.height,
      });
    } else
      drawings.set(object, {
        status: 'ready',
        text: formatCitedQuantity(item.value as QuantityValue),
      });
  }
  if (!stillCurrent()) throw new Error('引用の解決中に内容が変わりました。再実行してください。');
  return drawings;
}

/**
 * Display: each citation on its own, so one that cannot be resolved shows a placeholder and the
 * others still draw.
 */
export async function displaySlideCitations(
  content: SlideContent,
  connection: SlideCitationConnection,
  signal: AbortSignal,
): Promise<Map<string, SlideCitationDrawing>> {
  const out = new Map<string, SlideCitationDrawing>();
  for (const { slideId, object } of slideCitationObjects(content)) {
    signal.throwIfAborted();
    const single: SlideContent = {
      ...content,
      slides: [{ ...content.slides.find((s) => s.id === slideId)!, objects: [object] }],
    };
    try {
      const drawn = await captureSlideCitations(single, connection, 'display', signal);
      out.set(object.id, drawn.get(object)!);
    } catch {
      signal.throwIfAborted();
      out.set(object.id, { status: 'unresolved' });
    }
  }
  return out;
}

/** The object as drawn: the resolved image or value, or the unresolved placeholder. */
export function drawnCitationObject(
  object: SlideObject,
  drawing: SlideCitationDrawing | undefined,
): SlideObject {
  if (!object.citation) return object;
  // What is drawn is not native content: it never carries the citation itself.
  const { citation: _citation, ...rest } = object;
  if (drawing?.status === 'ready' && 'src' in drawing)
    return { ...rest, src: drawing.src, alt: object.alt ?? 'Cited image' };
  if (drawing?.status === 'ready' && 'text' in drawing) return { ...rest, text: drawing.text };
  // An image without a source draws nothing: an unresolved image is drawn as a framed box with
  // the placeholder text, so the person sees it is there.
  return object.type === 'image'
    ? {
        ...rest,
        type: 'shape',
        shape: 'rectangle',
        src: undefined,
        fill: '#f3f4f6',
        stroke: '#9ca3af',
        strokeWidth: 1,
        dash: '6 4',
        text: UNRESOLVED_CITATION_TEXT,
        alt: UNRESOLVED_CITATION_TEXT,
      }
    : { ...rest, text: UNRESOLVED_CITATION_TEXT };
}

/** Which pages an export emits: the chosen pages, and hidden pages only when included. */
export type SlideExportScope = Readonly<{
  pageIds: 'all' | readonly string[];
  includeHiddenSlides: boolean;
}>;
/** Each cited page resolved for export on its own: the drawn page, or why it cannot be drawn. */
export type SlideExportPages = ReadonlyMap<string, { slide: Slide } | { error: string }>;

/** True when the object or a group above it is hidden: an export never paints it. */
function hiddenOnPage(slide: Slide, object: SlideObject) {
  const byId = new Map(slide.objects.map((o) => [o.id, o]));
  const seen = new Set<string>();
  for (
    let o: SlideObject | undefined = object;
    o && !seen.has(o.id);
    o = o.groupId ? byId.get(o.groupId) : undefined
  ) {
    seen.add(o.id);
    if (o.hidden) return true;
  }
  return false;
}

/**
 * Resolves the citations of each page for export separately, so a citation the output will not
 * emit (on a page left out or hidden, or in a hidden object) cannot block the pages that are
 * emitted. Which pages are emitted is chosen later in the export dialog (`drawnExportDeck`).
 */
export async function captureSlideCitationsByPage(
  content: SlideContent,
  connection: SlideCitationConnection | undefined,
  signal: AbortSignal,
  stillCurrent: () => boolean = () => true,
): Promise<SlideExportPages> {
  const pages = new Map<string, { slide: Slide } | { error: string }>();
  await Promise.all(
    content.slides.map(async (slide) => {
      if (!slide.objects.some((o) => o.citation)) return;
      if (!connection) {
        pages.set(slide.id, { error: '引用を含む出力には引用の接続が必要です。' });
        return;
      }
      const shown = slide.objects.filter((o) => !(o.citation && hiddenOnPage(slide, o)));
      try {
        const drawings = await captureSlideCitations(
          { ...content, slides: [{ ...slide, objects: shown }] },
          connection,
          'export',
          signal,
          stillCurrent,
        );
        pages.set(slide.id, {
          slide: {
            ...slide,
            objects: slide.objects.map((o) => drawnCitationObject(o, drawings.get(o))),
          },
        });
      } catch (error) {
        pages.set(slide.id, { error: error instanceof Error ? error.message : String(error) });
      }
    }),
  );
  signal.throwIfAborted();
  return pages;
}

/**
 * The deck an export draws for this scope. A page the scope emits must have been resolved;
 * a page it leaves out is drawn with placeholders, never with its ref.
 */
export function drawnExportDeck(
  native: SlideContent,
  pages: SlideExportPages,
  scope: SlideExportScope,
): SlideContent {
  const emitted = (slide: Slide) =>
    (scope.pageIds === 'all' || scope.pageIds.includes(slide.id)) &&
    (!slide.hidden || scope.includeHiddenSlides);
  return {
    ...native,
    slides: native.slides.map((slide) => {
      const page = pages.get(slide.id);
      if (!page) return slide;
      if ('slide' in page) return page.slide;
      if (emitted(slide)) throw new Error(page.error);
      return { ...slide, objects: slide.objects.map((o) => drawnCitationObject(o, undefined)) };
    }),
  };
}
