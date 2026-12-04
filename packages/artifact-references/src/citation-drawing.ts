/**
 * Turning a destination's citations into what is drawn, for any destination Editor (O2d/O2e):
 * all citations are resolved through the Host's resolver as one capture, each answer is checked
 * against what its place draws (an image place shows a display PNG, a value place a quantity),
 * and an image is decoded before it counts (16.2-3). Display resolves each one on its own and
 * shows a placeholder for one that is not resolved; export stops instead.
 */
import type { CitationPlace, CitationTargetRef } from '@editor-platform/extension-contract';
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
} from './citations';

/** What a Host gives a destination surface for its citations. */
export interface CitationConnection<Inserter = unknown> {
  /** The destination artifact. */
  destinationArtifactId: string;
  /** The version being shown: the editing generation, or a saved version. */
  version(): DestinationVersion;
  resolver: Pick<CitationResolver, 'resolve' | 'subscribe'>;
  registry: RepresentationRegistry;
  hostPurposes?: readonly CitationPurpose[];
  /** Decodes the image's pixels (in a browser, `createImageBitmap`); rejects when it cannot. */
  decodeImage(src: string, signal: AbortSignal): Promise<void>;
  /** Present when the person may insert new citations. */
  inserter?: Inserter;
}
/** A saved artifact the Host lets this destination cite. */
export interface CitationSourceChoice {
  artifactId: string;
  label: string;
}
/** One target of the source's latest saved version, as the source Editor lists it. */
export interface CitationChoice {
  label: string;
  usage: 'display' | 'value';
  target: CitationTargetRef;
}
export interface CitationIssue {
  sourceArtifactId: string;
  choice: CitationChoice;
  citationId: string;
  place: CitationPlace;
  /** The editing generation the destination was at when the person asked. */
  generation: number;
}
export type CitationIssued =
  | { ok: true; handle: string; operationId: string }
  | { ok: false; reason: string };
/** What the Host gives a destination surface to insert citations (O2d-3, O2e-2). */
export interface CitationInserter {
  sources(): readonly CitationSourceChoice[];
  targets(sourceArtifactId: string, signal: AbortSignal): Promise<readonly CitationChoice[]>;
  issue(request: CitationIssue, signal: AbortSignal): Promise<CitationIssued>;
  /** The insert did not land: the candidate handle is dropped. */
  discard(operationId: string): Promise<void>;
}
/** Why an issue was refused, in words a person can read. */
export const CITATION_ISSUE_REASONS: Record<string, string> = {
  conflict: '引用の発行中に内容が変わりました。もう一度挿入してください。',
  unavailable: '引用元を読めません。保存した版と権限を確認してください。',
  capability: 'この組み合わせはここに引用できません。',
  'too-large': '引用元の投影が大きすぎます。',
};

/** What one citation draws once resolved. */
export type CitationDrawing =
  | { status: 'ready'; src: string; width: number; height: number }
  | { status: 'ready'; text: string }
  | { status: 'unresolved' };
/** One held citation: its key in the surface, its place and what kind of thing it draws. */
export interface CitationDrawingItem {
  key: string;
  citationId: string;
  handle: string;
  place: CitationPlace;
  draws: 'image' | 'value';
}

export const UNRESOLVED_CITATION_TEXT = '〔引用を解決できません〕';

/** `12.5 kg`, `JPY 1200`, or the bare amount without a dimension. */
export function formatCitedQuantity(q: QuantityValue): string {
  const currency = /^currency:([A-Z]{3}):\d+$/.exec(q.unit);
  if (currency) return `${currency[1]} ${q.amount}`;
  return q.unit === 'dimensionless' ? q.amount : `${q.amount} ${q.unit}`;
}

const request = (
  connection: CitationConnection,
  item: CitationDrawingItem,
  purpose: CitationPurpose,
  version: DestinationVersion,
): ResolveRequest => ({
  handle: item.handle,
  destination: {
    artifactId: connection.destinationArtifactId,
    citationId: item.citationId,
    address: {
      kind: item.place.address.kind,
      version: item.place.address.version,
      value: item.place.address.value,
    },
    version,
  },
  purpose,
});

/**
 * Resolves and verifies every item as one capture. Throws (with a reason a person can read) when
 * any one is not usable for the purpose, when the context changed before the end, or when an
 * image cannot be decoded; nothing partial is returned.
 */
export async function captureCitationDrawings(
  items: readonly CitationDrawingItem[],
  connection: CitationConnection,
  accepts: readonly AcceptedCitation[],
  purpose: CitationPurpose,
  signal: AbortSignal,
  stillCurrent: () => boolean = () => true,
): Promise<Map<string, CitationDrawing>> {
  const drawings = new Map<string, CitationDrawing>();
  if (!items.length) return drawings;
  const version = connection.version();
  const captured = await captureCitations({
    requests: items.map((item) => request(connection, item, purpose, version)),
    resolver: connection.resolver,
    accepts,
    registry: connection.registry,
    hostPurposes: connection.hostPurposes,
    stillCurrent,
    signal,
  });
  if (!captured.ok) {
    const failed = items[captured.failed];
    throw new Error(
      `引用を解決できません（${captured.reason}${failed ? `、${failed.key}` : ''}）。`,
    );
  }
  for (const [i, answer] of captured.items.entries()) {
    const item = items[i];
    const image = item.draws === 'image';
    if (
      answer.envelope.usage !== (image ? 'display' : 'value') ||
      !sameRepresentation(
        answer.envelope.representation,
        image ? IMAGE_PNG_REPRESENTATION : QUANTITY_REPRESENTATION,
      )
    )
      throw new Error(`引用の形が置き場所と合いません（${item.key}）。`);
    if (image) {
      const value = answer.value as ImagePngValue;
      try {
        await connection.decodeImage(value.src, signal);
      } catch {
        signal.throwIfAborted();
        throw new Error(`引用の画像を復号できません（${item.key}）。`);
      }
      drawings.set(item.key, {
        status: 'ready',
        src: value.src,
        width: value.width,
        height: value.height,
      });
    } else
      drawings.set(item.key, {
        status: 'ready',
        text: formatCitedQuantity(answer.value as QuantityValue),
      });
  }
  if (!stillCurrent()) throw new Error('引用の解決中に内容が変わりました。再実行してください。');
  return drawings;
}

/** Display: each on its own, so one that cannot be resolved shows a placeholder. */
export async function displayCitationDrawings(
  items: readonly CitationDrawingItem[],
  connection: CitationConnection,
  accepts: readonly AcceptedCitation[],
  signal: AbortSignal,
): Promise<Map<string, CitationDrawing>> {
  const out = new Map<string, CitationDrawing>();
  for (const item of items) {
    signal.throwIfAborted();
    try {
      const drawn = await captureCitationDrawings([item], connection, accepts, 'display', signal);
      out.set(item.key, drawn.get(item.key)!);
    } catch {
      signal.throwIfAborted();
      out.set(item.key, { status: 'unresolved' });
    }
  }
  return out;
}
