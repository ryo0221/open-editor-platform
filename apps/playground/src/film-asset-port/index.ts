import type { AssetRef, OriginalMetadata } from '@editor-platform/editor-host/asset-port';
import {
  containsSourceMediaRange,
  type SourceMediaRange,
} from '@editor-platform/editor-host/asset-port/film';
import {
  AssetCatalog,
  ReferenceRuns,
  admissionRejected,
  createLeaseHost,
  type RunAuthority,
  type RunReservation,
  type StoredOriginal,
} from '@editor-platform/editor-host/asset-port/reference';
import { PlaygroundOriginals } from './originals';
export { measureBlob } from './originals';

interface PlaygroundAssetOptions {
  physicalBytes: number;
  projectQuotas: ReadonlyMap<string, { physicalBytes: number; logicalBytes: number }>;
  now?: () => number;
  leaseMs: number;
  maxReadBytes: number;
  maxBufferedBytes: number;
  authority: RunAuthority;
  mayIngest(actorId: string, projectId: string): boolean;
  sourceMediaBounds?(run: RunReservation, asset: AssetRef): SourceMediaRange | undefined;
  originals?: PlaygroundOriginals;
}

/** Reference Host for local use. Wire with authenticated actors and trusted Project policy. */
export function createPlaygroundAssetHost(options: PlaygroundAssetOptions) {
  const originals =
    options.originals ?? new PlaygroundOriginals(options.physicalBytes, options.projectQuotas);
  const now = options.now ?? Date.now;
  const catalog = new AssetCatalog(originals);
  const runs = new ReferenceRuns(
    catalog,
    {
      isCurrent: (run) => options.authority.isCurrent(run),
      disclosure: (actorId, run) => options.authority.disclosure(actorId, run),
      authorize(run, operation, asset, range) {
        const access = options.authority.authorize(run, operation, asset, range);
        if (typeof access === 'string') return access;
        if (asset?.source.range?.space === 'source-media') {
          const bounds = options.sourceMediaBounds?.(run, asset);
          if (!bounds || !containsSourceMediaRange(bounds, asset.source.range as SourceMediaRange))
            return 'access-denied';
        }
        return access;
      },
    },
    now,
  );
  const loans = createLeaseHost(runs, { ...options, now });
  return {
    catalog,
    runs,
    loans,
    ingest(
      actorId: string,
      projectId: string,
      metadata: OriginalMetadata,
      source: Blob | AsyncIterable<Blob>,
      signal: AbortSignal,
    ) {
      if (!options.mayIngest(actorId, projectId))
        return Promise.resolve(admissionRejected('access-denied'));
      return originals.ingest(projectId, metadata, source, signal);
    },
    usage(actorId: string, projectId: string) {
      return options.mayIngest(actorId, projectId) ? originals.usageFor(projectId) : undefined;
    },
    collect(original: StoredOriginal, referencesKnown: () => boolean) {
      return originals.collect(
        original,
        () => referencesKnown() && !runs.holds(original) && !catalog.references(original),
      );
    },
  };
}
