import { createHash } from 'node:crypto';
import { canonicalJson, clone } from '@editor-platform/artifact-core';
import { describe, expect, it } from 'vitest';
import {
  assertResearchContent,
  certifiedId,
  contentHash,
  emptyResearchContent,
  isResearchContent,
  referenceColumns,
  columnIds,
  researchCollections,
  researchInvalidReason,
  researchLimits,
  researchProblem,
} from './index';
import type { Question, QuestionSet, ResearchContent } from './index';
import { sampleResearch } from './sample';

const base = sampleResearch();
/** The reason after changing a copy of the sample, or undefined when it stays valid. */
const reason = (change: (c: ResearchContent) => unknown) => {
  const c = clone(base);
  change(c);
  return researchInvalidReason(c);
};
const nodeHash = (value: unknown) =>
  createHash('sha256').update(canonicalJson(value), 'utf8').digest();

describe('the ends of a scale and of a number range', () => {
  const draft = (change: Partial<Question>) =>
    reason((c) => {
      const question: Question = {
        id: 'q',
        lineageId: 'new',
        text: '',
        required: false,
        hypothesisIds: [],
        type: 'text',
        ...change,
      };
      c.questionSets.push({ id: 'new', label: '', state: 'draft', questions: [question] });
    });
  const steps = '質問票 new: 質問 q の尺度は2段階以上11段階以下にしてください';
  it.each([
    [0, 1, undefined],
    [0, 10, undefined],
    [1, 1, steps],
    [0, 11, steps],
    [5, 1, steps],
  ])('scale %i to %i', (min, max, expected) => {
    expect(draft({ type: 'scale', scale: { min, max } })).toBe(expected);
  });
  it('a number range may be open or a single value, never reversed', () => {
    expect(draft({ type: 'number', range: { min: 3 } })).toBeUndefined();
    expect(draft({ type: 'number', range: { min: 3, max: 3 } })).toBeUndefined();
    expect(draft({ type: 'number', range: { min: 4, max: 3 } })).toBe(
      '質問票 new: 質問 q の数値の範囲が逆です',
    );
  });
});

