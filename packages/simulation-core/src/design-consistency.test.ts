import { describe, expect, it } from 'vitest';
import { applyCadOperation, cadContentHash } from '@editor-platform/cad-core';
import {
  designRecordConsistency,
  designRecordFixtures,
  evaluationHistory,
  type ConsistencyCheckId,
  type DesignConsistencyInputs,
  type DesignRecord,
  type ResolvedDesignInputs,
} from './index';

const at = '2026-12-25T03:00:00.000Z';
function here(
  record: DesignRecord,
  resolved: ResolvedDesignInputs,
  more: Partial<DesignConsistencyInputs> = {},
): DesignConsistencyInputs {
  return {
    analysisId: record.base.analysis.artifactId,
    studyId: record.base.studyId,
    cadId: record.base.cad.artifactId,
    cadVersions: [
      { versionId: record.base.cad.versionId, contentHash: record.base.cad.contentHash },
    ],
    resolved,
    draft: resolved.base.cad,
    ...more,
  };
}
const failing = (checks: ReturnType<typeof designRecordConsistency>) =>
  Object.fromEntries(checks.filter((c) => !c.ok).map((c) => [c.id, c.issues]));
const order: ConsistencyCheckId[] = [
  'base',
  'conditions',
  'shapes',
  'evaluations',
  'adoptions',
  'draft',
];

