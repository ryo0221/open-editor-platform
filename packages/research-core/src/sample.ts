import { findingBasis } from './findings';
import { certifiedId } from './identity';
import { emptyResearchContent } from './model';
import type {
  Answer,
  Evidence,
  Interview,
  Question,
  QuestionSet,
  ResearchContent,
  Response,
  Segment,
  Transcript,
} from './model';
import { assertResearchContent } from './schema';

// Synthetic data for the Playground, the independent Host and tests. No real person is described.

const certify = <T extends object>(item: T, id: (item: T) => string): T & { id: string } => ({
  ...item,
  id: id(item),
});
const question = (value: Partial<Question> & Pick<Question, 'id' | 'text' | 'type'>): Question => ({
  lineageId: `${value.id}-line`,
  required: false,
  hypothesisIds: [],
  ...value,
});

const publishedSet = (): QuestionSet => {
  const set: Omit<QuestionSet, 'id'> = {
    label: '申請業務の質問票 v1',
    state: 'published',
    questions: [
      question({
        id: 'Q01',
        text: '申請業務の使いやすさを評価してください',
        type: 'scale',
        required: true,
        hypothesisIds: ['H1'],
        scale: { min: 1, max: 5, minLabel: '非常に不満', maxLabel: '非常に満足' },
      }),
      question({
        id: 'Q02',
        text: '困ることがある場面をすべて選んでください',
        type: 'multi',
        hypothesisIds: ['H1', 'H2'],
        options: [
          { id: 'input', label: '内容の入力' },
          { id: 'approval', label: '承認待ち' },
          { id: 'notice', label: '通知の確認' },
        ],
      }),
      question({
        id: 'Q03',
        text: '申請業務で困難な点は何ですか？',
        type: 'text',
        required: true,
        hypothesisIds: ['H1', 'H2'],
      }),
      question({ id: 'Q04', text: 'どのような改善を希望しますか？', type: 'text' }),
      question({
        id: 'Q05',
        text: '申請業務を行う頻度を選んでください',
        type: 'single',
        options: [
          { id: 'daily', label: 'ほぼ毎日' },
          { id: 'weekly', label: '週に数回' },
          { id: 'monthly', label: '月に数回' },
        ],
      }),
      question({
        id: 'Q06',
        text: '1か月の申請件数を入力してください',
        type: 'number',
        range: { min: 0, unit: '件' },
      }),
    ],
  };
  return certify(set, (s) => certifiedId.questionSet(s));
};

type Row = [
  satisfaction: number | 'skipped' | null,
  scenes: string[],
  difficulty: string | 'skipped' | null,
  frequency: string,
  monthly: number,
];
/** Q01: 10 valid of 12 (1 skipped, 1 without a record), distribution 1/3/2/3/1, mean 3.0. */
const answers: Row[] = [
  [1, ['input', 'approval'], '同じ内容を何度も入力する', 'daily', 42],
  [2, ['approval'], '承認がどこで止まったか分からない', 'weekly', 12],
  [2, ['approval', 'notice'], '通知が多く重要なものを見落とす', 'weekly', 9],
  [4, ['input'], 'skipped', 'daily', 30],
  [2, ['input', 'notice'], '入力した内容が次の画面に引き継がれず、もう一度書く', 'daily', 38],
  [3, ['input', 'approval', 'notice'], null, 'monthly', 3],
  [3, ['notice'], '特にない', 'monthly', 2],
  [4, ['approval'], '上長が不在のとき進み具合が見えない', 'weekly', 8],
  [4, ['input'], 'skipped', 'monthly', 4],
  [5, ['notice'], '困っていない', 'monthly', 1],
  ['skipped', ['input', 'approval'], '添付の付け直しが多い', 'weekly', 11],
  [null, ['approval'], 'skipped', 'monthly', 400],
];
const pad = (n: number) => String(n).padStart(2, '0');

