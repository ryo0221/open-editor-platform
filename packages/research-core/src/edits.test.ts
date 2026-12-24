import { createHash } from 'node:crypto';
import { canonicalJson, clone } from '@editor-platform/artifact-core';
import { EditorSession } from '@editor-platform/editor-core';
import { describe, expect, it } from 'vitest';
import {
  addressOf,
  aggregate,
  applyResearchEdits,
  buildResearchEdit,
  currentTranscripts,
  findingBasis,
  findingStatus,
  moveAddress,
  parseTranscript,
  prepareResearchEdit,
  referencesTo,
  removeEntity,
  removeStage,
  researchTransitionProblems,
  resolveAddress,
  sameMeaningHash,
} from './index';
import type {
  Evidence,
  Finding,
  Question,
  QuestionSet,
  ResearchContent,
  ResearchEdit,
} from './index';
import { sampleResearch } from './sample';

const base = sampleResearch();
const [e1, e2, e3, e4, e5] = base.evidence as [Evidence, Evidence, Evidence, Evidence, Evidence];
const set1 = base.questionSets[0]!;
const oldTranscript = base.transcripts[1]!;
const newTranscript = base.transcripts[4]!;
const after = (edits: ResearchEdit[], content = base) => prepareResearchEdit(content, edits).after;
const refusal = (edits: unknown[], content = base): string => {
  const before = canonicalJson(content);
  let message = '';
  try {
    prepareResearchEdit(content, edits as ResearchEdit[]);
  } catch (error) {
    message = (error as Error).message;
  }
  expect(canonicalJson(content)).toBe(before);
  return message;
};
const finding = (content: ResearchContent, id: string) =>
  content.findings.find((f) => f.id === id)!;
const status = (content: ResearchContent, id: string) =>
  findingStatus(content, finding(content, id));
const putFinding = (id: string, change: Partial<Finding>, content = base): ResearchEdit => {
  const { confirmed: _, ...item } = { ...finding(content, id), ...change };
  return { type: 'put', collection: 'findings', item };
};
const newVersion = (change: (questions: Question[]) => void = () => undefined): ResearchEdit => {
  const questions = clone(set1.questions);
  change(questions);
  return {
    type: 'put',
    collection: 'questionSets',
    item: { id: 'd2', label: 'v2', state: 'draft', supersedesId: set1.id, questions },
  };
};
const rebindE2: ResearchEdit = {
  type: 'rebind',
  evidenceId: e2.id,
  transcriptId: newTranscript.id,
  segmentId: 's2',
  start: e2.source.start,
  end: e2.source.end,
};
const segmentEvidence = (
  transcriptId: string,
  segmentId: string,
  quote: string,
  extra: object = {},
): ResearchEdit => {
  const text = base.transcripts
    .find((t) => t.id === transcriptId)!
    .segments.find((s) => s.id === segmentId)!.text;
  const start = text.indexOf(quote);
  return {
    type: 'put',
    collection: 'evidence',
    item: {
      codeIds: [],
      note: '',
      source: {
        kind: 'segment',
        transcriptId,
        segmentId,
        start,
        end: start + quote.length,
        quote,
      },
      ...extra,
    },
  };
};

