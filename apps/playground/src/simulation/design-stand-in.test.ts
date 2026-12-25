import { describe, expect, it } from 'vitest';
import {
  designRecordFixtures,
  evaluationHistory,
  generationState,
  parseDesignRecord,
} from '@editor-platform/simulation-core';
import { standInEvaluation } from './design-stand-in';

const at = '2026-12-24T04:00:00.000Z';

describe('the stand-in for a re-evaluation', () => {
  it('appends a synthetic evaluation under a new id and keeps the earlier rows', () => {
    const { record, resolved } = designRecordFixtures();
    const next = standInEvaluation(record, resolved, 'G2', 'finished', at);
    const rows = next.generations.find((g) => g.id === 'G2')!.evaluations;
    expect(rows.map((e) => e.id)).toEqual(['E-G2-1', 'E-G2-2']);
    expect(rows[1]).toMatchObject({ provenance: 'synthetic', verdict: 'pass', at });
    expect(rows[1].measures).toEqual(rows[0].measures);
    expect(evaluationHistory(next, resolved, 'G2').current?.id).toBe('E-G2-2');
    expect(parseDesignRecord(next).issues).toEqual([]);
    expect(record.generations.find((g) => g.id === 'G2')!.evaluations).toHaveLength(1);
  });

  it('records a cancelled attempt that leaves the current evaluation as it was', () => {
    const { record, resolved } = designRecordFixtures();
    const next = standInEvaluation(record, resolved, 'G2', 'cancelled', at);
    expect(generationState(evaluationHistory(next, resolved, 'G2'))).toMatchObject({
      kind: 'evaluated',
      current: { id: 'E-G2-1' },
      attempt: 'cancelled',
    });
    expect(parseDesignRecord(next).issues).toEqual([]);
  });

  it('never marks a copied evaluation of solved values as solved', () => {
    const { record, resolved } = designRecordFixtures({ solved: true });
    const next = standInEvaluation(record, resolved, 'G2', 'finished', at);
    const row = next.generations.find((g) => g.id === 'G2')!.evaluations[1];
    expect(row.provenance).toBe('synthetic');
    expect(row.run).toBeUndefined();
  });
});
