export type Sha256 = string;
export type ByteRange = Readonly<{ start: number; endExclusive: number }>;
export type SourceRange = Readonly<{ space: string; start: number; end: number }>;
export type FixedRef = Readonly<{
  artifact: string;
  version: string;
  hash: string;
  element?: string;
}>;
export type AssetSourceRef = FixedRef &
  Readonly<{ hash: Sha256; field?: string; range?: SourceRange }>;

export type OriginalMetadata = Readonly<{ sha256: Sha256; byteLength: number; mediaType: string }>;
export type AssetRef = OriginalMetadata &
  Readonly<{ projectId: string; assetId: string; source: AssetSourceRef }>;

export type LeaseRequest = Readonly<{ runId: string; asset: AssetRef; range: ByteRange }>;
export type AssetLease = LeaseRequest &
  Readonly<{ leaseId: string; originalId: string; expiresAt: number; maxReadBytes: number }>;
export type RangeReadRequest = Readonly<{
  runId: string;
  leaseId: string;
  originalId: string;
  range: ByteRange;
}>;

export type AssetPortError =
  | 'access-denied'
  | 'lease-expired'
  | 'authorization-revoked'
  | 'cancelled'
  | 'range-out-of-bounds'
  | 'invalid-reference'
  | 'hash-mismatch'
  | 'metadata-mismatch'
  | 'original-mismatch'
  | 'unverifiable';

export type PortRejection = Readonly<{ status: 'rejected'; code: AssetPortError }>;
export type LeaseResult = Readonly<{ status: 'granted'; lease: AssetLease }> | PortRejection;
export type RangeReadResult =
  | Readonly<{ status: 'read'; range: ByteRange; bytes: Uint8Array }>
  | PortRejection;

/** A Host binds the authenticated caller outside this interface. Ranges are in original bytes. */
export interface AssetPort {
  openLease(request: LeaseRequest, signal: AbortSignal): Promise<LeaseResult>;
  readRange(request: RangeReadRequest, signal: AbortSignal): Promise<RangeReadResult>;
}

export { createAssetRangeReader } from './reader';