describe('one edit', () => {
  it('is one Undo step and changes nothing when refused', () => {
    const session = new EditorSession(clone(base));
    const { command } = prepareResearchEdit(session.content, [
      { type: 'remove', collection: 'exclusions', id: 'X1' },
      { type: 'put', collection: 'codes', item: { id: 'C9', label: '新' } },
    ]);
    session.execute(command);
    expect(session.content.exclusions).toHaveLength(0);
    session.undo();
    expect(session.content).toEqual(base);
    session.redo();
    expect(session.content.codes).toHaveLength(4);
  });
  it('refuses a prepared command after any other change, and a second use', () => {
    const session = new EditorSession(clone(base));
    const prepare = () =>
      prepareResearchEdit(session.content, [
        { type: 'put', collection: 'codes', item: { id: 'C9', label: '新' } },
      ]).command;
    const stale = prepare();
    session.execute(
      buildResearchEdit(session.content, [{ type: 'remove', collection: 'exclusions', id: 'X1' }]),
    );
    const now = canonicalJson(session.content);
    expect(() => session.execute(stale)).toThrow('stale-edit');
    expect(canonicalJson(session.content)).toBe(now);
    const fresh = prepare();
    session.execute(fresh);
    expect(() => session.execute(fresh)).toThrow('stale-edit');
  });
  it('keeps the prepared result apart from the returned preview', () => {
    const prepared = prepareResearchEdit(base, [
      { type: 'put', collection: 'codes', item: { id: 'C9', label: '新' } },
    ]);
    prepared.after.codes[3]!.label = '書き換え';
    expect(prepared.command.apply(base).codes[3]!.label).toBe('新');
  });
  it('gives a reason for unknown or malformed edits', () => {
    expect(refusal([{ type: 'patch' }])).toContain('対応していない編集');
    expect(refusal([null])).toContain('対応していない編集');
    expect(refusal([{ type: 'remove', collection: 'codes', id: 'C1', force: true }])).toContain(
      'force',
    );
    expect(refusal([{ type: 'remove', collection: 'study', id: 'C1' }])).toContain('study');
    expect(refusal([{ type: 'remove', collection: 'codes', id: 'none' }])).toContain(
      '見つかりません',
    );
    expect(refusal([{ type: 'put', collection: 'questionSets', item: { id: 'x' } }])).toMatch(
      /質問票|put/,
    );
    expect(refusal([{ type: 'put', collection: 'evidence', item: {} }])).toMatch(/根拠|put/);
    expect(refusal([{ type: 'put', collection: 'journeys', item: { entries: [1] } }])).toMatch(
      /put/,
    );
    expect(refusal([{ type: 'study', study: { title: 1 } }])).toContain('調査の設定');
    expect(refusal([{ type: 'order', collection: 'codes', ids: ['C1', 'C2', 'C3'] }])).toContain(
      '並べ替え',
    );
    expect(refusal([{ type: 'order', collection: 'themes', ids: ['T1', 'T1', 'T2'] }])).toContain(
      '1回ずつ',
    );
  });
  it('keeps the position of a replaced element and appends a new one', () => {
    const content = after([
      { type: 'put', collection: 'themes', item: { ...base.themes[0]!, label: '改名' } },
      {
        type: 'put',
        collection: 'themes',
        item: { id: 'T9', label: '新', questionLineageIds: [] },
      },
      { type: 'order', collection: 'actions', ids: ['A4', 'A3', 'A2', 'A1'] },
    ]);
    expect(content.themes.map((t) => t.label)).toEqual(['改名', '進捗の把握', '通知の負担', '新']);
    expect(content.actions.map((a) => a.id)).toEqual(['A4', 'A3', 'A2', 'A1']);
  });
  it('resolves names of certified elements made earlier in the same batch', () => {
    const content = after([
      { ...segmentEvidence(newTranscript.id, 's5', '電話で聞いて'), as: '$e' } as ResearchEdit,
      {
        type: 'put',
        collection: 'placements',
        item: { id: 'PL9', evidenceId: '$e', themeId: 'T2', stance: 'supports' },
      },
    ]);
    expect(content.placements.at(-1)!.evidenceId).toBe(content.evidence.at(-1)!.id);
    expect(
      refusal([
        {
          type: 'put',
          collection: 'placements',
          item: { id: 'PL9', evidenceId: '$e', themeId: 'T2', stance: 'supports' },
        },
      ]),
    ).toContain('$e');
  });
});

describe('certified elements', () => {
  const { id: responseId, ...response } = base.responses[0]!;
  it('gives equal answers the same ID whatever the input order', () => {
    const removed = after([{ type: 'remove', collection: 'responses', id: base.responses[1]!.id }]);
    const { id, ...item } = clone(base.responses[1]!);
    item.answers.reverse();
    for (const a of item.answers) if (Array.isArray(a.value)) a.value.reverse();
    const content = after([{ type: 'put', collection: 'responses', item }], removed);
    expect(content.responses.at(-1)).toEqual(base.responses[1]);
    expect(content.responses.at(-1)!.id).toBe(id);
  });
  it('refuses new values under the old ID, also after removing it, and takes a correction', () => {
    const wrong = clone(response);
    wrong.answers[0] = { questionId: 'Q01', value: 5 };
    const put = (item: object): ResearchEdit =>
      ({ type: 'put', collection: 'responses', item }) as ResearchEdit;
    const remove: ResearchEdit = { type: 'remove', collection: 'responses', id: responseId };
    expect(refusal([put({ ...wrong, id: responseId })])).toContain('IDが内容と一致しません');
    expect(refusal([remove, put({ ...wrong, id: responseId })])).toContain('IDが内容と一致');
    expect(after([remove, put(wrong)]).responses).toHaveLength(12);
    expect(refusal([put(response)])).toContain('既にあります');
  });
  it('refuses to move an interview to another participant', () => {
    expect(
      refusal([
        {
          type: 'put',
          collection: 'interviews',
          item: { ...base.interviews[0]!, participantId: 'P05' },
        },
      ]),
    ).toContain('IDが内容と一致しません');
  });
  it('refuses a second piece of evidence for one place', () => {
    const { id: _, ...copy } = e1;
    expect(
      refusal([{ type: 'put', collection: 'evidence', item: { ...copy, note: '別' } }]),
    ).toContain('既にあります');
    const rebound = after([rebindE2]);
    expect(
      refusal(
        [segmentEvidence(newTranscript.id, 's2', '承認がどこで止まったか分からない')],
        rebound,
      ),
    ).toContain('既にあります');
  });
});

