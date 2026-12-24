import { clone } from '@editor-platform/artifact-core';
import { describe, expect, it } from 'vitest';
import {
  aggregate,
  aggregateCsv,
  aggregateReason,
  applyResearchEdits,
  certifiedId,
  classifyAnswer,
  missingCount,
  observation,
  prioritizedActions,
  population,
  requiredMissing,
  researchMatrix,
  resolveEvidence,
  statistics,
} from './index';
import type { Aggregate, AggregateConditions, AggregateResult, Answer, Response } from './index';
import { sampleResearch } from './sample';

const base = sampleResearch();
const setId = base.questionSets[0]!.id;
const conditions = (value: Partial<AggregateConditions> = {}): AggregateConditions => ({
  lineageId: 'Q01-line',
  questionSetIds: [setId],
  filters: [],
  base: 'valid',
  ...value,
});
const ok = (result: Aggregate): AggregateResult => {
  if (result.status !== 'ok') throw new Error(result.status);
  return result;
};
const run = (value: Partial<AggregateConditions> = {}, content = base) =>
  ok(aggregate(content, conditions(value)));

describe('aggregation of the fixture (§6)', () => {
  it('matches the hand calculation of Q01', () => {
    const r = run();
    expect(r.counts).toEqual({
      target: 12,
      valid: 10,
      missing: { skipped: 1, 'not-applicable': 0, unknown: 0 },
      noRecord: 1,
      excluded: 0,
      noResponse: 0,
    });
    expect(r.rows.map((row) => row.count)).toEqual([1, 3, 2, 3, 1]);
    expect(r.rows.map((row) => row.percent)).toEqual([10, 30, 20, 30, 10]);
    expect(r.statistics).toEqual({ n: 10, mean: expect.closeTo(3, 10), median: 3, min: 1, max: 5 });
    expect(run({ base: 'target' }).rows[1]!.percent).toBe(25);
  });
  it('lets choices of a multi question add up to more than 100%', () => {
    const total = run({ lineageId: 'Q02-line' }).rows.reduce((sum, r) => sum + r.percent!, 0);
    expect(total).toBeGreaterThan(100);
  });
  it('counts an exclusion apart from missing answers', () => {
    const { after } = applyResearchEdits(base, [
      {
        type: 'put',
        collection: 'exclusions',
        item: { id: 'X9', responseId: base.responses[9]!.id, questionId: 'Q01', reason: '誤記' },
      },
    ]);
    const { counts } = run({}, after);
    expect([counts.valid, counts.excluded, missingCount(counts)]).toEqual([9, 1, 2]);
    expect(classifyAnswer(after, after.responses[9]!, 'Q01').state).toBe('excluded');
  });
  it('crosses by an attribute, with unset last and rows that add up to the target', () => {
    const r = run({ crossBy: { attribute: 'department' }, base: 'target' });
    expect(r.cross!.rows.map((row) => [row.kind, row.label])).toEqual(
      [
        ['value', '営業'],
        ['value', '開発'],
        ['value', '管理'],
        ['none', '（属性なし）'],
      ].sort((a, b) =>
        a[0] === b[0] ? a[1]!.localeCompare(b[1]!, 'ja') : a[0] === 'none' ? 1 : -1,
      ),
    );
    for (const row of r.cross!.rows)
      expect(row.cells.reduce((n, cell) => n + cell.count, row.excluded + row.missing)).toBe(
        row.target,
      );
    // P12 has no department and no Q01 answer: a row with no valid answer has no percentage.
    const none = run({ crossBy: { attribute: 'department' } }).cross!.rows.at(-1)!;
    expect([none.target, none.denominator, none.cells[0]!.percent]).toEqual([1, 0, null]);
  });
  it('crosses by another question of the same response', () => {
    const r = run({ lineageId: 'Q02-line', crossBy: { lineageId: 'Q01-line' } });
    expect(r.cross!.rows.map((row) => row.key)).toEqual(['1', '2', '3', '4', '5', '']);
    expect(r.cross!.rows.at(-1)).toMatchObject({ kind: 'none', label: '（欠損）', target: 2 });
  });
  it('refuses unsupported crossings and versions without the question', () => {
    expect(
      aggregate(base, conditions({ lineageId: 'Q06-line', crossBy: { attribute: 'role' } })).status,
    ).toBe('cross-unsupported');
    expect(aggregate(base, conditions({ crossBy: { lineageId: 'Q03-line' } })).status).toBe(
      'cross-unsupported',
    );
    expect(aggregate(base, conditions({ lineageId: 'none' }))).toEqual({
      status: 'missing-question',
      questionSetIds: [setId],
    });
  });
});