describe('certified IDs (K2)', () => {
  it('has fixed values: changing them is a schema change', () => {
    expect(
      certifiedId.interview({ key: 'IV-1', participantId: 'P01', questionSetId: undefined }),
    ).toBe('iv.GnpfdWmAx5Xbbub-GHDTnw');
    expect(
      certifiedId.response({
        key: 'R-1',
        participantId: 'P01',
        questionSetId: 'qs.a',
        answers: [
          { questionId: 'Q1', value: '日本語' },
          { questionId: 'Q2', missing: 'skipped' },
        ],
      }),
    ).toBe('rs.HtnOzcTFqRZShM8i-CmB9A');
    expect(
      certifiedId.evidence({
        source: {
          kind: 'segment',
          transcriptId: 'tr.a',
          segmentId: 's1',
          start: 0,
          end: 2,
          quote: '入力',
        },
      }),
    ).toBe('ev.mPlMVFhDlYagTihA6-2-jA');
    expect(
      certifiedId.transcript({
        interviewId: 'iv.a',
        segments: [{ id: 's1', speaker: 'participant', label: '', text: '入力' }],
      }),
    ).toBe('tr.uVL2xNdXpjrH8E1eLWaFOQ');
    expect(
      certifiedId.questionSet({
        questions: [
          {
            id: 'Q1',
            lineageId: 'L1',
            text: '問い',
            required: false,
            hypothesisIds: [],
            type: 'text',
          },
        ],
      }),
    ).toBe('qs.SH2QeBP-RGf5JhWenCmTeQ');
  });
  it('agrees with an independent SHA-256 of the documented input', () => {
    const [r, i, e] = [base.responses[0]!, base.interviews[0]!, base.evidence[0]!];
    const id = (kind: string, values: object) =>
      `${kind}.${nodeHash({ kind, ...values })
        .subarray(0, 16)
        .toString('base64url')}`;
    expect(r.id).toBe(
      id('rs', {
        key: r.key,
        participantId: r.participantId,
        questionSetId: r.questionSetId,
        answers: r.answers,
      }),
    );
    expect(i.id).toBe(
      id('iv', { key: i.key, participantId: i.participantId, questionSetId: i.questionSetId }),
    );
    expect(e.id).toBe(id('ev', { source: e.source }));
    const set = base.questionSets[0]!;
    expect(set.id).toBe(id('qs', { state: 'published', questions: set.questions }));
    for (const text of ['', 'a', 'ab', 'abc', '日本語'])
      expect(contentHash(text)).toBe(nodeHash(text).toString('base64url'));
  });
  it.each([
    ['response answer', (c: ResearchContent) => (c.responses[0]!.answers[0]!.value = 5)],
    ['response key', (c: ResearchContent) => (c.responses[0]!.key = 'other')],
    ['question text', (c: ResearchContent) => (c.questionSets[0]!.questions[0]!.text = '別')],
    ['segment text', (c: ResearchContent) => (c.transcripts[0]!.segments[0]!.text = '別')],
    ['interview participant', (c: ResearchContent) => (c.interviews[0]!.participantId = 'P05')],
    ['evidence quote', (c: ResearchContent) => (c.evidence[0]!.source.quote = '別')],
    ['evidence anchor', (c: ResearchContent) => (c.evidence[0]!.anchor = c.evidence[1]!.id)],
  ])('refuses a changed %s on every validation', (_, change) => {
    const c = clone(base);
    expect(researchProblem(c)).toBeUndefined();
    change(c); // a nested mutation of an already validated object
    expect(researchProblem(c)?.reason).toBe('IDが内容と一致しません');
    expect(researchProblem(JSON.parse(JSON.stringify(c)))?.reason).toBe('IDが内容と一致しません');
  });
  it('lets the declared free values change', () => {
    expect(
      reason((c) => {
        c.questionSets[0]!.label = '別名';
        c.interviews[0]!.title = '別名';
        c.evidence[0]!.note = 'メモ';
        c.evidence[0]!.codeIds = [];
        c.participants[0]!.pseudonym = '別名';
      }),
    ).toBeUndefined();
  });
  it('refuses a free ID in the certified form and a certified collection with a free ID', () => {
    expect(reason((c) => (c.codes[0]!.id = 'co.de'))).toContain('IDが内容と一致しません');
    expect(reason((c) => (c.interviews[0]!.id = 'free'))).toContain('IDが内容と一致しません');
  });
});