describe('removal and references (K4)', () => {
  it('lists every referring element', () => {
    expect(referencesTo(base, 'evidence', e1.id).map((r) => `${r.id}.${r.field}`)).toEqual([
      'PL1.evidenceId',
      'F1.supportIds',
      'J1.entries.evidenceIds',
      'PS1.claims.evidenceIds',
    ]);
  });
  it.each([
    ['participants', 'P01', '回答票'],
    ['questionSets', set1.id, '回答票'],
    ['responses', base.responses[4]!.id, '根拠'],
    ['interviews', base.interviews[0]!.id, '根拠'],
    ['evidence', e1.id, '発見 F1'],
    ['themes', 'T1', '発見 F1'],
    ['personas', 'PS1', 'ジャーニー J1'],
    ['findings', 'F1', '施策 A1'],
    ['namedViews', 'V1', '発見 F1'],
  ] as const)('refuses to remove %s in use and names the user', (collection, id, user) => {
    expect(refusal([{ type: 'remove', collection, id }])).toContain(user);
  });
  it('cascades and detaches by the table', () => {
    const withoutResponse = after([
      { type: 'remove', collection: 'responses', id: base.responses[11]!.id },
    ]);
    expect(withoutResponse.exclusions).toEqual([]);
    expect(after([{ type: 'remove', collection: 'codes', id: 'C1' }]).evidence[0]!.codeIds).toEqual(
      [],
    );
    const theme = after([
      putFinding('F1', { themeIds: [] }),
      { type: 'remove', collection: 'themes', id: 'T1' },
    ]);
    expect(theme.placements.map((p) => p.id)).toEqual(['PL2', 'PL3', 'PL4']);
  });
  it('removes evidence with its references, unless an observation would lose its last one', () => {
    expect(
      refusal([{ type: 'remove', collection: 'evidence', id: e2.id, detach: true }]),
    ).toContain('根拠が1件以上');
    const content = after([{ type: 'remove', collection: 'evidence', id: e4.id, detach: true }]);
    expect(referencesTo(content, 'evidence', e4.id)).toEqual([]);
    expect(content.placements.some((p) => p.id === 'PL4')).toBe(false);
    expect(finding(content, 'F2').counterIds).toEqual([]);
  });
  it('removes an interview together with all its transcripts, never a transcript alone', () => {
    const interviewId = base.interviews[3]!.id;
    const free = after([{ type: 'remove', collection: 'evidence', id: e4.id, detach: true }]);
    expect(
      refusal([{ type: 'remove', collection: 'transcripts', id: base.transcripts[3]!.id }], free),
    ).toContain('記録だけを削除できません');
    const content = after([{ type: 'remove', collection: 'interviews', id: interviewId }], free);
    expect(content.transcripts.some((t) => t.interviewId === interviewId)).toBe(false);
  });
  it('refuses to drop a definition in use', () => {
    const study = clone(base.study);
    study.hypotheses.pop();
    expect(refusal([{ type: 'study', study }])).toContain('仮説 H2');
    const attributes = { ...base.study, attributes: base.study.attributes.slice(0, 1) };
    expect(refusal([{ type: 'study', study: attributes }])).toContain('属性 role');
    const drafted = after([
      newVersion((q) => q.push({ ...q[3]!, id: 'Q9', lineageId: 'only-here' })),
      {
        type: 'put',
        collection: 'themes',
        item: { ...base.themes[0]!, questionLineageIds: ['only-here'] },
      },
    ]);
    expect(refusal([{ type: 'remove', collection: 'questionSets', id: 'd2' }], drafted)).toContain(
      'テーマ T1',
    );
  });
  it('removes a stage with its entries', () => {
    const journey = removeStage(base.journeys[0]!, 'ST2');
    expect(
      after([{ type: 'put', collection: 'journeys', item: journey }]).journeys[0]!.entries.map(
        (e) => e.id,
      ),
    ).toEqual(['JE1', 'JE3', 'JE5', 'JE7']);
  });
  it('does not change the input', () => {
    const before = canonicalJson(base);
    removeEntity(base, 'evidence', e4.id, { detach: true });
    expect(canonicalJson(base)).toBe(before);
  });
});

