import { describe, expect, it } from 'vitest';
import {
  addParticipant,
  amend,
  confirmationEffect,
  draftFrom,
  editQuestion,
  findingFromTheme,
  prepareResearchEdit,
  previousQuestion,
  rebindTargets,
} from './index';
import type { Question, ResearchContent, ResearchEdit } from './index';
import { sampleResearch } from './sample';

const base = sampleResearch();
const set = base.questionSets[0]!;
const draft = draftFrom(set, 'v2');
const apply = (content: ResearchContent, edits: ResearchEdit[]) =>
  prepareResearchEdit(content, edits).after;
const drafted = apply(base, [{ type: 'put', collection: 'questionSets', item: draft }]);
const question = (content: ResearchContent, id: string) =>
  content.questionSets[1]!.questions.find((q) => q.id === id)!;
const edit = (content: ResearchContent, value: Question, sameMeaning?: boolean) =>
  apply(content, editQuestion(content, draft.id, value, { sameMeaning }));

describe('editing an inherited question', () => {
  const q1 = question(drafted, 'Q01');
  it('starts a new lineage for other words, and can return to the earlier one', () => {
    const changed = edit(drafted, { ...q1, text: '申請は簡単ですか' });
    expect(question(changed, 'Q01').lineageId).not.toBe(q1.lineageId);
    const same = edit(changed, question(changed, 'Q01'), true);
    expect(question(same, 'Q01')).toMatchObject({
      lineageId: q1.lineageId,
      text: '申請は簡単ですか',
    });
    expect(question(same, 'Q01').sameMeaning).toHaveLength(43);
    // The next change of words needs another decision.
    const again = edit(same, { ...question(same, 'Q01'), text: '別の文' });
    expect(question(again, 'Q01').lineageId).not.toBe(q1.lineageId);
    expect(question(again, 'Q01').sameMeaning).toBeUndefined();
  });
  it('keeps the lineage in one edit when the meaning is stated to be the same', () => {
    const same = edit(drafted, { ...q1, text: '申請業務の使いやすさは？' }, true);
    expect(question(same, 'Q01').lineageId).toBe(q1.lineageId);
    expect(question(same, 'Q01').sameMeaning).toBeDefined();
  });
  it('always starts a new lineage for another structure, and none for other settings', () => {
    const scale = edit(drafted, { ...q1, scale: { min: 1, max: 7 } });
    expect(question(scale, 'Q01').lineageId).not.toBe(q1.lineageId);
    expect(question(edit(drafted, { ...q1, required: false }), 'Q01').lineageId).toBe(q1.lineageId);
    expect(() => edit(drafted, { ...q1, scale: { min: 1, max: 7 } }, true)).toThrow('同じ系統');
  });
  it('keeps a confirmation when only the order of choices changes', () => {
    const q2 = question(drafted, 'Q02');
    const same = edit(drafted, { ...q2, text: '困る場面をすべて選んでください' }, true);
    const moved = question(same, 'Q02');
    const next = edit(same, { ...moved, options: [...moved.options!].reverse() });
    expect(question(next, 'Q02').lineageId).toBe(q2.lineageId);
    expect(question(next, 'Q02').sameMeaning).not.toBe(moved.sameMeaning);
  });
  it('finds the question it started from', () => {
    expect(previousQuestion(drafted, draft, 'Q01')).toEqual(set.questions[0]);
    expect(previousQuestion(drafted, set, 'Q01')).toBeUndefined();
  });
});

it('changes only its own part of an element that another input has just changed', () => {
  const statement = amend('findings', 'F2', (item) => ({ ...item, statement: '新しい文' }));
  const claim = amend('findings', 'F2', (item) => ({ ...item, claim: 'hypothesis' }));
  const first = apply(base, statement(base));
  expect(apply(first, claim(first)).findings[1]).toMatchObject({
    statement: '新しい文',
    claim: 'hypothesis',
  });
  const gone = { ...base, findings: [] };
  expect(() => claim(gone)).toThrow('F2');
});

it('does not replace a participant whose ID is entered again', () => {
  const person = { id: 'P01', pseudonym: '別の人', attributes: {} };
  expect(() => addParticipant(base, person)).toThrow('P01: 既にあります');
  const added = apply(base, addParticipant(base, { ...person, id: 'P13' }));
  expect(added.participants).toHaveLength(base.participants.length + 1);
});

it('starts a finding from the evidence of a theme', () => {
  const [, e2, , e4] = base.evidence;
  expect(findingFromTheme(base, 'T2')).toMatchObject({
    themeIds: ['T2'],
    supportIds: [e2!.id],
    counterIds: [e4!.id],
    claim: 'hypothesis',
  });
});

it('finds where older evidence can move and what that does to confirmations', () => {
  const e2 = base.evidence[1]!;
  const confirmed = apply(base, [{ type: 'confirm', findingId: 'F2' }]);
  const [target] = rebindTargets(confirmed, e2);
  expect(target).toMatchObject({ transcriptId: base.transcripts[4]!.id, segmentId: 's2' });
  expect(rebindTargets(confirmed, base.evidence[0]!)).toEqual([]);
  expect(rebindTargets(confirmed, base.evidence[4]!)).toEqual([]);
  const rebind: ResearchEdit = { type: 'rebind', evidenceId: e2.id, ...target! };
  expect(confirmationEffect(confirmed, apply(confirmed, [rebind]), e2.id)).toEqual({
    kept: ['F2'],
    recheck: [],
  });
  const taken = apply(confirmed, [
    {
      type: 'put',
      collection: 'evidence',
      item: {
        codeIds: [],
        note: '',
        source: { kind: 'segment', quote: e2.source.quote, ...target! },
      },
    },
  ]);
  expect(confirmationEffect(taken, apply(taken, [rebind]), e2.id)).toEqual({
    kept: [],
    recheck: ['F2'],
  });
});
