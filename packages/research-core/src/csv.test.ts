import { parseCsvText } from '@editor-platform/structured-data/model';
import { describe, expect, it } from 'vitest';
import {
  actionsCsv,
  aggregate,
  aggregateCsv,
  parseParticipantsCsv,
  parseResponsesCsv,
  parseTranscript,
  participantsCsv,
  prepareResearchEdit,
  responsesCsv,
} from './index';
import type { ResearchContent, ResearchEdit } from './index';
import { sameQuestionnaires, sampleResearch } from './sample';

const base = sampleResearch();
const setId = base.questionSets[0]!.id;
const other = sameQuestionnaires(base);
const apply = (content: ResearchContent, edits: ResearchEdit[]) =>
  prepareResearchEdit(content, edits).after;
const people = apply(other, parseParticipantsCsv(other, participantsCsv(base)));
const header =
  'response_key,participant_id,question_set_id,question_id,value,missing,excluded_reason';
const rows = (...lines: string[]) =>
  [header, ...lines.map((line) => line.replace('$S', setId))].join('\r\n');

describe('round trip into another study with the same questionnaires', () => {
  it('keeps participants, response IDs and exclusions', () => {
    expect(people.participants).toEqual(base.participants);
    const content = apply(people, parseResponsesCsv(people, responsesCsv(base)));
    expect(content.responses).toEqual(base.responses);
    expect(content.exclusions.map(({ id: _, ...e }) => e)).toEqual(
      base.exclusions.map(({ id: _, ...e }) => e),
    );
    // The same file again is refused, whatever the order of its rows.
    const [head, ...lines] = responsesCsv(base).trimEnd().split('\r\n');
    expect(() => parseResponsesCsv(content, [head, ...lines.reverse()].join('\r\n'))).toThrow(
      '既にあります',
    );
    const reversed = apply(people, parseResponsesCsv(people, [head, ...lines].join('\r\n')));
    expect(new Set(reversed.responses.map((r) => r.id))).toEqual(
      new Set(base.responses.map((r) => r.id)),
    );
  });
  it('keeps a response without answers', () => {
    const content = apply(people, parseResponsesCsv(people, rows('R-1,P01,$S,,,,')));
    expect(content.responses[0]!.answers).toEqual([]);
    expect(apply(people, parseResponsesCsv(people, responsesCsv(content))).responses).toEqual(
      content.responses,
    );
  });
  it('guards formulas as text and restores them only on request', () => {
    const text = '=1+1, "引用"\n二行目';
    const content = apply(people, [
      {
        type: 'put',
        collection: 'responses',
        item: {
          key: 'R-1',
          participantId: 'P01',
          questionSetId: setId,
          answers: [{ questionId: 'Q03', value: text }],
        },
      },
    ]);
    const csv = responsesCsv(content);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain(`"'=1+1, ""引用""\n二行目"`);
    const restored = apply(people, parseResponsesCsv(people, csv, { decodeFormulaGuard: true }));
    expect(restored.responses).toEqual(content.responses);
    const literal = apply(people, parseResponsesCsv(people, csv));
    expect(literal.responses[0]!.answers[0]!.value).toBe(`'${text}`);
    expect(literal.responses[0]!.id).not.toBe(content.responses[0]!.id);
  });
});