describe('questionnaire versions', () => {
  it('publishes a draft in place under a new ID and moves the selection', () => {
    const drafted = after([newVersion()]);
    const { after: content, moves } = prepareResearchEdit(drafted, [
      { type: 'publish', questionSetId: 'd2' },
    ]);
    const published = content.questionSets[1]!;
    expect(published.id).toMatch(/^qs\./);
    expect(moveAddress({ pageId: 'd2', elementId: 'Q02' }, moves)).toEqual({
      pageId: published.id,
      elementId: 'Q02',
    });
    expect(moveAddress({ elementId: 'd2' }, moves)).toEqual({ elementId: published.id });
    expect(refusal([{ type: 'publish', questionSetId: published.id }], content)).toContain(
      '既に確定',
    );
  });
  it('refuses to publish without questions and to change a published version', () => {
    const empty = after([newVersion((q) => q.splice(0))]);
    expect(refusal([{ type: 'publish', questionSetId: 'd2' }], empty)).toContain('0件');
    const changed: QuestionSet = clone(set1);
    changed.questions[0]!.text = '別';
    expect(refusal([{ type: 'put', collection: 'questionSets', item: changed }])).toContain(
      'IDが内容と一致',
    );
    expect(
      after([{ type: 'put', collection: 'questionSets', item: { ...set1, label: '改名' } }])
        .questionSets[0]!.label,
    ).toBe('改名');
  });
  const reworded = newVersion((q) => (q[0]!.text = '申請業務の使いやすさを評価してください。'));
  const confirmQ1: ResearchEdit = {
    type: 'confirmSameMeaning',
    questionSetId: 'd2',
    questionId: 'Q01',
  };
  it('keeps a lineage over new wording only with the confirmation of that wording', () => {
    expect(refusal([reworded])).toContain('文言が違います');
    const content = after([reworded, confirmQ1]);
    const question = content.questionSets[1]!.questions[0]!;
    expect(question.sameMeaning).toBe(sameMeaningHash(set1.questions[0]!, question));
    // Changing the wording again needs another confirmation.
    const again = clone(content.questionSets[1]!);
    again.questions[0]!.text = '申請業務は使いやすいですか';
    const put: ResearchEdit = { type: 'put', collection: 'questionSets', item: again };
    expect(refusal([put], content)).toContain('確認の後に文言が変わって');
    expect(after([put, confirmQ1], content).questionSets[1]!.questions[0]!.text).toBe(
      '申請業務は使いやすいですか',
    );
    // Put keeps an omitted confirmation, and drops one that is no longer needed.
    delete again.questions[0]!.sameMeaning;
    again.questions[0]!.text = question.text;
    expect(after([put], content).questionSets[1]!.questions[0]!.sameMeaning).toBe(
      question.sameMeaning,
    );
    again.questions[0]!.text = set1.questions[0]!.text;
    expect(after([put], content).questionSets[1]!.questions[0]!.sameMeaning).toBeUndefined();
    again.questions[0]!.text = 'まったく別の質問';
    again.questions[0]!.lineageId = 'fresh-line';
    expect(after([put], content).questionSets[1]!.questions[0]!.sameMeaning).toBeUndefined();
    const cleared = {
      ...content.questionSets[1]!,
      questions: content.questionSets[1]!.questions.map((q, i) =>
        i ? q : { ...q, sameMeaning: null },
      ),
    };
    expect(
      refusal([{ type: 'put', collection: 'questionSets', item: cleared }], content),
    ).toContain('文言が違います');
  });
  it('refuses the confirmation where nothing can be confirmed', () => {
    expect(refusal([newVersion(), confirmQ1])).toContain('前の版と同じ');
    expect(refusal([newVersion((q) => (q[0]!.lineageId = 'fresh')), confirmQ1])).toContain(
      '前の版がありません',
    );
    expect(
      refusal([
        newVersion(
          (q) => (q[0]!.scale = { min: 1, max: 5, minLabel: '非常に満足', maxLabel: '非常に不満' }),
        ),
        confirmQ1,
      ]),
    ).toContain('入れ替わって');
    expect(refusal([newVersion((q) => (q[0]!.scale = { min: 0, max: 5 })), confirmQ1])).toContain(
      '同じ系統にできません',
    );
  });
  it('refuses a swap made in two steps', () => {
    const step = (
      id: string,
      supersedesId: string,
      labels: [string, string],
      from: QuestionSet,
    ): ResearchEdit => {
      const questions = clone(from.questions).map((q) => {
        delete q.sameMeaning;
        return q;
      });
      questions[1]!.options![0]!.label = labels[0];
      questions[1]!.options![1]!.label = labels[1];
      return {
        type: 'put',
        collection: 'questionSets',
        item: { id, label: id, state: 'draft', supersedesId, questions },
      };
    };
    const confirm = (id: string): ResearchEdit => ({
      type: 'confirmSameMeaning',
      questionSetId: id,
      questionId: 'Q02',
    });
    const second = after([
      step('d2', set1.id, ['入力その1', '待ち'], set1),
      confirm('d2'),
      { type: 'publish', questionSetId: 'd2' },
    ]);
    const v2 = second.questionSets[1]!;
    expect(
      refusal([step('d3', v2.id, ['承認待ち', '内容の入力'], v2), confirm('d3')], second),
    ).toContain('入れ替わって');
  });
  it('refuses a confirmation written by put (T2)', () => {
    const hash = sameMeaningHash(set1.questions[0]!, { ...set1.questions[0]!, text: '別' });
    expect(
      refusal([newVersion((q) => Object.assign(q[0]!, { text: '別', sameMeaning: hash }))]),
    ).toContain('confirmSameMeaning でだけ');
  });
  it('has a fixed hash input', () => {
    const q = (value: Partial<Question>): Question => ({
      ...set1.questions[3]!,
      ...value,
    });
    const options = [
      { id: 'x', label: '1' },
      { id: 'y', label: '2' },
    ];
    expect(sameMeaningHash(q({ text: 'A', options }), q({ text: 'B', options }))).toBe(
      'F7Qk2DgQIFDkGRhj3UZHCEUnPr1kWGyEVdaDszDJAiQ',
    );
    expect(
      sameMeaningHash(
        q({ text: 'A', scale: { min: 1, max: 5, minLabel: '低' } }),
        q({ text: 'B', scale: { min: 1, max: 5, minLabel: '低い' } }),
      ),
    ).toBe('eBtI68uQ7871w3E6zO2HjNK5g6Zz_WgemTID4LDbmVc');
  });
});

