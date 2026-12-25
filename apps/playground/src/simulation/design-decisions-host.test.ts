import { describe, expect, it, vi } from 'vitest';
import {
  adoptionBasis,
  designRecordFixtures,
  generationCad,
  recordAdoption,
} from '@editor-platform/simulation-core';
import { adoptionRecorded, savedAdoptions, writeAdoption } from './design-decisions-host';

const at = '2026-12-24T05:00:00.000Z';

describe('the adoptions a draft can be recognised by', () => {
  it('counts an adoption only while its CAD version is saved under that id and content', () => {
    const { record, resolved } = designRecordFixtures({ solved: true });
    const made = generationCad(record, resolved.base.cad, 'G2');
    if (!made.ok) throw Error(made.reason);
    const cadAfter = {
      artifactId: record.base.cad.artifactId,
      versionId: 'cad-v2',
      contentHash: made.contentHash,
    };
    const next = recordAdoption(record, {
      generationId: 'G2',
      evaluationId: 'E-G2-1',
      cadAfter,
      actor: null,
      at,
    });
    const version = (versionId: string, contentHash: string) => ({ versionId, contentHash });
    const cad = (versions: ReturnType<typeof version>[]) =>
      ({ id: record.base.cad.artifactId, versions }) as never;
    const saved = savedAdoptions(next, cad([version('cad-v2', made.contentHash)]));
    expect(saved).toEqual([{ generationId: 'G2', cadAfter, contentHash: made.contentHash }]);
    expect(adoptionBasis(next, { ...resolved, adopted: saved }, made.cad)).toEqual({
      kind: 'adopted',
      generationId: 'G2',
    });
    // The version is gone, has other content, or belongs to another Artifact: no basis.
    for (const stored of [
      cad([]),
      cad([version('cad-v2', 'other')]),
      { id: 'another-cad', versions: [version('cad-v2', made.contentHash)] } as never,
      undefined,
    ]) {
      const none = savedAdoptions(next, stored);
      expect(none).toEqual([]);
      expect(adoptionBasis(next, { ...resolved, adopted: none }, made.cad)).toBeUndefined();
    }
  });
});

describe('writing the adoption of a saved CAD version', () => {
  const { record, resolved } = designRecordFixtures({ solved: true });
  const made = generationCad(record, resolved.base.cad, 'G2');
  if (!made.ok) throw Error(made.reason);
  const cadAfter = {
    artifactId: record.base.cad.artifactId,
    versionId: 'cad-v2',
    contentHash: made.contentHash,
  };
  const pending = { generationId: 'G2', evaluationId: 'E-G2-1' };
  /** A page record and a storage that takes a write or refuses it, as the Host's do. */
  const host = (accept: () => boolean) => {
    const state = { page: record, stored: record };
    const save = vi.fn(async (next: typeof record, from: typeof record) => {
      // The adoption is written over the record it was added to.
      expect(from).toEqual(state.page);
      // The page holds the record at once; the storage only when the write went through.
      state.page = next;
      if (!accept()) return false;
      state.stored = next;
      return true;
    });
    return {
      state,
      save,
      ports: { confirmed: () => state.stored, read: () => state.page, save, at: () => at },
    };
  };

  it('adds one adoption, and nothing more once the storage holds it', async () => {
    const h = host(() => true);
    expect(await writeAdoption(pending, cadAfter, h.ports)).toBe(true);
    expect(h.state.stored.decisions).toEqual([
      { action: 'adopted', ...pending, cadAfter, actor: null, at },
    ]);
    expect(await writeAdoption(pending, cadAfter, h.ports)).toBe(true);
    expect(h.save).toHaveBeenCalledTimes(1);
    expect(adoptionRecorded(h.state.stored, { ...cadAfter, versionId: 'cad-v3' })).toBe(false);
  });

  it('is not done while the write fails, and writes the same record again when retried', async () => {
    let accept = false;
    const h = host(() => accept);
    expect(await writeAdoption(pending, cadAfter, h.ports)).toBe(false);
    // The page shows the adoption, the storage does not: not recorded.
    expect(adoptionRecorded(h.state.page, cadAfter)).toBe(true);
    expect(adoptionRecorded(h.state.stored, cadAfter)).toBe(false);
    expect(await writeAdoption(pending, cadAfter, h.ports)).toBe(false);
    accept = true;
    expect(await writeAdoption(pending, cadAfter, h.ports)).toBe(true);
    expect(h.save).toHaveBeenCalledTimes(3);
    // Written once more, not added twice.
    expect(h.state.stored.decisions).toHaveLength(1);
  });

  it('writes nothing once the record cannot be written', async () => {
    const h = host(() => true);
    expect(await writeAdoption(pending, cadAfter, { ...h.ports, read: () => undefined })).toBe(
      false,
    );
    expect(h.save).not.toHaveBeenCalled();
  });
});
