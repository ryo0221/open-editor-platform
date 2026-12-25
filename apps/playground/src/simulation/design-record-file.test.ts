import { describe, expect, it } from 'vitest';
import {
  designRecordFixtures,
  writeDesignRecordFile,
  type DesignRecord,
} from '@editor-platform/simulation-core';
import { importDesignRecordFile, recordFileResultText } from './design-record-file';

function host(record: DesignRecord, stored?: DesignRecord) {
  const state = {
    stored,
    /** What the storage holds; a failed write leaves it behind `stored`. */
    confirmed: stored,
    saved: [] as DesignRecord[],
    busy: false,
    pending: false,
    write: true,
  };
  const here = {
    analysisId: record.base.analysis.artifactId,
    studyId: record.base.studyId,
    cadId: record.base.cad.artifactId,
    cadVersions: [
      { versionId: record.base.cad.versionId, contentHash: record.base.cad.contentHash },
    ],
    load: () => (state.write ? { record: state.stored } : undefined),
    confirmed: () => state.confirmed,
    save: async (next: DesignRecord, from?: DesignRecord) => {
      // The import names the record it looked at, so one that moved meanwhile is not replaced.
      expect(from).toEqual(state.stored);
      state.saved.push(next);
      state.stored = next;
      state.confirmed = next;
      return true;
    },
    busy: () => state.busy,
    pending: () => state.pending,
  };
  return { state, here };
}

describe('reading a design record file into an analysis', () => {
  it('saves the read record as the next version, through the one save entry', async () => {
    const { record } = designRecordFixtures({ solved: true });
    const older = structuredClone(record);
    older.generations.pop();
    const { state, here } = host(record, older);
    const result = await importDesignRecordFile(writeDesignRecordFile(record), here);
    expect(result).toEqual({ ok: true, generations: record.generations.length });
    expect(state.saved).toEqual([record]);
    expect(recordFileResultText(result)).toContain('この環境では解き直していません');
    // The same file again changes nothing.
    const again = await importDesignRecordFile(writeDesignRecordFile(record), here);
    expect(again).toEqual({ ok: false, reason: 'same' });
    expect(state.saved).toHaveLength(1);
  });

  it('writes the same file again after a write that the storage did not confirm', async () => {
    const { record } = designRecordFixtures();
    const older = structuredClone(record);
    older.generations.pop();
    const { state, here } = host(record, older);
    // The page already shows the record it tried to write; the storage still has the older one.
    here.save = async (next) => {
      state.stored = next;
      return false;
    };
    const text = writeDesignRecordFile(record);
    expect(await importDesignRecordFile(text, here)).toEqual({ ok: false, reason: 'not-saved' });
    expect(state.stored).toEqual(record);
    let writes = 0;
    here.save = async (next) => {
      writes++;
      state.stored = state.confirmed = next;
      return true;
    };
    expect(await importDesignRecordFile(text, here)).toMatchObject({ ok: true });
    expect(writes).toBe(1);
    expect(await importDesignRecordFile(text, here)).toEqual({ ok: false, reason: 'same' });
  });

  it('starts the record of an analysis that has none', async () => {
    const { record } = designRecordFixtures();
    const { state, here } = host(record);
    expect(await importDesignRecordFile(writeDesignRecordFile(record), here)).toMatchObject({
      ok: true,
    });
    expect(state.saved).toHaveLength(1);
  });

  it('writes nothing when the file, the analysis or the moment is wrong', async () => {
    const { record } = designRecordFixtures();
    const text = writeDesignRecordFile(record);
    const refused = async (change: (h: ReturnType<typeof host>) => void, source = text) => {
      const h = host(record);
      change(h);
      const result = await importDesignRecordFile(source, h.here);
      expect(h.state.saved).toEqual([]);
      return result;
    };
    expect(await refused((h) => (h.state.write = false))).toEqual({
      ok: false,
      reason: 'read-only',
    });
    expect(await refused((h) => (h.state.busy = true))).toEqual({ ok: false, reason: 'busy' });
    expect(await refused((h) => (h.state.pending = true))).toEqual({
      ok: false,
      reason: 'pending',
    });
    expect(await refused((h) => (h.here.analysisId = 'other'))).toEqual({
      ok: false,
      reason: 'other-analysis',
    });
    expect(await refused((h) => (h.here.cadVersions = []))).toEqual({
      ok: false,
      reason: 'base-version',
    });
    expect(await refused(() => {}, '<script>alert(1)</script>')).toEqual({
      ok: false,
      reason: 'json',
    });
    const tampered = text.replace(record.generations[1].changes[0].reason, 'x');
    expect(await refused(() => {}, tampered)).toEqual({ ok: false, reason: 'hash' });
    const failed = await refused((h) => (h.here.save = async () => false));
    expect(failed).toEqual({ ok: false, reason: 'not-saved' });
    expect(recordFileResultText(failed)).toContain('保存できなかった');
    expect(recordFileResultText({ ok: false, reason: 'hash' })).toContain('内容が変わっています');
    expect(
      recordFileResultText({
        ok: false,
        reason: 'record',
        issues: [{ path: 'record.variables', code: 'missing' }],
      }),
    ).toContain('record.variables: missing');
  });
});