describe('transcripts and new evidence (K3)', () => {
  it('takes new evidence on the current transcript only', () => {
    expect(after([segmentEvidence(newTranscript.id, 's5', '電話')]).evidence).toHaveLength(7);
    expect(refusal([segmentEvidence(oldTranscript.id, 's4', '今どの人')])).toContain(
      '置き換えられた記録',
    );
    expect(refusal([segmentEvidence(newTranscript.id, 's1', '困難')])).toContain('面接者');
    const paste: ResearchEdit = {
      type: 'put',
      collection: 'transcripts',
      item: {
        interviewId: base.interviews[0]!.id,
        supersedesId: base.transcripts[0]!.id,
        segments: parseTranscript('P01: 訂正した発言'),
      },
    };
    const onOld = segmentEvidence(base.transcripts[0]!.id, 's4', '前回の申請');
    expect(after([onOld]).evidence).toHaveLength(7);
    // The order inside one edit does not matter: only its start and end are compared.
    for (const edits of [
      [paste, onOld],
      [onOld, paste],
    ])
      expect(refusal(edits)).toContain('置き換えられた記録');
  });
  it('does not judge content that no edit produced', () => {
    expect(researchTransitionProblems(base, base)).toEqual([]);
  });
});

describe('rebinding evidence', () => {
  it('keeps codes, placements, references, confirmation and the selection', () => {
    const start = after([{ type: 'confirm', findingId: 'F2' }]);
    expect(status(start, 'F2').state).toBe('supported');
    const { after: content, moves } = prepareResearchEdit(start, [rebindE2]);
    const next = content.evidence[1]!;
    expect(next).toMatchObject({ anchor: e2.id, codeIds: e2.codeIds });
    expect(content.placements.find((p) => p.id === 'PL2')!.evidenceId).toBe(next.id);
    expect(referencesTo(content, 'evidence', e2.id)).toEqual([]);
    expect(status(content, 'F2').state).toBe('supported');
    expect(moveAddress({ elementId: e2.id }, moves)).toEqual({ elementId: next.id });
  });
  it('merges into existing evidence, which is another observation', () => {
    const start = after([
      { type: 'confirm', findingId: 'F2' },
      {
        ...segmentEvidence(newTranscript.id, 's2', '承認がどこで止まったか分からない', {
          codeIds: ['C3'],
          note: '新しい記録',
        }),
        as: '$n',
      } as ResearchEdit,
      {
        type: 'put',
        collection: 'placements',
        item: { id: 'PL9', evidenceId: '$n', themeId: 'T2', stance: 'supports' },
      },
    ]);
    const target = start.evidence.at(-1)!;
    const content = after([rebindE2], start);
    expect(content.evidence).toHaveLength(6);
    const merged = content.evidence.find((e) => e.id === target.id)!;
    expect([merged.codeIds, merged.note]).toEqual([['C3', 'C2'], '新しい記録']);
    expect(content.placements.filter((p) => p.themeId === 'T2').map((p) => p.id)).toEqual([
      'PL4',
      'PL9',
    ]);
    expect(status(content, 'F2')).toMatchObject({ state: 'recheck', changed: ['support'] });
    const opposed = after(
      [
        {
          type: 'put',
          collection: 'placements',
          item: { id: 'PL9', evidenceId: target.id, themeId: 'T2', stance: 'counters' },
        },
      ],
      start,
    );
    expect(refusal([rebindE2], opposed)).toContain('食い違う');
    const both = after([putFinding('F2', { counterIds: [target.id] }, start)], start);
    expect(refusal([rebindE2], both)).toContain('支持と反証の両方');
  });
  it('refuses every other target', () => {
    const at = (change: object) => refusal([{ ...rebindE2, ...change }]);
    expect(at({ evidenceId: e5.id })).toContain('回答の根拠');
    expect(at({ evidenceId: e1.id, transcriptId: base.transcripts[0]!.id })).toContain(
      '現在の記録を指している',
    );
    expect(at({ transcriptId: base.transcripts[2]!.id })).toContain('現在の記録にしてください');
    expect(at({ start: 0 })).toContain('引用文が一致しません');
    expect(at({ segmentId: 's9' })).toContain('s9');
  });
  it('is the only writer of an anchor (T2)', () => {
    expect(
      refusal([
        segmentEvidence(newTranscript.id, 's2', '承認がどこで止まったか分からない', {
          anchor: e2.id,
        }),
      ]),
    ).toContain('rebind でだけ');
    const rebound = after([rebindE2]);
    const { anchor: _, ...item } = rebound.evidence[1]!;
    const content = after(
      [{ type: 'put', collection: 'evidence', item: { ...item, note: 'メモ' } }],
      rebound,
    );
    expect(content.evidence[1]).toMatchObject({ anchor: e2.id, note: 'メモ' });
  });
});

