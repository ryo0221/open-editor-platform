/**
 * The Playground's citation wiring (stage O2d-3): one LocalCitationHost over the Library's saved
 * artifacts, a connection per destination (resolve, decode, insert), the save-time preflight and
 * retention. Data is the only source in O2; Slide (O2d) and Document (O2e) are the destinations.
 */
import {
  defaultRepresentationRegistry,
  IMAGE_PNG_REPRESENTATION,
  QUANTITY_REPRESENTATION,
  type DestinationVersion,
} from '@editor-platform/artifact-references/citations';
import { canonicalJson } from '@editor-platform/artifact-core';
import type { HeldCitation } from '@editor-platform/extension-contract';
import {
  createSlideCitationDestination,
  slideCitationAccepts,
} from '@editor-platform/slide/citations';
import { isDeck, type SlideCitationConnection } from '@editor-platform/slide';
import {
  createDocumentCitationDestination,
  documentCitationAccepts,
} from '@editor-platform/document/cross-citations';
import { isDocument } from '@editor-platform/document/model';
import type { DocumentCitationConnection } from '@editor-platform/document';
import type {
  CitationChoice,
  CitationInserter,
} from '@editor-platform/artifact-references/citation-drawing';
import type { DataCitationRenderer } from '@editor-platform/structured-data/citation-source';
import type { Content, StoredArtifact } from '../model';
import { dataCitationSource, savedCitationSnapshot } from './data-source';
import {
  LocalCitationHost,
  type LocalCitationDestination,
  type LocalCitationSource,
  type LocalCitationStores,
  type LocalCitationWorld,
} from './local-host';

export interface PlaygroundCitationDeps {
  /** The Library's records as they are now (open drafts included). */
  records(): readonly StoredArtifact[];
  /**
   * The records as last written to storage. Sources and saved versions are read only from these,
   * so a version whose write failed is never cited or counted as saved.
   */
  saved(): readonly StoredArtifact[];
  /**
   * The open editing state of an artifact (its session), if any: its content and a token that
   * changes whenever the content does (the session's revision).
   */
  editing(artifactId: string): { content(): Content; revision: string } | undefined;
  /** The pinned resvg renderer and fonts (loaded when first needed). */
  renderer(): Promise<DataCitationRenderer>;
  stores(): LocalCitationStores;
  /** Decodes an image's pixels; rejects when it cannot. */
  decodeImage(src: string, signal: AbortSignal): Promise<void>;
  newHandle?: () => string;
  exclusive?: <R>(f: () => Promise<R>) => Promise<R>;
}

type Change = { handles: readonly string[] | 'all' };
const slideList = createSlideCitationDestination().list;
const documentList = createDocumentCitationDestination().list;
/** The citations a destination's content holds, by its kind (undefined: not a destination). */
export function heldCitationsIn(
  kind: string,
  content: unknown,
): readonly HeldCitation[] | undefined {
  if (kind === 'slide') return isDeck(content) ? slideList(content) : undefined;
  if (kind === 'document') return isDocument(content) ? documentList(content) : undefined;
  return undefined;
}
const acceptsOf = (kind: string) =>
  kind === 'slide'
    ? slideCitationAccepts
    : kind === 'document'
      ? documentCitationAccepts
      : undefined;

/** Labels for the Data targets, in the order the picker shows them. */
const DATA_KINDS = [
  { kind: 'artifact', usage: 'display', label: '表全体（画像）' },
  { kind: 'view', usage: 'display', label: '表示（画像）' },
  { kind: 'row', usage: 'display', label: '行（画像）' },
  { kind: 'column', usage: 'display', label: '列（画像）' },
  { kind: 'cell', usage: 'value', label: 'セルの値' },
] as const;