function segments(lines: [seconds: number, speaker: 'I' | string, text: string][]): Segment[] {
  return lines.map(([seconds, speaker, text], i) => ({
    id: `s${i + 1}`,
    speaker: speaker === 'I' ? 'interviewer' : 'participant',
    label: speaker === 'I' ? 'インタビュアー' : speaker,
    startMs: seconds * 1000,
    text,
  }));
}
const spoken: [participant: string, first: string, second: string][] = [
  [
    'P01',
    '申請のたびに、同じ内容を何度も入力するのが負担です。',
    '前回の申請を写して使えると助かります。',
  ],
  [
    'P02',
    '出したあと、承認がどこで止まったか分からないことがあります。',
    '今どの人のところにあるかを見たいです。',
  ],
  [
    'P03',
    '通知が多く重要なものを見落とすことがあります。',
    '自分が対応するものだけ知らせてほしいです。',
  ],
  ['P04', '一覧を開けば、承認状況は確認できています。', '今のままで大きな不満はありません。'],
];

function quoteOf(transcript: Transcript, segmentId: string, quote: string): Evidence['source'] {
  const start = transcript.segments.find((s) => s.id === segmentId)!.text.indexOf(quote);
  return {
    kind: 'segment',
    transcriptId: transcript.id,
    segmentId,
    start,
    end: start + quote.length,
    quote,
  };
}
const evidence = (source: Evidence['source'], codeIds: string[], note = ''): Evidence =>
  certify({ source, codeIds, note }, (e) => certifiedId.evidence(e));