describe('merging themes', () => {
  it('keeps placement IDs, collapses repeats and unites the lineages', () => {
    const content = after([
      {
        type: 'put',
        collection: 'placements',
        item: { id: 'PL9', evidenceId: e3.id, themeId: 'T1', stance: 'supports' },
      },
      putFinding('F3', { themeIds: ['T1', 'T3'] }),
      { type: 'mergeThemes', from: 'T3', into: 'T1' },
    ]);
    expect(content.placements.map((p) => p.id)).toEqual(['PL1', 'PL2', 'PL4', 'PL5', 'PL9']);
    expect(finding(content, 'F3').themeIds).toEqual(['T1']);
    expect(content.themes[0]!.questionLineageIds).toEqual(['Q03-line', 'Q02-line']);
    expect(content.themes.map((t) => t.id)).toEqual(['T1', 'T2']);
  });
  it('refuses opposite placements of one evidence', () => {
    const opposed = after([
      {
        type: 'put',
        collection: 'placements',
        item: { id: 'PL9', evidenceId: e3.id, themeId: 'T1', stance: 'counters' },
      },
    ]);
    expect(refusal([{ type: 'mergeThemes', from: 'T3', into: 'T1' }], opposed)).toContain(
      '食い違う',
    );
    expect(refusal([{ type: 'mergeThemes', from: 'T1', into: 'T1' }])).toContain('同じテーマ');
  });
});