describe('empty and extreme values', () => {
  const nobody = [{ attribute: 'role', values: ['いない'] }];
  it('returns counts of 0 and null, never NaN, for an empty population', () => {
    for (const lineageId of ['Q01-line', 'Q02-line', 'Q03-line', 'Q05-line', 'Q06-line'])
      for (const share of ['valid', 'target'] as const) {
        const r = run({ lineageId, filters: nobody, base: share });
        expect(r.counts.target).toBe(0);
        expect(r.rows.every((row) => row.count === 0 && row.percent === null)).toBe(true);
        if (r.statistics)
          expect(r.statistics).toEqual({ n: 0, mean: null, median: null, min: null, max: null });
      }
    expect(run({ filters: nobody, crossBy: { attribute: 'role' } }).cross!.rows).toEqual([]);
    const csv = aggregateCsv(base, conditions({ filters: nobody }));
    expect(csv).toContain('1 非常に不満,0,\r\n');
    expect(csv).toContain('平均,中央値,最小,最大\r\n,,,\r\n');
    expect(csv).not.toMatch(/NaN|Infinity|null/);
  });
  it('separates 0.0% from no percentage', () => {
    const only = { filters: [{ attribute: 'department', values: ['営業'] }] };
    const zero = run(only).rows.find((row) => row.count === 0)!;
    expect(zero.percent).toBe(0);
    expect(aggregateCsv(base, conditions(only))).toContain(`${zero.label},0,0.0\r\n`);
  });
  it('stays finite and does not depend on order', () => {
    const extreme = [1e12, -1e12, 1e12];
    const s = statistics(extreme);
    expect([s.median, s.min, s.max]).toEqual([1e12, -1e12, 1e12]);
    expect(Number.isFinite(s.mean)).toBe(true);
    const values = [0.1, 0.2, 0.3, 7.7, 1e12, -3.3];
    expect(statistics([...values].reverse())).toEqual(statistics(values));
    expect(statistics([1e12, 1e12]).median).toBe(1e12);
  });
});

/** The sample with a second published version, answered by the given participants. */
function twoVersions(answeredBy: string[]) {
  const { after, moves } = applyResearchEdits(base, [
    {
      type: 'put',
      collection: 'questionSets',
      item: { ...clone(base.questionSets[0]!), id: 'd2', state: 'draft', supersedesId: setId },
    },
    { type: 'publish', questionSetId: 'd2' },
  ]);
  const second = moves[0]!.to.elementId;
  const content = applyResearchEdits(
    after,
    answeredBy.map((participantId) => ({
      type: 'put' as const,
      collection: 'responses' as const,
      item: {
        key: `second-${participantId}`,
        participantId,
        questionSetId: second,
        answers: [{ questionId: 'Q01', value: 5 }],
      },
    })),
  ).after;
  return { content, both: [setId, second] };
}
describe('versions and overlap', () => {
  it('refuses participants who answered two chosen versions, only inside the filter', () => {
    const { content, both } = twoVersions(['P05', 'P02']);
    const result = aggregate(content, conditions({ questionSetIds: both }));
    expect(result).toEqual({ status: 'overlap', participantIds: ['P02', 'P05'] });
    expect(aggregateReason(result as never)).toContain('P02、P05');
    // P04, P08 and P12 are approvers and answered once.
    const filters = [{ attribute: 'role', values: ['承認者'] }];
    expect(run({ questionSetIds: both, filters }, content).counts.target).toBe(3);
  });
  it('counts matching participants without a response apart', () => {
    const { content, both } = twoVersions(['P05']);
    expect(run({ questionSetIds: [both[1]!] }, content).counts).toMatchObject({
      target: 1,
      noResponse: 11,
    });
  });
});