describe('content rules (K1)', () => {
  it('has one definition behind the guard, the assertion and the message', () => {
    for (const [content, valid] of [
      [base, true],
      [emptyResearchContent(), true],
      [{ ...base, schemaVersion: 2 }, false],
      [{ ...base, extra: 1 }, false],
      [null, false],
      [{ ...base, codes: [{ id: 'C1' }] }, false],
    ] as const) {
      expect(isResearchContent(content)).toBe(valid);
      expect(researchInvalidReason(content) === undefined).toBe(valid);
      if (valid) expect(() => assertResearchContent(content)).not.toThrow();
      else expect(() => assertResearchContent(content)).toThrow(researchInvalidReason(content));
    }
  });
  type Case = [name: string, change: (c: ResearchContent) => unknown, reason: string];
  const cases: Case[] = [
    ['unknown field', (c) => Object.assign(c.themes[0]!, { color: 'red' }), '未知の項目 color'],
    [
      'missing field',
      (c) => delete (c.themes[0] as { label?: string }).label,
      'label がありません',
    ],
    ['stored null', (c) => Object.assign(c.findings[0]!, { confirmed: null }), 'confirmed'],
    ['bad ID', (c) => (c.codes[0]!.id = '-x'), 'IDの形式'],
    ['duplicate ID across collections', (c) => (c.codes[2]!.id = 'T1'), 'IDが重複'],
    ['nested duplicate ID', (c) => (c.actions[0]!.measures[0]!.id = 'CL1'), 'IDが重複'],
    ['reserved attribute', (c) => (c.study.attributes[0]!.key = 'pseudonym'), '使えません'],
    ['attribute not defined', (c) => (c.participants[0]!.attributes.age = '30'), '属性 age'],
    ['empty attribute', (c) => (c.participants[0]!.attributes.role = ''), '空です'],
    ['long text', (c) => (c.study.purpose = 'x'.repeat(4001)), '4,000文字以下'],
    [
      'two filters on one attribute',
      (c) =>
        (c.namedViews[0]!.filters = [
          { attribute: 'role', values: ['申請者'] },
          { attribute: 'role', values: ['承認者'] },
        ]),
      '同じ属性の条件が2つ',
    ],
    [
      'two criteria on one attribute',
      (c) => c.personas[0]!.criteria.push({ attribute: 'role', values: ['承認者'] }),
      '同じ属性の条件が2つ',
    ],
    ['filter without values', (c) => (c.personas[0]!.criteria[0]!.values = []), '1件以上'],
    [
      'duplicate placement',
      (c) => (c.placements[4]!.evidenceId = c.placements[0]!.evidenceId),
      '既にテーマ T1',
    ],
    [
      'evidence on both sides',
      (c) => c.findings[1]!.counterIds.push(...c.findings[1]!.supportIds),
      '支持と反証の両方',
    ],
    [
      'countered support without qualification',
      (c) => (c.findings[1]!.qualification = ' '),
      '限定条件が必要',
    ],
    ['entry on another stage', (c) => (c.journeys[0]!.entries[0]!.stageId = 'ST9'), 'ステージ ST9'],
    ['emotion on another lane', (c) => (c.journeys[0]!.entries[0]!.emotion = 1), '感情の値'],
    ['emotion missing', (c) => delete c.journeys[0]!.entries[3]!.emotion, '感情の値'],
    [
      'observation without evidence',
      (c) => (c.journeys[0]!.entries[0]!.evidenceIds = []),
      '根拠が1件以上',
    ],
    ['inference without a reason', (c) => (c.journeys[0]!.entries[3]!.note = ''), '推定の理由'],
    [
      'theme on an unknown lineage',
      (c) => c.themes[0]!.questionLineageIds.push('none'),
      '質問の系統 none',
    ],
    ['exclusion of an absent answer', (c) => (c.exclusions[0]!.questionId = 'Q01'), '除外する回答'],
    ['second exclusion', (c) => c.exclusions.push({ ...c.exclusions[0]!, id: 'X2' }), '既に除外'],
    [
      'exclusion of quoted answer',
      (c) =>
        c.exclusions.push({
          id: 'X2',
          responseId: c.responses[4]!.id,
          questionId: 'Q03',
          reason: 'r',
        }),
      '除外された回答は根拠にできません',
    ],
    [
      'view crossed by itself',
      (c) => (c.namedViews[1]!.crossBy = { lineageId: 'Q02-line' }),
      '別の質問',
    ],
    [
      'view crossed by text',
      (c) => (c.namedViews[1]!.crossBy = { lineageId: 'Q03-line' }),
      '単一選択か尺度',
    ],
    ['number crossed', (c) => (c.namedViews[1]!.lineageId = 'Q06-line'), 'クロス集計できません'],
    ['view without versions', (c) => (c.namedViews[0]!.questionSetIds = []), '1件以上'],
    ['rating out of range', (c) => (c.actions[0]!.impact = 6 as 5), 'impact'],
    ['number beyond the limit', (c) => (c.actions[0]!.measures[0]!.target = 1.1e12), '10^12'],
    ['infinite number', (c) => (c.actions[0]!.measures[0]!.target = Infinity), '数値'],
  ];
  it.each(cases)('refuses %s', (_, change, expected) => {
    expect(reason(change)).toContain(expected);
  });

  it('refuses a quote that starts or ends inside a character', () => {
    const at = (start: number, end: number) =>
      reason((c) => {
        const { transcripts, evidence } = c;
        const transcript = transcripts[0]!;
        const segment = transcript.segments.find((s) => s.speaker === 'participant')!;
        segment.text = '良い😀です';
        transcript.id = certifiedId.transcript(transcript);
        c.evidence = [evidence[0]!];
        c.placements = [];
        c.findings = [];
        c.journeys = [];
        c.personas = [];
        c.actions = [];
        const e = c.evidence[0]!;
        const quote = segment.text.slice(start, end);
        e.source = {
          kind: 'segment',
          transcriptId: transcript.id,
          segmentId: segment.id,
          start,
          end,
          quote,
        };
        delete e.anchor;
        e.id = certifiedId.evidence(e);
      });
    expect(at(2, 4)).toBeUndefined();
    expect(at(3, 5)).toContain('文字の途中');
    expect(at(0, 3)).toContain('文字の途中');
  });
  it('accepts a content at each limit and refuses one more', () => {
    const codes = (count: number) =>
      reason((c) => {
        const more = count - c.codes.length;
        for (let i = 0; i < more; i++) c.codes.push({ id: `K${i}`, label: 'x' });
      });
    expect(codes(researchLimits.collections.codes)).toBeUndefined();
    expect(codes(researchLimits.collections.codes + 1)).toContain('500');

    // Three bytes a character: the size is measured in UTF-8, not in characters.
    const people = (count: number) =>
      reason((c) => {
        for (let i = 0; i < count; i++)
          c.participants.push({ id: `Z${i}`, pseudonym: 'あ'.repeat(4000), attributes: {} });
      });
    expect(people(1000)).toBeUndefined();
    expect(people(1500)).toContain('16');

    const segments = (extra: number) =>
      reason((c) => {
        const held = c.transcripts.reduce((n, t) => n + t.segments.length, 0);
        let left = researchLimits.allSegments - held + extra;
        for (let i = 0; left > 0; i++) {
          const value = { key: `L${i}`, participantId: 'P01', questionSetId: undefined };
          const interview = { ...value, id: certifiedId.interview(value), title: '' };
          const count = Math.min(left, researchLimits.segments);
          left -= count;
          const transcript = {
            interviewId: interview.id,
            segments: Array.from({ length: count }, (_, s) => ({
              id: `s${s}`,
              speaker: 'interviewer' as const,
              label: '',
              text: '',
            })),
          };
          c.interviews.push(interview);
          c.transcripts.push({ ...transcript, id: certifiedId.transcript(transcript) });
        }
      });
    expect(segments(0)).toBeUndefined();
    expect(segments(1)).toContain('100,000');

    const answers = (extra: number) => {
      const c = emptyResearchContent('回答の上限');
      const set = {
        label: '',
        state: 'published' as const,
        questions: Array.from({ length: researchLimits.questions }, (_, i) => ({
          id: `Q${i}`,
          lineageId: `L${i}`,
          text: '問い',
          required: false,
          hypothesisIds: [],
          type: 'text' as const,
        })),
      };
      const questionSetId = certifiedId.questionSet(set);
      c.questionSets.push({ ...set, id: questionSetId });
      let left = researchLimits.answers + extra;
      for (let i = 0; left > 0; i++) {
        c.participants.push({ id: `P${i}`, pseudonym: '', attributes: {} });
        const response = {
          key: `R${i}`,
          participantId: `P${i}`,
          questionSetId,
          answers: set.questions
            .slice(0, left)
            .map((q) => ({ questionId: q.id, missing: 'skipped' as const })),
        };
        left -= response.answers.length;
        c.responses.push({ ...response, id: certifiedId.response(response) });
      }
      return researchInvalidReason(c);
    };
    expect(answers(0)).toBeUndefined();
    expect(answers(1)).toContain('200,000');
  }, 30_000);

  it('refuses a missing target in every reference column', () => {
    const c = clone(base);
    // Give the columns that the sample leaves empty a value to break.
    const draft: QuestionSet = {
      ...clone(c.questionSets[0]!),
      id: 'draft',
      state: 'draft',
      supersedesId: c.questionSets[0]!.id,
    };
    c.questionSets.push(draft);
    c.namedViews.push({ ...c.namedViews[1]!, id: 'V3', crossBy: { lineageId: 'Q01-line' } });
    c.namedViews[0]!.filters = [{ attribute: 'role', values: ['申請者'] }];
    expect(researchInvalidReason(c)).toBeUndefined();
    const used = referenceColumns.map((column) => {
      const at = c[column.from].findIndex((item) => columnIds(column, item).length > 0);
      expect(at, `${column.from}.${column.field}`).toBeGreaterThanOrEqual(0);
      const broken = clone(c);
      let changed = false;
      (broken[column.from] as unknown[])[at] = column.map(broken[column.from][at]!, (id) => {
        if (changed) return id;
        changed = true;
        return 'missing-target';
      });
      expect(isResearchContent(broken), `${column.from}.${column.field}`).toBe(false);
      return column.from;
    });
    // Every collection with outgoing references is covered.
    expect(new Set(used)).toEqual(new Set(researchCollections.filter((key) => key !== 'codes')));
  });
});

