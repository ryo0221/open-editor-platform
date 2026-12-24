/**
 * A design record as a file of its own (#310): the record written out as JSON, and read back
 * through the same checks every stored record goes through (`parseDesignRecord`). The file is
 * data: nothing in it is run, and what it says was solved is only what the record says. Whether
 * the record belongs to the analysis it is read into is `designRecordFileFits`' to say.
 */
import { canonicalJson } from '@editor-platform/artifact-core';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { parseDesignRecord, type DesignRecord, type DesignRecordIssue } from './design-record';

export const designRecordFileFormat = 'cad-design-record-file';
/**
 * The largest file written or read, in UTF-8 bytes: the writer refuses what the reader would
 * not take back. A record of 64 generations is far below it.
 */
export const designRecordFileLimit = 8 * 1024 * 1024;

export interface DesignRecordFile {
  format: typeof designRecordFileFormat;
  schemaVersion: 1;
  /** SHA-256 of the record's canonical JSON: the file is the record, or it is refused. */
  recordHash: string;
  /** The stored version the record was written from, for tracing only; never trusted. */
  source: { artifactId: string; versionId: string } | null;
  record: DesignRecord;
}

export const designRecordHash = (record: DesignRecord) =>
  bytesToHex(sha256(new TextEncoder().encode(canonicalJson(record))));

/** The record as the text of a file. The same record always gives the same text. */
export function writeDesignRecordFile(
  record: DesignRecord,
  source: DesignRecordFile['source'] = null,
): string {
  if (parseDesignRecord(structuredClone(record)).issues.length) throw Error('design-record');
  const file: DesignRecordFile = {
    format: designRecordFileFormat,
    schemaVersion: 1,
    recordHash: designRecordHash(record),
    source: source ? { artifactId: source.artifactId, versionId: source.versionId } : null,
    record,
  };
  const text = `${JSON.stringify(file, null, 2)}\n`;
  if (designRecordFileBytes(text) > designRecordFileLimit)
    throw Error('design-record-file-too-large');
  return text;
}
/** The size a text has as a file. Text of several bytes a character counts as its bytes. */
export const designRecordFileBytes = (text: string) => new TextEncoder().encode(text).length;

export type DesignRecordFileRefusal =
  /** Longer than `designRecordFileLimit`. */
  | 'too-large'
  /** Not JSON. */
  | 'json'
  /** Not a design record file, or one of a version this build does not read. */
  | 'format'
  /** The record inside does not pass the record's own checks (`issues`). */
  | 'record'
  /** The record is not the one the file was written with. */
  | 'hash';
export type DesignRecordFileRead =
  | { ok: true; record: DesignRecord; source: DesignRecordFile['source'] }
  | { ok: false; reason: DesignRecordFileRefusal; issues?: DesignRecordIssue[] };

const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200;

/** Reads the text of a design record file. With any doubt nothing is returned. */
export function readDesignRecordFile(source: string): DesignRecordFileRead {
  // Cheap first: a text longer than the limit in characters is longer in bytes too.
  if (
    source.length > designRecordFileLimit ||
    designRecordFileBytes(source) > designRecordFileLimit
  )
    return { ok: false, reason: 'too-large' };
  let json: unknown;
  try {
    json = JSON.parse(source);
  } catch {
    return { ok: false, reason: 'json' };
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json))
    return { ok: false, reason: 'format' };
  const file = json as Record<string, unknown>;
  const keys = ['format', 'schemaVersion', 'recordHash', 'source', 'record'];
  if (
    file.format !== designRecordFileFormat ||
    file.schemaVersion !== 1 ||
    Object.keys(file).some((k) => !keys.includes(k)) ||
    typeof file.recordHash !== 'string'
  )
    return { ok: false, reason: 'format' };
  const from = file.source as Record<string, unknown> | null | undefined;
  if (
    from !== null &&
    (typeof from !== 'object' ||
      Array.isArray(from) ||
      Object.keys(from).some((k) => k !== 'artifactId' && k !== 'versionId') ||
      !text(from.artifactId) ||
      !text(from.versionId))
  )
    return { ok: false, reason: 'format' };
  const parsed = parseDesignRecord(file.record);
  if (!parsed.record) return { ok: false, reason: 'record', issues: parsed.issues };
  if (designRecordHash(parsed.record) !== file.recordHash) return { ok: false, reason: 'hash' };
  return {
    ok: true,
    record: parsed.record,
    source: from
      ? { artifactId: from.artifactId as string, versionId: from.versionId as string }
      : null,
  };
}

export type DesignRecordFileMisfit =
  /** Made for another analysis or another study of it. */
  | 'other-analysis'
  /** Made on another CAD Artifact than the one this analysis reads. */
  | 'other-cad'
  /** The CAD version the record is based on is not among the saved versions here. */
  | 'base-version'
  /** Exactly the record already stored: nothing to write. */
  | 'same';
/**
 * Whether a read record may become the next version of the record an analysis keeps. A record
 * is tied to its base by ids and hashes; one made elsewhere is refused rather than re-based.
 */
export function designRecordFileFits(
  record: DesignRecord,
  here: {
    analysisId: string;
    studyId: string;
    cadId: string;
    /** The saved versions of the base CAD here. */
    cadVersions: readonly { versionId: string; contentHash: string }[];
    /** The record the storage holds for certain: a write still on its way is not it. */
    stored: DesignRecord | undefined;
  },
): DesignRecordFileMisfit | undefined {
  const { base } = record;
  if (base.analysis.artifactId !== here.analysisId || base.studyId !== here.studyId)
    return 'other-analysis';
  if (base.cad.artifactId !== here.cadId) return 'other-cad';
  if (
    !here.cadVersions.some(
      (v) => v.versionId === base.cad.versionId && v.contentHash === base.cad.contentHash,
    )
  )
    return 'base-version';
  if (here.stored && designRecordHash(here.stored) === designRecordHash(record)) return 'same';
  return undefined;
}
