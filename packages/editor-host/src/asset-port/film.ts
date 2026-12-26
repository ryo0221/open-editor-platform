import type { AssetRef, AssetSourceRef, LeaseRequest } from './index';
import { positiveInteger } from './values';

type Timebase = Readonly<{ numerator: number; denominator: number }>;

export type SourceMediaRange = Readonly<
  | { space: 'source-media'; unit: 'pts'; start: number; end: number; timebase: Timebase }
  | { space: 'source-media'; unit: 'sample'; start: number; end: number; sampleRate: number }
>;
export type FilmAssetSourceRef = AssetSourceRef & Readonly<{ range?: SourceMediaRange }>;
export type FilmLeaseRequest = LeaseRequest &
  Readonly<{ asset: AssetRef & Readonly<{ source: FilmAssetSourceRef }> }>;

/** Bounds use the original's time basis. This check grants no byte access. */
export function containsSourceMediaRange(allowed: SourceMediaRange, requested: SourceMediaRange) {
  if (
    requested?.space !== 'source-media' ||
    allowed.space !== requested.space ||
    !Number.isSafeInteger(allowed.start) ||
    !Number.isSafeInteger(allowed.end) ||
    !Number.isSafeInteger(requested.start) ||
    !Number.isSafeInteger(requested.end) ||
    allowed.start > requested.start ||
    requested.start >= requested.end ||
    requested.end > allowed.end
  )
    return false;
  if (requested.unit === 'sample' && allowed.unit === 'sample')
    return (
      allowed.start >= 0 &&
      positiveInteger(requested.sampleRate) &&
      requested.sampleRate === allowed.sampleRate
    );
  return (
    requested.unit === 'pts' &&
    allowed.unit === 'pts' &&
    !!requested.timebase &&
    positiveInteger(requested.timebase.numerator) &&
    positiveInteger(requested.timebase.denominator) &&
    requested.timebase.numerator === allowed.timebase.numerator &&
    requested.timebase.denominator === allowed.timebase.denominator
  );
}
