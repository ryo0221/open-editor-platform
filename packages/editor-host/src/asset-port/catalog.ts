import { canonicalJson, deepFreeze } from '@editor-platform/artifact-core';
import type { AssetRef, AssetPortError, ByteRange, OriginalMetadata } from './index';
import { identifier, originalError, validAsset, validMetadata } from './values';

export interface StoredOriginal extends OriginalMetadata {
  /** Host-private generation identity. Never serialized into an AssetPort response. */
  readonly key: string;
  readonly projectId: string;
}

export interface OriginalStore {
  find(projectId: string, hash: string): StoredOriginal | undefined;
  /** Honor cancellation and release any opened handles before settling. */
  verify(original: StoredOriginal, signal: AbortSignal): Promise<AssetPortError | undefined>;
  /** Verify the same immutable original before/after reading. Honor cancellation and release handles before settling. */
  read(
    original: StoredOriginal,
    range: ByteRange,
    signal: AbortSignal,
  ): Promise<Uint8Array | AssetPortError>;
}

type ManifestRecord = OriginalMetadata &
  Readonly<{ usage: string; element?: string; field?: string }>;

export interface AssetManifest {
  readonly projectId: string;
  readonly artifact: string;
  readonly version: string;
  readonly records: Readonly<Record<string, ManifestRecord>>;
}

const manifestKey = (projectId: string, artifact: string, version: string) =>
  canonicalJson([projectId, artifact, version]);

export class AssetCatalog {
  private readonly versions = new Map<
    string,
    { hash: string; manifest: AssetManifest; kind: 'manifest' | 'original' }
  >();

  constructor(readonly originals: OriginalStore) {}

  async retainManifest(input: AssetManifest) {
    const manifest = deepFreeze(structuredClone(input));
    const { projectId, artifact, version, records } = manifest;
    if (
      ![projectId, artifact, version].every(identifier) ||
      Object.values(records).some((record) => !validMetadata(record))
    )
      throw new TypeError('Invalid asset manifest');
    // The manifest format hashes UTF-8 JSON of records, including usage and locator fields.
    const digest = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(JSON.stringify(records)),
    );
    const hash = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join('');
    this.retainVersion(manifest, hash, 'manifest');
    return hash;
  }

  /** An explicit fixed reference to the original itself uses the original's byte hash. */
  retainOriginalReference(asset: AssetRef) {
    if (!validAsset(asset) || asset.source.hash !== asset.sha256)
      throw new TypeError('Invalid fixed original reference');
    const { artifact, version, element, field } = asset.source;
    this.retainVersion(
      {
        projectId: asset.projectId,
        artifact,
        version,
        records: {
          [asset.assetId]: {
            sha256: asset.sha256,
            byteLength: asset.byteLength,
            mediaType: asset.mediaType,
            element,
            field,
            usage: 'original',
          },
        },
      },
      asset.sha256,
      'original',
    );
  }

  private retainVersion(manifest: AssetManifest, hash: string, kind: 'manifest' | 'original') {
    const { projectId, artifact, version, records } = manifest;
    const key = manifestKey(projectId, artifact, version);
    const retained = this.versions.get(key);
    if (
      retained &&
      (retained.kind !== kind ||
        retained.hash !== hash ||
        canonicalJson(retained.manifest) !== canonicalJson(manifest))
    )
      throw new Error('Fixed version is immutable');
    // A manifest added after collection must resolve the original again.
    for (const record of Object.values(records)) {
      const original = this.originals.find(projectId, record.sha256);
      if (!original || originalError(record, original)) throw new Error('Original is unavailable');
    }
    this.versions.set(key, { manifest, hash, kind });
  }

  references(original: StoredOriginal) {
    for (const { manifest } of this.versions.values()) {
      if (
        manifest.projectId === original.projectId &&
        Object.values(manifest.records).some((record) => record.sha256 === original.sha256)
      )
        return true;
    }
    return false;
  }

  resolve(asset: AssetRef): StoredOriginal | AssetPortError {
    if (!validAsset(asset)) return 'invalid-reference';
    const { artifact, version, element, hash, field } = asset.source;
    const retained = this.versions.get(manifestKey(asset.projectId, artifact, version));
    if (!retained) return 'unverifiable';
    if (retained.hash !== hash) return 'hash-mismatch';
    const records = retained.manifest.records;
    const record = Object.hasOwn(records, asset.assetId) ? records[asset.assetId] : undefined;
    if (
      !record ||
      (element !== undefined && element !== (record.element ?? asset.assetId)) ||
      (field !== undefined && field !== record.field)
    )
      return 'invalid-reference';
    const mismatch = originalError(asset, record);
    if (mismatch) return mismatch;
    const original = this.originals.find(asset.projectId, asset.sha256);
    if (!original) return 'unverifiable';
    if (original.projectId !== asset.projectId) return 'original-mismatch';
    return originalError(asset, original) ?? original;
  }
}