export function playgroundCitations(deps: PlaygroundCitationDeps) {
  const registry = defaultRepresentationRegistry();
  const record = (id: string) => deps.records().find((r) => r.id === id);
  const persisted = (id: string) => deps.saved().find((r) => r.id === id);
  // The editing generation of a deck: it moves on whenever its editing content changes.
  const generations = new Map<string, { token: unknown; n: number }>();
  function generation(id: string): number | undefined {
    const r = record(id);
    if (!r) return undefined;
    const token = deps.editing(id)?.revision ?? r.draft;
    const seen = generations.get(id);
    if (seen?.token === token) return seen.n;
    const n = (seen?.n ?? 0) + 1;
    generations.set(id, { token, n });
    return n;
  }
  function held(id: string, version: DestinationVersion): readonly HeldCitation[] | undefined {
    const r = record(id);
    if (!r) return undefined;
    let content: unknown;
    if (version.kind === 'editing') {
      if (generation(id) !== version.generation) return undefined;
      content = deps.editing(id)?.content() ?? r.draft.content;
    } else
      content = persisted(id)?.versions.find((v) => v.versionId === version.versionId)?.content;
    return heldCitationsIn(r.kind, content);
  }
  const destination = (id: string): LocalCitationDestination | undefined => {
    const r = record(id);
    const accepts = r && acceptsOf(r.kind);
    if (!accepts) return undefined;
    return {
      accepts,
      generation: () => generation(id),
      held: (version) => held(id, version),
      savedVersions: () => persisted(id)?.versions.map((v) => v.versionId) ?? [],
    };
  };

  const listeners = new Set<(change: Change) => void>();
  // The store and resolver need no projector: retained citations resolve even when the renderer
  // or fonts cannot be loaded. The Data projector loads when a citation is listed or issued.
  let data: LocalCitationSource | undefined;
  let loading: Promise<LocalCitationSource> | undefined;
  function projector() {
    loading ??= (async () => (data = await dataCitationSource(await deps.renderer(), registry)))();
    loading.catch(() => (loading = undefined));
    return loading;
  }
  let ready: Promise<{ host: LocalCitationHost }> | undefined;
  function start() {
    ready ??= (async () => {
      const world: LocalCitationWorld = {
        snapshot: async (source) => savedCitationSnapshot(persisted(source.artifactId), source),
        source: (domain) => (domain === 'data' ? data : undefined),
        destination,
        registry,
      };
      const host = new LocalCitationHost(world, deps.stores(), deps.newHandle, deps.exclusive);
      host.subscribe((change) => listeners.forEach((notify) => notify(change)));
      // Candidates left by a closed tab or a failed save (C12).
      await host.recover().catch(() => 0);
      return { host };
    })().catch((e: unknown) => {
      ready = undefined;
      throw e;
    });
    return ready;
  }

  const resolver: SlideCitationConnection['resolver'] = {
    async resolve(request, signal) {
      try {
        return await (await start()).host.resolve(request, signal);
      } catch {
        return { ok: false, reason: 'unavailable' };
      }
    },
    subscribe(notify) {
      listeners.add(notify);
      return () => void listeners.delete(notify);
    },
  };

  function inserter(destinationId: string): CitationInserter {
    return {
      sources: () =>
        deps
          .saved()
          .filter((r) => r.kind === 'data' && r.versions.length)
          .map((r) => ({ artifactId: r.id, label: r.name })),
      async targets(sourceArtifactId, signal) {
        const r = persisted(sourceArtifactId);
        const latest = r?.versions.at(-1);
        if (!r || !latest) return [];
        const source = await projector();
        const snapshot = savedCitationSnapshot(r, {
          domain: 'data',
          artifactId: r.id,
          versionId: latest.versionId,
          revision: r.versions.length,
          contentHash: latest.contentHash,
        });
        if (!snapshot) return [];
        const out: CitationChoice[] = [];
        for (const k of DATA_KINDS) {
          signal.throwIfAborted();
          // The first page of each kind; a long table lists its first rows only.
          const { items } = source.adapter.listTargets(snapshot, { kind: k.kind, version: 1 });
          for (const item of items)
            out.push({ label: `${k.label}: ${item.label}`, usage: k.usage, target: item.target });
        }
        return out;
      },
      async issue(request, signal) {
        const r = persisted(request.sourceArtifactId);
        const latest = r?.versions.at(-1);
        if (!r || !latest) return { ok: false, reason: 'unavailable' };
        const operationId = `op_${crypto.randomUUID()}`;
        await projector();
        const { host } = await start();
        const result = await host.issue(
          {
            operationId,
            destination: {
              artifactId: destinationId,
              citationId: request.citationId,
              address: request.place.address,
              base: { generation: request.generation },
            },
            source: {
              domain: 'data',
              artifactId: r.id,
              versionId: latest.versionId,
              revision: r.versions.length,
              contentHash: latest.contentHash,
            },
            target: request.choice.target,
            usage: request.choice.usage,
            representation:
              request.choice.usage === 'display'
                ? IMAGE_PNG_REPRESENTATION
                : QUANTITY_REPRESENTATION,
          },
          signal,
        );
        return result.ok
          ? { ok: true, handle: result.handle, operationId }
          : { ok: false, reason: result.reason };
      },
      async discard(operationId) {
        await (await start()).host.discard(operationId);
      },
    };
  }

  const connections = new Map<string, SlideCitationConnection | DocumentCitationConnection>();
  function connect(id: string, insert: boolean) {
    const key = `${id}:${insert}`;
    let c = connections.get(key);
    if (!c) {
      c = Object.freeze({
        destinationArtifactId: id,
        version: () => ({ kind: 'editing', generation: generation(id) ?? 0 }) as const,
        resolver,
        registry,
        decodeImage: deps.decodeImage,
        ...(insert ? { inserter: inserter(id) } : {}),
      });
      connections.set(key, c);
    }
    return c;
  }
  return {
    /** The deck's connection (stable per deck, so the surface keeps its drawings). */
    connection(deckId: string, options: { insert: boolean }): SlideCitationConnection {
      return connect(deckId, options.insert);
    },
    /** The document's connection (stable per document). */
    document(documentId: string, options: { insert: boolean }): DocumentCitationConnection {
      return connect(documentId, options.insert);
    },
    /**
     * Before a deck or document is saved (6.6 preflight): every citation's ID and handle must be
     * the pair the store issued for this artifact at that place. A handle the store does not know (a
     * native copy without its store) is let through and resolves as unavailable.
     */
    async preflight(deckId: string, content: unknown): Promise<string[]> {
      const kind = record(deckId)?.kind ?? (isDeck(content) ? 'slide' : 'document');
      const list = heldCitationsIn(kind, content) ?? [];
      if (!list.length) return [];
      const { host } = await start();
      const problems: string[] = [];
      for (const h of list) {
        const envelope = await host.envelope(h.handle);
        if (!envelope) continue;
        if (
          envelope.citationId !== h.citationId ||
          envelope.destination.artifactId !== deckId ||
          canonicalJson(envelope.destination.address) !== canonicalJson(h.place.address)
        )
          problems.push(`引用 ${h.citationId} の handle が別の引用のものです。`);
      }
      return problems;
    },
    /** A saved version of the deck or document keeps the handles it holds (call after the write lands). */
    async retain(deckId: string, versionId: string) {
      const r = persisted(deckId);
      const content = r?.versions.find((v) => v.versionId === versionId)?.content;
      if (!r || !heldCitationsIn(r.kind, content)?.length) return;
      await (await start()).host.retain(deckId, versionId);
    },
    /** Tells drawings to resolve again (access or the Library changed). */
    changed() {
      void ready?.then(({ host }) => host.changed('all'));
    },
  };
}
export type PlaygroundCitations = ReturnType<typeof playgroundCitations>;