describe('observations (decision table of §6)', () => {
  /** One participant per row, asked about one theme in different ways. */
  function table() {
    const content = clone(base);
    content.participants.push(
      ...['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'].map((id) => ({
        id: `X-${id}`,
        pseudonym: id,
        attributes: {},
      })),
    );
    const add = (id: string, answers: Answer[]) => {
      const response: Omit<Response, 'id'> = {
        key: id,
        participantId: `X-${id}`,
        questionSetId: setId,
        answers,
      };
      content.responses.push({ ...response, id: certifiedId.response(response) });
    };
    const interview = (id: string) => {
      const value = { key: `iv-${id}`, participantId: `X-${id}`, questionSetId: setId };
      const item = { ...value, id: certifiedId.interview(value), title: '' };
      content.interviews.push(item);
      return item.id;
    };
    add('a', [{ questionId: 'Q03', value: '特にない' }]);
    add('b', [{ questionId: 'Q03', missing: 'skipped' }]);
    add('c', [{ questionId: 'Q03', missing: 'unknown' }]);
    add('d', [{ questionId: 'Q03', missing: 'not-applicable' }]);
    add('e', []);
    add('f', [{ questionId: 'Q03', value: '除外する回答' }]);
    content.exclusions.push({
      id: 'X-ex',
      responseId: content.responses.at(-1)!.id,
      questionId: 'Q03',
      reason: '誤記',
    });
    interview('g');
    const transcript = {
      interviewId: interview('h'),
      segments: [{ id: 's1', speaker: 'participant' as const, label: '', text: 'はい' }],
    };
    content.transcripts.push({ ...transcript, id: certifiedId.transcript(transcript) });
    return content;
  }
  it('has every state', () => {
    const content = table();
    const theme = content.themes[0]!;
    const state = (id: string, t = theme) => observation(content, id, t).state;
    expect(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'].map((id) => state(`X-${id}`))).toEqual([
      'not-mentioned', // a valid text answer
      'not-observed', // skipped
      'not-observed', // unknown
      'not-asked', // not applicable
      'not-observed', // no record
      'not-observed', // excluded
      'not-observed', // an interview without a transcript
      'not-mentioned', // a transcript
      'not-asked', // nothing at all
    ]);
    expect(state('P01')).toBe('supports');
    expect(state('P04', content.themes[1])).toBe('counters');
    expect(state('X-a', { ...theme, questionLineageIds: [] })).toBe('undetermined-no-question');
    // A choice was answered, but it cannot show whether the theme was mentioned.
    const choice = { ...theme, id: 'choice', questionLineageIds: ['Q02-line'] };
    expect(state('P06', choice)).toBe('undetermined-choice-only');
    expect(state('P06', { ...choice, questionLineageIds: ['Q02-line', 'Q03-line'] })).toBe(
      'not-observed',
    );
  });
  it('counts both sides and marks the smaller one within the filtered rows only', () => {
    const content = clone(base);
    content.placements.push({
      id: 'PL9',
      evidenceId: content.evidence[2]!.id,
      themeId: 'T2',
      stance: 'supports',
    });
    const matrix = researchMatrix(content, []);
    expect(matrix.columns[1]).toMatchObject({
      supports: 2,
      counters: 1,
      evidence: 3,
      single: false,
    });
    const cell = (m: typeof matrix, id: string) =>
      m.rows.find((row) => row.participant.id === id)!.cells[1]!;
    expect(cell(matrix, 'P04').minority).toBe(true);
    expect(cell(matrix, 'P02').minority).toBe(false);
    const approvers = researchMatrix(content, [{ attribute: 'role', values: ['承認者'] }]);
    expect(approvers.columns[1]).toMatchObject({ supports: 0, counters: 1, single: true });
    expect(cell(approvers, 'P04').minority).toBe(false);
  });
  it('uses the same population as every other result', () => {
    const filters = [{ attribute: 'department', values: ['営業', '開発'] }];
    const ids = population(base, filters).map((p) => p.id);
    expect(researchMatrix(base, filters).rows.map((r) => r.participant.id)).toEqual(ids);
    expect(run({ filters }).counts.target).toBe(ids.length);
    expect(ids).not.toContain('P12'); // no department
  });
});

describe('other derived values', () => {
  it('traces evidence to its participant and marks replaced transcripts', () => {
    expect(resolveEvidence(base, base.evidence[1]!.id)).toMatchObject({
      kind: 'segment',
      participantId: 'P02',
      superseded: true,
    });
    expect(resolveEvidence(base, base.evidence[4]!.id)).toMatchObject({
      kind: 'answer',
      participantId: 'P05',
      superseded: false,
    });
    expect(resolveEvidence(base, 'none')).toBeUndefined();
  });
  it('counts required answers that are missing, without exclusions', () => {
    expect(requiredMissing(base, conditions(), 'Q01-line')).toBe(2);
    expect(requiredMissing(base, conditions(), 'Q03-line')).toBe(4);
    expect(requiredMissing(base, conditions())).toBe(6);
  });
  it('orders actions by impact, effort and place, with unrated ones apart', () => {
    const { rated, unrated } = prioritizedActions(base);
    expect(rated.map((a) => a.id)).toEqual(['A1', 'A2', 'A3']);
    expect(unrated.map((a) => a.id)).toEqual(['A4']);
  });
});
