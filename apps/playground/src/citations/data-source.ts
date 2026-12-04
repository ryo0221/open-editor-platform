/**
 * The Playground's wiring of Data as a citation source and of the local citation store (stage
 * O2c). Data is a trusted, bundled Editor: its projector identity names the package version and a
 * digest of the bundled citation-source module, so a change to that code changes every new
 * envelope's identity.
 */
import { contentHash, IndexedDBStorage } from '@editor-platform/artifact-core';
import {
  checkedCitationSource,
  type ProvidedCitation,
  type RepresentationRegistry,
} from '@editor-platform/artifact-references/citations';
import {
  createDataCitationSource,
  dataCitationProvides,
  DATA_IMAGE_RECIPE,
  DATA_QUANTITY_RECIPE,
  type DataCitationRenderer,
} from '@editor-platform/structured-data/citation-source';
import dataCitationSourceText from '@editor-platform/structured-data/citation-source?raw';
import { isStructuredData, validateData } from '@editor-platform/structured-data';
import type { CitationSource } from '@editor-platform/artifact-references/citations';
import type { ReferenceSnapshot } from '@editor-platform/extension-contract';
import type { StoredArtifact } from '../model';
import type {
  LocalCitationSource,
  LocalCitationStores,
  StoredCitation,
  StoredCitationOperation,
} from './local-host';

export const DATA_CITATION_ADAPTER = Object.freeze({
  name: 'oep.data.citation-source',
  version: 1,
});
export const PLAYGROUND_RUNTIME = Object.freeze({ kind: 'oep.playground', version: '1' });

/** Data as a source: the package's adapter behind the common checked boundary. */
export async function dataCitationSource(
  renderer: DataCitationRenderer,
  registry: RepresentationRegistry,
): Promise<LocalCitationSource> {
  const provides = dataCitationProvides as readonly ProvidedCitation[];
  const adapter = checkedCitationSource(createDataCitationSource(renderer), {
    domain: 'data',
    provides: dataCitationProvides,
    validate: (content) => isStructuredData(content) && !validateData(content).length,
    registry,
  });
  return Object.freeze({
    domain: 'data',
    adapter,
    provides,
    projector: {
      package: {
        id: '@editor-platform/structured-data',
        // The bundled workspace package; the digest below is what pins its code.
        version: 'workspace',
        integrity: `sha256:${await contentHash(dataCitationSourceText)}`,
      },
      runtime: PLAYGROUND_RUNTIME,
      adapter: DATA_CITATION_ADAPTER,
    },
    recipe: (tuple: ProvidedCitation) =>
      tuple.usage === 'value' ? DATA_QUANTITY_RECIPE : DATA_IMAGE_RECIPE,
  });
}

/**
 * The saved source version a citation names, read from the Playground's saved artifacts. Only a
 * saved version counts; the draft is never cited.
 */
export function savedCitationSnapshot(
  artifact: Pick<StoredArtifact, 'id' | 'kind' | 'versions'> | undefined,
  source: CitationSource,
): ReferenceSnapshot | undefined {
  if (!artifact || artifact.id !== source.artifactId || artifact.kind !== source.domain)
    return undefined;
  const index = artifact.versions.findIndex((v) => v.versionId === source.versionId);
  const version = artifact.versions[index];
  if (!version || index + 1 !== source.revision || version.contentHash !== source.contentHash)
    return undefined;
  return {
    artifactId: artifact.id,
    domain: artifact.kind,
    versionId: version.versionId,
    revision: index + 1,
    contentHash: version.contentHash,
    content: version.content,
    dependencies: [],
  };
}

/** The citation store in IndexedDB: its own databases, apart from the artifacts. */
export function indexedDbCitationStores(name = 'editor-platform-citations'): LocalCitationStores {
  return {
    citations: new IndexedDBStorage<StoredCitation>(name),
    operations: new IndexedDBStorage<StoredCitationOperation>(`${name}-operations`),
  };
}
