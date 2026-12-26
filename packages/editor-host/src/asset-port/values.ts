import type { AssetPortError, AssetRef, ByteRange, OriginalMetadata, PortRejection } from './index';

export const rejected = (code: AssetPortError): PortRejection => ({ status: 'rejected', code });
export const positiveInteger = (value: number) => Number.isSafeInteger(value) && value > 0;
export const sha256 = (value: string) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const identifier = (value: string) => typeof value === 'string' && value.trim().length > 0;

export function containsRange(outer: ByteRange, inner: ByteRange) {
  return (
    Number.isSafeInteger(inner?.start) &&
    Number.isSafeInteger(inner.endExclusive) &&
    outer.start <= inner.start &&
    inner.start < inner.endExclusive &&
    inner.endExclusive <= outer.endExclusive
  );
}

export function validMetadata(asset: OriginalMetadata) {
  // MIME type/subtype tokens, with optional token or quoted-string parameters.
  const mime =
    /^[\w!#$%&'*+.^`|~-]+\/[\w!#$%&'*+.^`|~-]+(?:[ \t]*;[ \t]*[\w!#$%&'*+.^`|~-]+=(?:[\w!#$%&'*+.^`|~-]+|"[^"\\\r\n]*"))*$/;
  return (
    sha256(asset.sha256) &&
    Number.isSafeInteger(asset.byteLength) &&
    asset.byteLength >= 0 &&
    typeof asset.mediaType === 'string' &&
    mime.test(asset.mediaType)
  );
}

export function validAsset(asset: AssetRef) {
  const source = asset?.source;
  return (
    !!source &&
    identifier(asset.projectId) &&
    identifier(asset.assetId) &&
    validMetadata(asset) &&
    identifier(source.artifact) &&
    identifier(source.version) &&
    sha256(source.hash) &&
    (source.element === undefined || identifier(source.element)) &&
    (source.field === undefined || identifier(source.field)) &&
    (source.range === undefined ||
      (!!source.range &&
        identifier(source.range.space) &&
        Number.isSafeInteger(source.range.start) &&
        Number.isSafeInteger(source.range.end) &&
        source.range.start < source.range.end))
  );
}

export function originalError(expected: OriginalMetadata, actual: OriginalMetadata) {
  if (expected.sha256 !== actual.sha256) return 'hash-mismatch';
  if (expected.byteLength !== actual.byteLength || expected.mediaType !== actual.mediaType)
    return 'metadata-mismatch';
}