/** A small complete study: every view has something to show, and every reference resolves. */
export function sampleResearch(): ResearchContent {
  const set = publishedSet();
  const participants = answers.map((_, i) => ({
    id: `P${pad(i + 1)}`,
    pseudonym: `参加者 P${pad(i + 1)}`,
    attributes: {
      ...(i === 11 ? {} : { department: ['営業', '開発', '管理'][i % 3]! }),
      role: i % 4 === 3 ? '承認者' : '申請者',
    },
  }));
  const responses = answers.map(
    ([satisfaction, scenes, difficulty, frequency, monthly], i): Response => {
      const list: Answer[] = [];
      if (typeof satisfaction === 'number') list.push({ questionId: 'Q01', value: satisfaction });
      else if (satisfaction) list.push({ questionId: 'Q01', missing: satisfaction });
      list.push({ questionId: 'Q02', value: scenes });
      if (difficulty === 'skipped') list.push({ questionId: 'Q03', missing: 'skipped' });
      else if (difficulty) list.push({ questionId: 'Q03', value: difficulty });
      list.push(
        i % 3
          ? { questionId: 'Q04', missing: i % 3 === 1 ? 'not-applicable' : 'unknown' }
          : { questionId: 'Q04', value: '入力した内容を次の申請でも使えるようにしてほしい' },
        { questionId: 'Q05', value: frequency },
        { questionId: 'Q06', value: monthly },
      );
      return certify(
        {
          key: `R-${pad(i + 1)}`,
          participantId: `P${pad(i + 1)}`,
          questionSetId: set.id,
          answers: list,
        },
        (r) => certifiedId.response(r),
      );
    },
  );
  const interviews = spoken.map(
    ([participantId]): Interview =>
      certify(
        {
          key: `IV-${participantId}`,
          participantId,
          questionSetId: set.id,
          title: `${participantId} 聞き取り`,
        },
        (i) => certifiedId.interview(i),
      ),
  );
  const transcript = (value: Omit<Transcript, 'id'>): Transcript =>
    certify(value, (t) => certifiedId.transcript(t));
  const lines = ([participant, first, second]: (typeof spoken)[number]) =>
    segments([
      [0, 'I', '申請業務で困難な点は何ですか？'],
      [14, participant, first],
      [30, 'I', '改善を希望する点を教えてください。'],
      [42, participant, second],
    ]);
  const transcripts = spoken.map((row, i) =>
    transcript({ interviewId: interviews[i]!.id, segments: lines(row) }),
  );
  const corrected = transcript({
    interviewId: interviews[1]!.id,
    supersedesId: transcripts[1]!.id,
    segments: [
      ...lines(spoken[1]!),
      {
        id: 's5',
        speaker: 'participant',
        label: 'P02',
        startMs: 55_000,
        text: '急ぎのときは電話で聞いています。',
      },
    ],
  });
  const e1 = evidence(
    quoteOf(transcripts[0]!, 's2', '同じ内容を何度も入力する'),
    ['C1'],
    '申請のたびに起きる',
  );
  const e2 = evidence(quoteOf(transcripts[1]!, 's2', '承認がどこで止まったか分からない'), ['C2']);
  const e3 = evidence(quoteOf(transcripts[2]!, 's2', '通知が多く重要なものを見落とす'), ['C3']);
  const e4 = evidence(quoteOf(transcripts[3]!, 's2', '承認状況は確認できています'), ['C2']);
  const answerText = answers[4]![2]!;
  const e5 = evidence(
    {
      kind: 'answer',
      responseId: responses[4]!.id,
      questionId: 'Q03',
      start: 0,
      end: answerText.length,
      quote: answerText,
    },
    ['C1'],
  );
  const e6 = evidence(quoteOf(transcripts[2]!, 's4', '自分が対応するものだけ知らせてほしい'), []);
  const content: ResearchContent = {
    ...emptyResearchContent('申請業務の使いやすさ'),
    study: {
      title: '申請業務の使いやすさ',
      purpose: '申請から承認までのつまずきを見つけ、次に試す改善を決める。',
      hypotheses: [
        { id: 'H1', text: '入力の繰り返しが満足度を下げている' },
        { id: 'H2', text: '承認の進み具合が見えないことが不安につながっている' },
      ],
      attributes: [
        { key: 'department', label: '部署' },
        { key: 'role', label: '役割' },
      ],
    },
    questionSets: [set],
    participants,
    responses,
    exclusions: [
      {
        id: 'X1',
        responseId: responses[11]!.id,
        questionId: 'Q06',
        reason: '年間の件数を入力したと本人に確認した',
      },
    ],
    interviews,
    transcripts: [...transcripts, corrected],
    evidence: [e1, e2, e3, e4, e5, e6],
    codes: [
      { id: 'C1', label: '再入力' },
      { id: 'C2', label: '承認の状況' },
      { id: 'C3', label: '通知の量' },
    ],
    themes: [
      { id: 'T1', label: '入力の重複', questionLineageIds: ['Q03-line'] },
      { id: 'T2', label: '進捗の把握', questionLineageIds: ['Q03-line'] },
      { id: 'T3', label: '通知の負担', questionLineageIds: ['Q02-line', 'Q03-line'] },
    ],
    placements: [
      { id: 'PL1', evidenceId: e1.id, themeId: 'T1', stance: 'supports' },
      { id: 'PL2', evidenceId: e2.id, themeId: 'T2', stance: 'supports' },
      { id: 'PL3', evidenceId: e3.id, themeId: 'T3', stance: 'supports' },
      { id: 'PL4', evidenceId: e4.id, themeId: 'T2', stance: 'counters' },
      { id: 'PL5', evidenceId: e5.id, themeId: 'T1', stance: 'supports' },
    ],
    findings: [
      {
        id: 'F1',
        statement: '同じ内容の再入力が、申請する人の負担になっている。',
        qualification: '',
        themeIds: ['T1'],
        supportIds: [e1.id, e5.id],
        counterIds: [],
        viewIds: ['V1'],
        claim: 'supported',
      },
      {
        id: 'F2',
        statement: '承認の進み具合が見えにくいと感じる人がいる。',
        qualification: '一覧を使って確認できている人もいる。',
        themeIds: ['T2'],
        supportIds: [e2.id],
        counterIds: [e4.id],
        viewIds: [],
        claim: 'supported',
      },
      {
        id: 'F3',
        statement: '通知の量が、対応すべきものの見落としにつながる。',
        qualification: '',
        themeIds: ['T3'],
        supportIds: [e3.id],
        counterIds: [],
        viewIds: ['V2'],
        claim: 'hypothesis',
      },
    ],
    journeys: [
      {
        id: 'J1',
        label: '申請業務のジャーニー',
        personaId: 'PS1',
        stages: [
          { id: 'ST1', label: '入力' },
          { id: 'ST2', label: '承認待ち' },
          { id: 'ST3', label: '結果確認' },
        ],
        entries: [
          {
            id: 'JE1',
            stageId: 'ST1',
            lane: 'action',
            text: '申請内容を入力する',
            note: '',
            basis: 'self-reported',
            evidenceIds: [e1.id],
          },
          {
            id: 'JE2',
            stageId: 'ST2',
            lane: 'action',
            text: '承認を待つ',
            note: '',
            basis: 'self-reported',
            evidenceIds: [e2.id],
          },
          {
            id: 'JE3',
            stageId: 'ST3',
            lane: 'touchpoint',
            text: '通知',
            note: '',
            basis: 'self-reported',
            evidenceIds: [e3.id],
          },
          {
            id: 'JE4',
            stageId: 'ST2',
            lane: 'emotion',
            text: '止まっていないか不安',
            note: '進み具合が分からないという発言からの推定',
            emotion: -1,
            basis: 'inferred',
            evidenceIds: [e2.id],
          },
          {
            id: 'JE5',
            stageId: 'ST1',
            lane: 'pain',
            text: '同じ内容を入力し直す',
            note: '',
            basis: 'self-reported',
            evidenceIds: [e1.id, e5.id],
          },
          {
            id: 'JE6',
            stageId: 'ST2',
            lane: 'pain',
            text: '承認の進捗が不明',
            note: '確認できている人もいる',
            basis: 'self-reported',
            evidenceIds: [e2.id, e4.id],
          },
          {
            id: 'JE7',
            stageId: 'ST1',
            lane: 'opportunity',
            text: '前回の入力を再利用する',
            note: '再入力の負担から考えた改善の案',
            basis: 'inferred',
            evidenceIds: [],
          },
        ],
      },
    ],
    personas: [
      {
        id: 'PS1',
        name: '申請業務の利用者',
        criteria: [{ attribute: 'role', values: ['申請者'] }],
        claims: [
          {
            id: 'CL1',
            kind: 'goal',
            text: '申請を手戻りなく完了したい',
            evidenceIds: [e1.id],
          },
          {
            id: 'CL2',
            kind: 'behavior',
            text: '通知を見て対応するものを探す',
            evidenceIds: [e3.id],
          },
          {
            id: 'CL3',
            kind: 'need',
            text: '自分が対応するものをすぐ知りたい',
            evidenceIds: [e6.id],
          },
          {
            id: 'CL4',
            kind: 'pain',
            text: '承認がどこで止まっているか分からない',
            evidenceIds: [e2.id],
          },
          {
            id: 'CL5',
            kind: 'counterexample',
            text: '承認状況を確認できている人もいる',
            evidenceIds: [e4.id],
          },
        ],
        limitations: '聞き取りは4名で、すべて同じ会社の人。',
      },
    ],
    actions: [
      {
        id: 'A1',
        title: '入力の再利用',
        findingIds: ['F1'],
        impact: 4,
        effort: 2,
        confidence: 'medium',
        rationale: '再入力は支持する根拠が2件あり、小さく試せる。',
        state: 'testing',
        measures: [
          {
            id: 'M1',
            name: '1件あたりの重複入力',
            unit: '回',
            baseline: { value: 3, basis: 'estimated' },
            target: 1,
          },
        ],
      },
      {
        id: 'A2',
        title: '進捗の可視化',
        findingIds: ['F2'],
        impact: 3,
        effort: 4,
        confidence: 'low',
        rationale: '反証もあるため、先に対象の人を絞る。',
        state: 'idea',
        measures: [],
      },
      {
        id: 'A3',
        title: '通知の設定',
        findingIds: ['F3'],
        impact: 2,
        effort: 3,
        confidence: 'low',
        rationale: '',
        state: 'idea',
        measures: [],
      },
      {
        id: 'A4',
        title: '承認者の代理設定',
        findingIds: ['F2'],
        confidence: 'unknown',
        rationale: '工数を確認してから評価する。',
        state: 'idea',
        measures: [],
      },
    ],
    namedViews: [
      {
        id: 'V1',
        label: '満足度の分布',
        lineageId: 'Q01-line',
        questionSetIds: [set.id],
        filters: [],
        base: 'valid',
      },
      {
        id: 'V2',
        label: '部署別の困る場面',
        lineageId: 'Q02-line',
        questionSetIds: [set.id],
        filters: [],
        crossBy: { attribute: 'department' },
        base: 'target',
      },
    ],
  };
  const first = content.findings[0]!;
  first.confirmed = findingBasis(content, first);
  assertResearchContent(content);
  return content;
}

/** Another study with the same published questionnaires, to import exported CSV files into. */
export function sameQuestionnaires(content: ResearchContent): ResearchContent {
  return {
    ...emptyResearchContent(`${content.study.title}（別の調査）`),
    study: structuredClone(content.study),
    questionSets: structuredClone(content.questionSets.filter((s) => s.state === 'published')),
  };
}