describe('refused imports name the row', () => {
  it.each([
    ['a missing column', 'response_key,participant_id\r\nR,P01', '1行目: 列 question_set_id'],
    ['an unknown column', `${header},x\r\nR,P01,,,,,,`, '未知の列 x'],
    ['a short row', rows('R,P01'), '2行目: 列の数'],
    ['an unknown participant', rows('R,P99,$S,Q01,1,,'), '2行目: 参加者 P99'],
    ['an unknown questionnaire', rows('R,P01,none,Q01,1,,'), 'none がありません'],
    ['an unknown question', rows('R,P01,$S,Q99,1,,'), '質問 Q99'],
    ['neither value nor reason', rows('R,P01,$S,Q01,,,'), 'value か missing'],
    ['both value and reason', rows('R,P01,$S,Q01,1,skipped,'), '同時に書けません'],
    ['an unknown reason', rows('R,P01,$S,Q01,,none,'), 'skipped、not-applicable、unknown'],
    ['blank text', rows('R,P01,$S,Q03,"  ",,'), '空白だけ'],
    ['text for a scale', rows('R,P01,$S,Q01,良い,,'), '数値'],
    ['a hexadecimal number', rows('R,P01,$S,Q06,0x10,,'), '数値'],
    ['a number beyond the limit', rows('R,P01,$S,Q06,1e13,,'), '10^12'],
    [
      'a repeated question',
      rows('R,P01,$S,Q01,1,,', 'R,P01,$S,Q01,2,,'),
      '3行目: 質問 Q01 の回答が2行',
    ],
    ['an unknown choice', rows('R,P01,$S,Q05,yearly,,'), '選択肢 yearly'],
    ['multi without JSON', rows('R,P01,$S,Q02,input,,'), 'JSON配列'],
    ['multi with a repeated choice', rows('R,P01,$S,Q02,"[""input"",""input""]",,'), '重複'],
    ['one key for two people', rows('R,P01,$S,Q01,1,,', 'R,P02,$S,Q01,1,,'), '前の行と違います'],
    [
      'two responses of one person',
      rows('R,P01,$S,Q01,1,,', 'S,P01,$S,Q01,1,,'),
      '3行目: 参加者 P01',
    ],
    ['empty and answered rows', rows('R,P01,$S,,,,', 'R,P01,$S,Q01,1,,'), '混ざって'],
    ['no data', header, 'データがありません'],
    ['an open quote', `${header}\r\n"R`, '引用符'],
  ])('%s', (_, csv, reason) => {
    expect(() => parseResponsesCsv(people, csv)).toThrow(reason);
  });
  it('participants: unknown attributes and known people', () => {
    expect(() => parseParticipantsCsv(other, 'participant_id,pseudonym,age\r\nP1,a,3')).toThrow(
      'age',
    );
    expect(() => parseParticipantsCsv(base, 'participant_id,pseudonym\r\nP01,a')).toThrow('P01');
    expect(() => parseParticipantsCsv(other, 'participant_id,pseudonym\r\nA,a\r\nA,b')).toThrow(
      '3行目',
    );
    const [edit] = parseParticipantsCsv(other, 'participant_id,pseudonym,role\r\nA,a,\r\n\r\n');
    expect(edit).toMatchObject({ item: { attributes: {} } });
  });
  it('a value outside the scale is refused by the same content rules', () => {
    const edits = parseResponsesCsv(people, rows('R,P01,$S,Q01,9,,'));
    expect(() => prepareResearchEdit(people, edits)).toThrow('尺度の範囲');
  });
});

describe('exported results', () => {
  it('writes the same numbers as the aggregate', () => {
    const conditions = base.namedViews[0]!;
    const result = aggregate(base, conditions);
    if (result.status !== 'ok') throw new Error(result.status);
    const table = parseCsvText(aggregateCsv(base, conditions));
    expect(table[0]).toEqual(['条件', 'Q01-line', setId, '[]', 'valid', '']);
    expect(table[1]).toEqual(['件数', '対象 12', '有効 10', '欠損 2', '除外 0', '回答票なし 0']);
    expect(table.slice(3, 8).map((r) => Number(r[1]))).toEqual(result.rows.map((r) => r.count));
    expect(table.at(-1)).toEqual(['3.0', '3.0', '1', '5']);
  });
  it('writes a cross table with exclusions and missing answers for the target base', () => {
    const table = parseCsvText(aggregateCsv(base, base.namedViews[1]!));
    expect(table[2]).toEqual(['行', '内容の入力', '承認待ち', '通知の確認', '除外', '欠損']);
    expect(table).toHaveLength(7);
  });
  it('does not write a result that does not exist', () => {
    expect(() => aggregateCsv(base, { ...base.namedViews[0]!, lineageId: 'none' })).toThrow(
      '質問がありません',
    );
  });
  it('writes one row per measure, unrated actions last', () => {
    const table = parseCsvText(actionsCsv(base));
    expect(table.map((r) => r[0])).toEqual(['action_id', 'A1', 'A2', 'A3', 'A4']);
    expect(table[1]!.slice(7)).toEqual(['M1', '1件あたりの重複入力', '回', '3', 'estimated', '1']);
  });
});

describe('pasted transcripts', () => {
  it('reads times, speakers and continued lines', () => {
    expect(
      parseTranscript(
        '[00:00] インタビュアー: 困難な点は？\n[00:14] P01：同じ内容を\n何度も入力します\n\n[1:02:03] 話者のない行\nInterviewer: はい',
      ),
    ).toEqual([
      {
        id: 's1',
        speaker: 'interviewer',
        label: 'インタビュアー',
        startMs: 0,
        text: '困難な点は？',
      },
      {
        id: 's2',
        speaker: 'participant',
        label: 'P01',
        startMs: 14_000,
        text: '同じ内容を\n何度も入力します',
      },
      { id: 's3', speaker: 'participant', label: '', startMs: 3_723_000, text: '話者のない行' },
      { id: 's4', speaker: 'interviewer', label: 'Interviewer', text: 'はい' },
    ]);
    expect(parseTranscript('最初の行だけ')[0]).toMatchObject({ speaker: 'participant', label: '' });
  });
  it('refuses nothing and too much', () => {
    expect(() => parseTranscript(' \n ')).toThrow('発言がありません');
    expect(() => parseTranscript(`A: ${'x'.repeat(20_001)}`)).toThrow('1行目');
    expect(() => parseTranscript('A: x\n'.repeat(5_001))).toThrow('5001行目');
    expect(() => parseTranscript('[1:75:00] A: x')).toThrow('59以下');
  });
});