describe('the consistency of a restored design record (#377)', () => {
  it('holds for the record beside the analysis and CAD it was made on', () => {
    const { record, resolved } = designRecordFixtures({ solved: true });
    const checks = designRecordConsistency(record, here(record, resolved));
    expect(checks.map((c) => c.id)).toEqual(order);
    expect(failing(checks)).toEqual({});
    const by = (id: ConsistencyCheckId) => checks.find((c) => c.id === id)!;
    // Only the generations a shape was made for are made again; all of them fit.
    expect(by('shapes').count).toBe(record.generations.filter((g) => g.cadContentHash).length);
    expect(by('evaluations').count).toBeGreaterThan(0);
    // The draft is the base: the generation made of the base is the one it holds.
    expect(by('draft').applied).toBe(
      record.generations.find((g) => g.cadContentHash === record.base.cad.contentHash)?.id,
    );
  });

  it('names a record of another analysis or CAD, and a base version that is not saved here', () => {
    const { record, resolved } = designRecordFixtures();
    const of = (more: Partial<DesignConsistencyInputs>) =>
      failing(designRecordConsistency(record, here(record, resolved, more))).base;
    expect(of({ analysisId: 'elsewhere' })).toEqual([
      { code: 'other-analysis', subject: record.base.cad.versionId },
    ]);
    expect(of({ studyId: 'another' })?.[0].code).toBe('other-analysis');
    expect(of({ cadId: 'another' })?.[0].code).toBe('other-cad');
    expect(of({ cadVersions: [] })?.[0].code).toBe('base-version');
    expect(
      of({ cadVersions: [{ versionId: record.base.cad.versionId, contentHash: 'changed' }] })?.[0]
        .code,
    ).toBe('base-version');
  });

  it('says when the analysis reads another CAD than the base, and no shape is made again', () => {
    const { record, resolved } = designRecordFixtures({ solved: true });
    const variable = record.variables[0];
    const moved = applyCadOperation(resolved.base.cad, {
      type: 'setDimensions',
      dimensions: [{ parameterId: variable.parameterId, value: variable.max }],
    });
    expect(cadContentHash(moved)).not.toBe(record.base.cad.contentHash);
    const now: ResolvedDesignInputs = { ...resolved, base: { ...resolved.base, cad: moved } };
    const failed = failing(designRecordConsistency(record, here(record, now, { draft: moved })));
    expect(failed.conditions).toContainEqual({
      code: 'base-changed',
      subject: record.base.cad.versionId,
    });
    const made = record.generations.filter((g) => g.cadContentHash);
    expect(failed.shapes).toEqual(made.map((g) => ({ code: 'base', subject: g.id })));
    // Whether the draft fits is its own question: here it is neither the base nor an adoption.
    expect(failed.draft).toEqual([{ code: 'unrelated-edit' }]);
  });

  it('names the generation whose shape is not made again to the recorded hash', () => {
    const { record, resolved } = designRecordFixtures();
    const changed = structuredClone(record);
    const g = changed.generations.find(
      (x) => x.cadContentHash && x.cadContentHash !== record.base.cad.contentHash,
    )!;
    g.cadContentHash = 'f'.repeat(64);
    const failed = failing(designRecordConsistency(changed, here(changed, resolved)));
    expect(failed.shapes).toEqual([{ code: 'not-reproduced', subject: g.id }]);
  });

  it('counts only the evaluations that stand now, and tells superseded ones apart', () => {
    const { record, resolved } = designRecordFixtures({ solved: true });
    const g = record.generations.find((x) => evaluationHistory(record, resolved, x.id).current)!;
    const current = evaluationHistory(record, resolved, g.id).current!;
    const before = designRecordConsistency(record, here(record, resolved)).find(
      (c) => c.id === 'evaluations',
    )!;
    expect(before.superseded).toBe(0);
    // The same generation was evaluated earlier under other inputs: finished, and stale now.
    const earlier: DesignRecord = {
      ...record,
      generations: record.generations.map((x) =>
        x.id === g.id
          ? {
              ...x,
              evaluations: [
                { ...current, id: `${current.id}-earlier`, inputHash: 'other-inputs' },
                ...x.evaluations,
              ],
            }
          : x,
      ),
    };
    expect(evaluationHistory(earlier, resolved, g.id).completed).toHaveLength(1);
    const after = designRecordConsistency(earlier, here(earlier, resolved)).find(
      (c) => c.id === 'evaluations',
    )!;
    expect(after.ok).toBe(true);
    expect(after.count).toBe(before.count);
    expect(after.superseded).toBe(1);
    // With no evaluation that stands, the stale one is an issue and nothing is counted for it.
    const only: DesignRecord = {
      ...earlier,
      generations: earlier.generations.map((x) =>
        x.id === g.id ? { ...x, evaluations: x.evaluations.slice(0, 1) } : x,
      ),
    };
    const stale = designRecordConsistency(only, here(only, resolved)).find(
      (c) => c.id === 'evaluations',
    )!;
    expect(stale.issues).toEqual([{ code: 'stale', subject: g.id }]);
    expect(stale.count).toBe(before.count! - 1);
  });

  it('names an adoption whose CAD version is not saved here', () => {
    const { record, resolved } = designRecordFixtures({ solved: true });
    const g = record.generations.find(
      (x) => evaluationHistory(record, resolved, x.id).current?.verdict === 'pass',
    )!;
    const cadAfter = {
      artifactId: record.base.cad.artifactId,
      versionId: 'v-adopted',
      contentHash: g.cadContentHash,
    };
    const adopted: DesignRecord = {
      ...record,
      decisions: [
        {
          generationId: g.id,
          actor: null,
          at,
          evaluationId: evaluationHistory(record, resolved, g.id).current!.id,
          action: 'adopted',
          cadAfter,
        },
      ],
    };
    const missing = failing(designRecordConsistency(adopted, here(adopted, resolved)));
    expect(missing.adoptions).toEqual([{ code: 'version-missing', subject: `${g.id} v-adopted` }]);
    const saved = here(adopted, resolved);
    const kept = designRecordConsistency(adopted, {
      ...saved,
      cadVersions: [...saved.cadVersions, cadAfter],
    });
    expect(failing(kept)).toEqual({});
    expect(kept.find((c) => c.id === 'adoptions')!.count).toBe(1);
  });

  it('says so when the draft was edited by hand, or cannot be read', () => {
    const { record, resolved } = designRecordFixtures();
    const variable = record.variables[0];
    const edited = applyCadOperation(resolved.base.cad, {
      type: 'setDimensions',
      dimensions: [
        { parameterId: variable.parameterId, value: (variable.min + variable.max) / 2 + 0.123 },
      ],
    });
    expect(
      failing(designRecordConsistency(record, here(record, resolved, { draft: edited }))).draft,
    ).toEqual([{ code: 'unrelated-edit' }]);
    expect(
      failing(designRecordConsistency(record, here(record, resolved, { draft: undefined }))).draft,
    ).toEqual([{ code: 'no-draft' }]);
  });
});