describe('questionnaire lineage (§5.5)', () => {
  const next = (change: (q: Question, all: Question[]) => void, at = 0) => {
    const c = clone(base);
    const set = clone(c.questionSets[0]!);
    c.questionSets.push({ ...set, id: 'draft', state: 'draft', supersedesId: set.id });
    change(c.questionSets[1]!.questions[at]!, c.questionSets[1]!.questions);
    return researchInvalidReason(c);
  };
  it('needs the same structure', () => {
    expect(next(() => undefined)).toBeUndefined();
    expect(next((q) => (q.scale!.max = 7))).toContain('同じ系統にできません');
    expect(next((q) => q.options!.push({ id: 'new', label: '新' }), 1)).toContain('同じ系統');
    expect(next((q) => (q.range!.unit = '回'), 5)).toContain('同じ系統');
    expect(next((q) => q.options!.reverse(), 1)).toBeUndefined();
  });
  it('needs a confirmation for other wording, and never accepts a swap', () => {
    expect(next((q) => (q.text = '申請業務は使いにくいですか'))).toContain('文言が違います');
    expect(
      next((q) => {
        q.scale = { min: 1, max: 5, minLabel: '非常に満足', maxLabel: '非常に不満' };
      }),
    ).toContain('入れ替わって');
    expect(
      next((q) => {
        const [a, b] = q.options!;
        [a!.label, b!.label] = [b!.label, a!.label];
      }, 1),
    ).toContain('入れ替わって');
  });
  it('allows a confirmation only where the wording differs from an earlier version', () => {
    const hash = contentHash('x');
    expect(next((q) => (q.sameMeaning = hash))).toContain('文言が同じ');
    expect(
      next((q) => {
        q.lineageId = 'new-line';
        q.sameMeaning = hash;
      }),
    ).toContain('前の版がない');
    expect(
      next((q) => {
        q.text = '別の文言';
        q.sameMeaning = hash;
      }),
    ).toContain('確認の後に文言が変わって');
  });
  it('keeps a lineage inside one chain of versions', () => {
    const c = clone(base);
    c.questionSets.push({
      ...clone(c.questionSets[0]!),
      id: 'other',
      state: 'draft',
      supersedesId: undefined,
    });
    expect(researchInvalidReason(c)).toContain('別の質問票で使われています');
  });
  it('has at most one successor, which replaces a published version', () => {
    const c = clone(base);
    const draft = { ...clone(c.questionSets[0]!), state: 'draft' as const };
    c.questionSets.push({ ...draft, id: 'd1', supersedesId: c.questionSets[0]!.id });
    const second = clone(c);
    second.questionSets.push({ ...draft, id: 'd2', supersedesId: c.questionSets[0]!.id });
    expect(researchInvalidReason(second)).toContain('置き換える版が既に');
    c.questionSets.push({ ...draft, id: 'd2', supersedesId: 'd1' });
    expect(researchInvalidReason(c)).toContain('確定版にしてください');
  });
});
