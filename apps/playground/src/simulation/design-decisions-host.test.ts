import { describe, expect, it } from 'vitest';
import {
  adoptionBasis,
  designRecordFixtures,
  generationCad,
  recordAdoption,
} from '@editor-platform/simulation-core';
import { savedAdoptions } from './design-decisions-host';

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
