import { describe, expect, it } from 'vitest';
import {
  designRecordFileBytes,
  designRecordFileFits,
  designRecordFileLimit,
  designRecordFixtures,
  designRecordHash,
  parseDesignRecord,
  readDesignRecordFile,
  writeDesignRecordFile,
  type DesignRecord,
} from './index';

const here = (record: DesignRecord, stored?: DesignRecord) => ({
  analysisId: record.base.analysis.artifactId,
  studyId: record.base.studyId,
  cadId: record.base.cad.artifactId,
  cadVersions: [{ versionId: record.base.cad.versionId, contentHash: record.base.cad.contentHash }],
  stored,
});

describe('a design record as a file', () => {
  it('reads back exactly the record that was written, solved runs included', () => {
    const { record } = designRecordFixtures({ solved: true });
    const text = writeDesignRecordFile(record, { artifactId: 'a1', versionId: 'v3' });
    expect(writeDesignRecordFile(record, { artifactId: 'a1', versionId: 'v3' })).toBe(text);
    const read = readDesignRecordFile(text);
    expect(read).toMatchObject({ ok: true, source: { artifactId: 'a1', versionId: 'v3' } });
    if (!read.ok) throw Error('unread');
    expect(read.record).toEqual(record);
    expect(designRecordHash(read.record)).toBe(designRecordHash(record));
    // Synthetic and solved evaluations stay what they were: the file does not relabel them.
    const synthetic = designRecordFixtures().record;
    const again = readDesignRecordFile(writeDesignRecordFile(synthetic));
    if (!again.ok) throw Error('unread');
    expect(again.source).toBeNull();
    expect(again.record.generations.flatMap((g) => g.evaluations.map((e) => e.provenance))).toEqual(
      synthetic.generations.flatMap((g) => g.evaluations.map((e) => e.provenance)),
    );
  });

  it('refuses what is not a whole, unchanged design record file', () => {
    const { record } = designRecordFixtures();
    const file = JSON.parse(writeDesignRecordFile(record));
    const read = (change: (f: Record<string, unknown>) => void) => {
      const next = structuredClone(file);
      change(next);
      return readDesignRecordFile(JSON.stringify(next));
    };
    expect(readDesignRecordFile('{')).toEqual({ ok: false, reason: 'json' });
    expect(readDesignRecordFile('[]')).toEqual({ ok: false, reason: 'format' });
    expect(readDesignRecordFile(JSON.stringify(record))).toEqual({ ok: false, reason: 'format' });
    expect(read((f) => (f.schemaVersion = 2))).toEqual({ ok: false, reason: 'format' });
    expect(read((f) => (f.run = 'x'))).toEqual({ ok: false, reason: 'format' });
    expect(read((f) => (f.source = { artifactId: 'a', versionId: 'v', run: 1 }))).toEqual({
      ok: false,
      reason: 'format',
    });
    // A value changed by hand: the record still parses, but it is not the one written.
    expect(read((f) => ((f.record as DesignRecord).generations[1].values[0] += 1))).toMatchObject({
      ok: false,
    });
    // Text changed by hand in a place the record itself does not seal: only the file's hash tells.
    expect(
      read((f) => ((f.record as DesignRecord).generations[1].changes[0].reason += '。')),
    ).toEqual({ ok: false, reason: 'hash' });
    const broken = read((f) => delete (f.record as Partial<DesignRecord>).variables);
    expect(broken).toMatchObject({ ok: false, reason: 'record' });
    expect(!broken.ok && broken.issues?.length).toBeTruthy();
    expect(readDesignRecordFile(' '.repeat(designRecordFileLimit + 1))).toEqual({
      ok: false,
      reason: 'too-large',
    });
    // The limit is in bytes, the same for the writer and the reader: Japanese text of fewer
    // characters than the limit is still too large, and is never written out as a file.
    const wide = 'あ'.repeat(Math.ceil(designRecordFileLimit / 3) + 1);
    expect(wide.length).toBeLessThan(designRecordFileLimit);
    expect(designRecordFileBytes(wide)).toBeGreaterThan(designRecordFileLimit);
    expect(readDesignRecordFile(wide)).toEqual({ ok: false, reason: 'too-large' });
    const large = structuredClone(record);
    large.generations[1].changes[0].reason = wide;
    expect(parseDesignRecord(structuredClone(large)).issues).toEqual([]);
    expect(() => writeDesignRecordFile(large)).toThrow('design-record-file-too-large');
    const invalid = structuredClone(record);
    delete (invalid as Partial<DesignRecord>).variables;
    expect(() => writeDesignRecordFile(invalid)).toThrow('design-record');
  });

  it('fits only the analysis, study and CAD it was made on', () => {
    const { record } = designRecordFixtures();
    expect(designRecordFileFits(record, here(record))).toBeUndefined();
    expect(designRecordFileFits(record, { ...here(record), analysisId: 'other' })).toBe(
      'other-analysis',
    );
    expect(designRecordFileFits(record, { ...here(record), studyId: 'other' })).toBe(
      'other-analysis',
    );
    expect(designRecordFileFits(record, { ...here(record), cadId: 'other' })).toBe('other-cad');
    expect(designRecordFileFits(record, { ...here(record), cadVersions: [] })).toBe('base-version');
    expect(
      designRecordFileFits(record, {
        ...here(record),
        cadVersions: [{ versionId: record.base.cad.versionId, contentHash: 'changed' }],
      }),
    ).toBe('base-version');
    expect(designRecordFileFits(record, here(record, structuredClone(record)))).toBe('same');
    const older = structuredClone(record);
    older.generations.pop();
    expect(designRecordFileFits(record, here(record, older))).toBeUndefined();
  });
});