describe('confirmed findings (§5.6)', () => {
  const start = after([{ type: 'confirm', findingId: 'F2' }]);
  it('separates the displayed states', () => {
    expect(status(base, 'F1')).toMatchObject({ state: 'supported', counter: 'checked-none' });
    expect(status(base, 'F2')).toMatchObject({
      state: 'recheck',
      confirmed: false,
      counter: 'unchecked',
    });
    expect(status(base, 'F3').state).toBe('hypothesis');
    expect(status(start, 'F2')).toMatchObject({
      state: 'supported',
      counter: 'checked',
      counterCount: 1,
    });
  });
  it.each<[string, () => ResearchContent, string, string[]]>([
    [
      'statement',
      () => after([putFinding('F2', { statement: '別' }, start)], start),
      'F2',
      ['statement'],
    ],
    [
      'qualification',
      () => after([putFinding('F2', { qualification: '別' }, start)], start),
      'F2',
      ['qualification'],
    ],
    [
      'counter evidence',
      () => after([putFinding('F2', { counterIds: [e4.id, e3.id] }, start)], start),
      'F2',
      ['counter'],
    ],
    [
      'removed evidence',
      () => after([{ type: 'remove', collection: 'evidence', id: e4.id, detach: true }], start),
      'F2',
      ['counter'],
    ],
    [
      'claim',
      () =>
        after(
          [putFinding('F3', { claim: 'supported' })],
          after([{ type: 'confirm', findingId: 'F3' }]),
        ),
      'F3',
      ['claim'],
    ],
    [
      'view conditions',
      () =>
        after([
          {
            type: 'put',
            collection: 'namedViews',
            item: { ...base.namedViews[0]!, base: 'target' },
          },
        ]),
      'F1',
      ['quantitative'],
    ],
    [
      'aggregated result',
      () => after([{ type: 'remove', collection: 'responses', id: base.responses[0]!.id }]),
      'F1',
      ['quantitative'],
    ],
    [
      'a change after confirming in one batch',
      () => after([{ type: 'confirm', findingId: 'F2' }, putFinding('F2', { statement: '別' })]),
      'F2',
      ['statement'],
    ],
  ])('asks again after a change of %s', (_, content, id, changed) => {
    expect(status(content(), id)).toMatchObject({ state: 'recheck', changed });
  });
  it('asks again for the same words of the same person said elsewhere', () => {
    // P01 says the quote again in a corrected transcript; choosing it is another observation.
    const text = base.transcripts[0]!.segments[1]!.text;
    const pasted = after([
      {
        type: 'put',
        collection: 'transcripts',
        item: {
          interviewId: base.interviews[0]!.id,
          supersedesId: base.transcripts[0]!.id,
          segments: parseTranscript(`P01: ${text}\nP01: ${text}`),
        },
      },
    ]);
    const current = currentTranscripts(pasted).get(base.interviews[0]!.id)!;
    const source = {
      ...e1.source,
      transcriptId: current.id,
      segmentId: 's2',
    } as Evidence['source'];
    const content = after(
      [
        { type: 'put', collection: 'evidence', as: '$n', item: { codeIds: [], note: '', source } },
        putFinding('F1', { supportIds: ['$n', e5.id] }, pasted),
      ],
      pasted,
    );
    expect(status(content, 'F1')).toMatchObject({ state: 'recheck', changed: ['support'] });
    // The same words on the other side count as a new objection.
    const limits = { qualification: '一部の人', counterIds: ['$n'] };
    const countered = after(
      [
        { type: 'put', collection: 'evidence', as: '$n', item: { codeIds: [], note: '', source } },
        putFinding('F1', limits, pasted),
      ],
      pasted,
    );
    expect(status(countered, 'F1')).toMatchObject({
      state: 'recheck',
      changed: ['qualification', 'counter'],
      counter: 'unchecked',
    });
  });
  it.each<[string, ResearchEdit[]]>([
    [
      'a theme name',
      [{ type: 'put', collection: 'themes', item: { ...base.themes[0]!, label: '別' } }],
    ],
    ['the order of themes', [{ type: 'order', collection: 'themes', ids: ['T3', 'T2', 'T1'] }]],
    [
      'a view name',
      [{ type: 'put', collection: 'namedViews', item: { ...base.namedViews[0]!, label: '別' } }],
    ],
    ['a new questionnaire version', [newVersion()]],
    ['the order of support', [putFinding('F1', { supportIds: [e5.id, e1.id] })]],
  ])('keeps the confirmation after a change of %s', (_, edits) => {
    expect(status(after(edits), 'F1').state).toBe('supported');
  });
  it('keeps it when the same response is removed and imported again', () => {
    const { id, ...item } = base.responses[0]!;
    const content = after([
      { type: 'remove', collection: 'responses', id },
      { type: 'put', collection: 'responses', item },
    ]);
    expect(content.responses.at(-1)!.id).toBe(id);
    expect(status(content, 'F1').state).toBe('supported');
  });
  it('ignores the order of versions, filters and values, also when nothing can be counted', () => {
    const drafted = prepareResearchEdit(base, [
      newVersion(),
      { type: 'publish', questionSetId: 'd2' },
    ]);
    const second = drafted.moves[0]!.to.elementId;
    const response = (participantId: string): ResearchEdit => ({
      type: 'put',
      collection: 'responses',
      item: {
        key: `s-${participantId}`,
        participantId,
        questionSetId: second,
        answers: [{ questionId: 'Q01', value: 3 }],
      },
    });
    const view = (questionSetIds: string[], roles: string[], swap = false): ResearchEdit => {
      const filters = [
        { attribute: 'role', values: roles },
        { attribute: 'department', values: ['営業', '開発', '管理'] },
      ];
      return {
        type: 'put',
        collection: 'namedViews',
        item: {
          ...base.namedViews[0]!,
          questionSetIds,
          filters: swap ? filters.reverse() : filters,
        },
      };
    };
    const content = after(
      [
        response('P05'),
        response('P02'),
        view([set1.id, second], ['申請者', '承認者']),
        { type: 'confirm', findingId: 'F1' },
      ],
      drafted.after,
    );
    expect(status(content, 'F1').state).toBe('supported');
    const p05 = content.responses.find((r) => r.key === 's-P05')!;
    const again = after(
      [
        { type: 'remove', collection: 'responses', id: p05.id },
        response('P05'),
        view([second, set1.id], ['承認者', '申請者'], true),
        { type: 'order', collection: 'questionSets', ids: [second, set1.id] },
      ],
      content,
    );
    expect(status(again, 'F1').state).toBe('supported');
  });
  it('ignores the order in which the rows of a cross table are shown', () => {
    const drafted = prepareResearchEdit(base, [
      newVersion((questions) => questions[4]!.options!.reverse()),
      { type: 'publish', questionSetId: 'd2' },
    ]);
    const second = drafted.moves[0]!.to.elementId;
    const content = after(
      [
        {
          type: 'put',
          collection: 'namedViews',
          item: {
            ...base.namedViews[0]!,
            questionSetIds: [set1.id, second],
            crossBy: { lineageId: 'Q05-line' },
          },
        },
        { type: 'confirm', findingId: 'F1' },
      ],
      drafted.after,
    );
    const rows = (c: ResearchContent) => {
      const result = aggregate(c, c.namedViews[0]!);
      return result.status === 'ok' ? result.cross!.rows.map((row) => row.key) : [];
    };
    const swapped = after(
      [{ type: 'order', collection: 'questionSets', ids: [second, set1.id] }],
      content,
    );
    expect(rows(swapped)).not.toEqual(rows(content));
    expect(status(content, 'F1').state).toBe('supported');
    expect(status(swapped, 'F1').state).toBe('supported');
  });
  it('refuses a confirmation written by put, takes null, and keeps an omitted one (T2)', () => {
    const f2 = finding(base, 'F2');
    const confirmed = findingBasis(base, f2);
    const put = (item: object): ResearchEdit =>
      ({ type: 'put', collection: 'findings', item }) as ResearchEdit;
    expect(refusal([put({ ...f2, confirmed })])).toContain('confirm でだけ');
    expect(after([put({ ...f2, confirmed })], start).findings[1]!.confirmed).toEqual(confirmed);
    expect(after([put({ ...f2, confirmed: null })], start).findings[1]).not.toHaveProperty(
      'confirmed',
    );
    expect(after([put(f2)], start).findings[1]!.confirmed).toEqual(confirmed);
    expect(
      after([{ type: 'confirm', findingId: 'F2' }, put({ ...f2, confirmed })]).findings[1]!
        .confirmed,
    ).toEqual(confirmed);
  });
  it('gives the reason of broken content that a confirmation meets', () => {
    expect(
      refusal([putFinding('F2', { viewIds: ['none'] }), { type: 'confirm', findingId: 'F2' }]),
    ).toContain('名前付き集計 none');
  });
  it('has a fixed hash input', () => {
    const hash = (value: unknown) =>
      createHash('sha256').update(canonicalJson(value)).digest('base64url');
    const f1 = finding(base, 'F1');
    const basis = findingBasis(base, f1);
    expect(basis).toMatchObject({
      statement: hash(f1.statement),
      qualification: hash(''),
      claim: 'tU7Zdg-D7MHmaxeVNa2CHUzEumFAdbT6BEcpvChi6Ds',
      counter: 'T1PNoYwrqgwDVLtfmj7L5e0Sq02OEbqHPC8RFhICuUU',
      support: hash([e1.id, e5.id].sort()),
    });
    expect(basis.quantitative).toBe(
      hash([
        {
          lineageId: 'Q01-line',
          questionSetIds: [set1.id],
          filters: [],
          base: 'valid',
          result: {
            status: 'ok',
            counts: {
              target: 12,
              valid: 10,
              missing: { skipped: 1, 'not-applicable': 0, unknown: 0 },
              noRecord: 1,
              excluded: 0,
              noResponse: 0,
            },
            denominator: 10,
            rows: { '1': 1, '2': 3, '3': 2, '4': 3, '5': 1 },
            statistics: { n: 10, mean: 3, median: 3, min: 1, max: 5 },
            cross: null,
          },
        },
      ]),
    );
  });
});

describe('addresses (§5.7)', () => {
  it('tells apart the same local ID under different parents', () => {
    const content = after([newVersion()]);
    const cases = [
      { kind: 'question', id: 'Q03', parentId: set1.id },
      { kind: 'question', id: 'Q03', parentId: 'd2' },
      { kind: 'segment', id: 's2', parentId: oldTranscript.id },
      { kind: 'segment', id: 's2', parentId: newTranscript.id },
      { kind: 'answer', id: 'Q03', parentId: base.responses[0]!.id },
      { kind: 'evidence', id: e1.id },
      { kind: 'hypothesis', id: 'H1' },
      { kind: 'stage', id: 'ST1', parentId: 'J1' },
      { kind: 'entry', id: 'JE1', parentId: 'J1' },
      { kind: 'claim', id: 'CL1', parentId: 'PS1' },
      { kind: 'measure', id: 'M1', parentId: 'A1' },
    ] as const;
    const seen = new Set<string>();
    for (const target of cases) {
      const address = addressOf(content, target)!;
      expect(resolveAddress(content, address)).toEqual(target);
      seen.add(JSON.stringify(address));
    }
    expect(seen.size).toBe(cases.length);
    expect(addressOf(content, { kind: 'codes', id: 'T1' })).toBeUndefined();
    const [journey] = content.journeys;
    const stage = { kind: 'stage', id: journey!.stages[0]!.id } as const;
    expect(addressOf(content, { ...stage, parentId: journey!.id })).toBeDefined();
    expect(addressOf(content, { ...stage, parentId: 'another journey' })).toBeUndefined();
    expect(resolveAddress(content, { pageId: 'gone', elementId: 'Q03' })).toBeUndefined();
    expect(resolveAddress(content, { elementId: 'Q03' })).toBeUndefined();
  });
});

describe('batch behaviour', () => {
  it('gives the same result as the command', () => {
    const edits: ResearchEdit[] = [rebindE2, { type: 'confirm', findingId: 'F2' }];
    const applied = applyResearchEdits(base, edits);
    expect(buildResearchEdit(base, edits).apply(base)).toEqual(applied.after);
    expect(prepareResearchEdit(base, edits).moves).toEqual(applied.moves);
  });
});
