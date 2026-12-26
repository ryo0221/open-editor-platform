/**
 * The words of the design side, in one place (#310): the requirement, the run, the history, the
 * comparison, the decisions and the record file all name a verdict, an origin, a measure or a
 * reason by this table, so one thing has one name on every panel. A code without words of its
 * own is shown by its code, inside a sentence that says what could not be done.
 */
import type {
  ConvergenceJudgement,
  UnsupportedJudgement,
  DesignEvaluation,
  DesignGeneration,
  DesignRecordFileMisfit,
  DesignRecordFileRefusal,
  DesignVerdict,
  MeasureName,
  StopReason,
} from '@editor-platform/simulation-core';

/** A verdict is told by a mark and a word, never by colour alone. */
export const verdictMarks = {
  pass: { mark: '●', label: '適合' },
  fail: { mark: '▲', label: '未達' },
  hold: { mark: '◇', label: '保留' },
  error: { mark: '×', label: '解析失敗' },
  none: { mark: '–', label: '判定なし' },
} as const;
export const verdictMark = (verdict: DesignVerdict) => verdictMarks[verdict ?? 'none'];

/** Where a generation came from. */
export const originLabels: Record<DesignGeneration['origin'], string> = {
  initial: '初期案',
  manual: '手入力',
  'ai-proposal': 'AI の提案',
  'rule-proposal': '規則の提案',
};

/**
 * Where a generation came from, with a replay told apart: a proposal answered from a saved
 * recording (proposer `recorded:<name>`) is not shown as an AI's.
 */
export const generationSourceLabel = (g: Pick<DesignGeneration, 'origin' | 'proposal'>) =>
  g.origin === 'ai-proposal' && g.proposal?.proposer.startsWith('recorded:')
    ? '記録の再生'
    : originLabels[g.origin];

/** A measure by name; the unit is added where the value is shown (`displayMeasure`). */
export const measureLabels: Record<MeasureName, string> = {
  mass: '質量',
  'max-displacement': '最大変位',
  'max-von-mises': '最大ミーゼス応力',
  'yield-safety-factor': '安全率',
};

/** How one evaluation ended. */
export const evaluationStatusLabels: Record<DesignEvaluation['status'], string> = {
  evaluated: '評価済み',
  held: '保留（参考値）',
  'solve-failed': '解析失敗',
  'geometry-rejected': '形状不成立',
  cancelled: '取消',
  'budget-exceeded': '上限到達',
  'host-failed': '実行環境の失敗',
  started: '中断（結果なし）',
};

/** Solved here, or made by hand for an example: said wherever a value is shown. */
export const provenanceLabels: Record<DesignEvaluation['provenance'], string> = {
  solved: '実求解',
  synthetic: '合成',
};

/** Why the design run stopped. */
export const stopLabels: Record<StopReason, string> = {
  'generation-limit': '世代数の上限に達しました。',
  'evaluation-limit': '評価回数の上限に達しました。',
  duplicate: '提案が3回続けて受け付けられませんでした（重複・範囲外・形式違反）。',
  'no-improvement': '検証済みの結果で、2世代続けて改善がありませんでした。',
  'not-verified':
    '結果を確かめられない案が3世代続きました（メッシュの段で値が合わない、または解析できない）。',
  'analysis-unsupported':
    'この解析方式（板のシェル、または結合した複数の物体）は、版2の検証にまだ対応していません。寸法を変えても同じ理由で保留になるため、探索を止めました。応力が未収束という意味ではありません。',
  cancelled: '中止しました。',
  'proposer-unavailable':
    '提案器が使えないか、提案がありませんでした。ほかの提案器には切り替えていません。',
};

/** Why an evaluation has no verdict or no value: the codes the record keeps as `reasons`. */
const resultReasons: Record<string, string> = {
  'not-converged': '2段のメッシュで結果が収束していません',
  convergence: '2段のメッシュで結果が収束していません',
  // #395: how far the stress can be relied on. Kept beside a verified result too.
  'judgement-unsupported':
    '解析方式が未対応です。板のシェルと、結合した複数の物体の解析は、版2の検証（応力の山の細分の確認）にまだ対応していません。応力が未収束という意味ではありません',
  'peak-unknown':
    '応力の山の位置と要素寸法が分からないため、山の周りが細分されたか確かめられません',
  'mesh-too-large': '節点数または要素数の上限を超えたため、次の段を解けませんでした',
  'peak-not-refined':
    '応力の山の周りが2段のメッシュで細分されていません。応力と安全率はメッシュに依存します',
  'peak-moved': '応力の山の位置が2段のメッシュで変わりました。応力と安全率はメッシュに依存します',
  'peak-at-sharp-edge':
    '応力の山が鋭い入隅にあります。メッシュを細かくすると応力が上がり続けることがあります',
  'mesh-quality': 'メッシュの品質が検査を通りません',
  'shape-not-made': '形状を作れませんでした',
  'kernel-failed': '形状を作れませんでした',
  'not-closed': '形状が閉じた立体になっていません',
  'not-single-solid': '形状が1つの立体になっていません',
  'hole-missing': '保護した穴がなくなっています',
  'face-missing': '保護した面がなくなっています',
  'face-ambiguous': '保護した面を1つに決められません',
  'face-unstable': '保護した面が動いています',
};
/**
 * #395: what each version of the convergence judgement covers, shown with the results it judged.
 * A result of version 1 is never shown as a verified result of version 2.
 */
export const judgementWords: Record<ConvergenceJudgement, string> = {
  1: '判定 版1（旧判定）: メッシュの最後の2段の値が許容差に収まるかだけを見ます。応力の山の周りが細分されたかは確かめていません。鋭い入隅のある形状では、検証済みと出た応力と安全率もメッシュに依存します。この記録の合否、推薦、採用は版1によるもので、版2（新判定）で検証済みの結果ではありません。',
  2: '判定 版2: 応力の山の周りを段ごとに細分し、同じ場所で細かくなったメッシュどうしを比べます。細分されなかった結果、山の位置が変わった結果、節点数の上限で段を解けなかった結果は保留になります。',
};
/** #447: said before a run that judgement 2 cannot verify, by the way it will be solved. */
export const unsupportedJudgementWords: Record<UnsupportedJudgement, string> = {
  shell:
    'この解析は板のシェルとして解くため、版2の検証（応力の山の細分の確認）にまだ対応していません。実行すると結果は「解析方式が未対応」の理由で保留になります。版1（旧判定）へ自動では切り替えません。',
  bonded:
    'この解析は結合した複数の物体として解くため、版2の検証（応力の山の細分の確認）にまだ対応していません。実行すると結果は「解析方式が未対応」の理由で保留になります。版1（旧判定）へ自動では切り替えません。',
};
/** The version as a short label beside a status. */
export const judgementLabels: Record<ConvergenceJudgement, string> = {
  1: '判定 版1（旧判定）',
  2: '判定 版2',
};

/** A result's reason in words, with its code kept beside it so the record can be searched. */
export const resultReasonText = (code: string) => {
  // A run's own check writes `kind: detail` (the solver's words, with its numbers): the kind is
  // put in words, and the whole text stays beside it.
  const kind = code.includes(': ') ? code.slice(0, code.indexOf(': ')) : code;
  const words = resultReasons[kind];
  return words ? `${words}（${code}）` : code;
};

const fileRefusals: Record<DesignRecordFileRefusal | DesignRecordFileMisfit, string> = {
  'too-large': 'ファイルが大きすぎます。',
  json: 'JSON として読めません。',
  format: '設計記録のファイルではないか、この版では読めない形式です。',
  record: '設計記録の内容に誤りがあります。',
  hash: '書き出した後に内容が変わっています。',
  'other-analysis': 'ほかの解析、またはほかの解析ケースの設計記録です。',
  'other-cad': 'この解析が読んでいる CAD とは別の CAD の設計記録です。',
  'base-version': '設計記録の基準にした CAD の版が、ここに保存されていません。',
  same: '保存してある設計記録と同じ内容です。書き込みはしていません。',
};
/** Why a design record file was not read in. Nothing is written in any of these cases. */
export const recordFileRefusalText = (reason: string) =>
  (fileRefusals as Record<string, string>)[reason] ?? `読み込めません（${reason}）。`;

/** The list of every generation of the record, and of the proposals that were not taken (#376). */
export const historyWords = {
  all: 'すべての世代',
  allNote:
    '記録にあるすべての世代です。評価できなかったもの、保留、却下したものも残ります。世代を選ぶと、その枝を表示します。',
  show: (id: string) => `${id} を表示`,
  decision: { adopted: '採用', rejected: '却下' },
  refused: '受け付けなかった提案',
  refusedNote: '検査を通らず、世代にしなかった提案です。',
  refusedLine: (proposer: string, parent: string | null, reasons: string) =>
    `${proposer}（親 ${parent ?? 'なし'}）: ${reasons}`,
} as const;

/** The comparison shown over the whole page, and back in its panel. */
export const compareWords = {
  /** #432: the comparison takes the room of the base CAD view, which comes back on request. */
  wide: '比較を広く表示',
  narrow: '元のCAD（荷重・拘束）を表示',
  layout: '3Dの見せ方',
  pair: '2世代を並べる',
  single: '1つの3Dで切り替え',
  parts: '設計履歴の切り替え',
  part: { compare: '比較', trend: '推移', record: '記録' },
  shown: '1つの3Dに出す世代',
  shownSide: { a: '比較元', b: '比較先' },
} as const;

/**
 * #432: the summary of one generation. Three sources are named apart wherever they are shown:
 * what the proposer (an AI or the rule) thought, what the analysis measured, and what the system
 * judged from it.
 */
/**
 * #432: a generation's verdict as it is named in the history: a verdict of the system, or why
 * there is none. Held (the analysis ran, its result is not yet to be trusted) is told apart from
 * not evaluable and not evaluated by its word, its mark and its tone.
 */
export const shownVerdicts = {
  pass: { mark: '●', label: '適合', tone: 'pass' },
  fail: { mark: '▲', label: '未達', tone: 'fail' },
  hold: { mark: '◇', label: '判定保留', tone: 'hold' },
  error: { mark: '×', label: '評価不能', tone: 'none' },
  'not-evaluated': { mark: '–', label: '未評価', tone: 'none' },
  'no-verdict': { mark: '–', label: '判定なし', tone: 'none' },
  earlier: { mark: '–', label: '失効', tone: 'none' },
} as const;
/** Where a value is from, said in full beside the verdict. */
export const sourceWords: Record<DesignEvaluation['provenance'], string> = {
  solved: '実際に解析した結果',
  synthetic: '合成（解析していない値）',
};
const massChange = (amount: string, word: string) => `質量は ${amount} ${word}`;
/** #432: said by the operations of a generation. */
export const decisionWords = {
  oldJudgement:
    'この適合は判定 版1（旧判定）によるものです。版2（新判定）では検証していません。採用の前に、版2 で評価し直すことを勧めます。',
} as const;
/** #432: the summary of one generation beside its 3D view. */
export const summaryWords = {
  region: (id: string) => `${id} の判定の要約`,
  judged: 'システムの判定',
  requirement: '要求',
  objective: '目的: できるだけ軽く',
  predicted: { ai: 'AI の予測', recorded: 'AI の予測（記録の再生）', rule: '規則の予測' },
  predictedShort: '予測',
  predictedNote: '解析の前の見込みで、結果ではありません。',
  rows: { pass: '満たす', fail: '満たさない', hold: '保留', none: '判定なし' },
  from: (id: string, text: string) => `${id} の ${text} から`,
  changed: '変えた寸法',
  /** What a difference means: its worth is said in words, never by its sign alone. */
  change: {
    reached: '要求に到達',
    lost: '要求を割った',
    nearer: '要求に近づいた',
    farther: '要求から遠のいた',
    'more-margin': '余裕が増えた',
    'less-margin': '余裕が減った',
    same: '変わらない',
    cost: '要求を満たすための増加',
    gain: '要求を満たし、軽くもなった',
    lighter: '適合のまま軽量化',
    heavier: '適合のまま重くなった',
    'unmet-lighter': '軽いが要求は未達',
    'unmet-heavier': '重くなり要求も未達',
  },
  /** One sentence on the generation against the compared one. */
  meaning: {
    reached: (a: string) => `${a} で未達だった要求をすべて満たしました。`,
    cost: (amount: string) => `そのために${massChange(amount, '増えています')}。`,
    gain: (amount: string) => `${massChange(amount, '減りました')}。`,
    lighter: (amount: string) => `適合のまま${massChange(amount, '減りました（軽量化）')}。`,
    heavier: (amount: string) => `適合のままですが、${massChange(amount, '増えています')}。`,
    stillPassing: '適合のままです。',
    lost: (a: string) => `${a} は適合でしたが、この世代は要求を満たしません。`,
    stillUnmet: 'まだ要求を満たしません。',
    nearer: (names: string) => `${names}は要求に近づきました。`,
    unjudged: (a: string) => `${a} に判定がないため、差の良否は言えません。`,
  },
  held: (reasons: string) =>
    `解析は終わりましたが、結果をまだ信頼できません: ${reasons || '結果を検証できていません'}。値は参考値です。`,
  failed: (reasons: string) => `${reasons || '解析の結果がありません'}。`,
  notEvaluated: 'この世代はまだ解析していません。',
  noVerdict: '解析が終わっていません。',
  earlier:
    '以前の条件または判定による結果です。いまの条件と判定では未評価のため、推薦・採用には使えません。',
  oldJudgement: '旧判定（版1）による結果です。版2（新判定）で検証済みの結果ではありません。',
  /** Why it matters; left out where there is no room (a narrow screen). */
  oldJudgementWhy: '応力の山の周りが細分されたかは確かめていません。',
} as const;

/** #374: a changed dimension and the faces it moves, shown on the compared shapes. */
export const changeFaceWords = {
  show: (name: string) => `${name} が動かす面を3Dで示す`,
  shown: (name: string, reshaped: number, trimmed: number) =>
    `${name} を変えると変わる面を強調しています（橙: 面が動いた・形が変わった ${reshaped}面、淡黄: 平らな面が同じ位置のまま縁だけ変わった ${trimmed}面）。曲面は縁だけの変化も橙に含みます。強調の間は形状を表示します。`,
  none: (name: string) => `${name} を変えても、この形状の面は変わりません。`,
  loading: (name: string) => `${name} が動かす面を求めています…`,
  missing: (name: string, why: string) => `${name} が動かす面を求められません。${why}`,
  notParent: '比較元が親の世代ではないため、比較元には強調を出していません。',
  clear: '強調をやめる',
  pickHint: '形状の表示では、面を選ぶと、その面を変えた寸法と理由を示します。',
  picked: (names: string) => `選んだ面を変えた寸法: ${names}`,
  pickedNone: '選んだ面は、この世代の寸法の変更では変わっていません。',
  pickWait: '面を変えた寸法を求めています。揃うと面を選べます。',
  unknown: (names: string) =>
    `次の寸法は動かす面を求められませんでした。強調と、選んだ面を変えた寸法の一覧は、この寸法の影響を含みません（影響がないとは言えません）: ${names}`,
  how: '強調は、親の形状と、その寸法だけを変えた形状を面ごとに比べて求めています（CAD の定義から作り直した形状で、部品ごとの対応表はありません）。',
} as const;

/** #375: one branch replayed in one 3D view. */
export const replay3dWords = {
  region: '1つの3Dでの再生',
  viewport: (generation: string) => `${generation} の3D（再生）`,
  frame: (at: number, of: number) => `コマ ${at}/${of}`,
  display: '再生の表示',
  loading: (done: number, of: number) => `形状を読み込み中…（${done}/${of}）`,
  noShape: '表示できる形状がありません。',
  noFields: 'この世代には応力・変形の結果がありません。',
  synthetic: '3Dの資料は合成です。形と場は表示用に作ったもので、解析の結果ではありません。',
  sameRange: 'すべてのコマで同じ色の範囲・同じ変形倍率',
  sameRangeIn: (from: string, to: string) => `${from}〜${to} のコマで同じ色の範囲・同じ変形倍率`,
  block: (total: number, held: number, from: string, to: string) =>
    `この枝は${total}コマあります。色の範囲と変形倍率は、一度に${held}コマ（いまは ${from}〜${to}）でそろえています。このまとまりを出るまで変わりません。`,
  deformed: (scale: string) => `変形 ×${scale}`,
  undeformed: '変形 ×0（形は動かしません）',
  note: 'コマは記録にある世代そのものです。世代の間の形や値は作っていません。再生は表示だけで、記録にも CAD にも書きません。',
} as const;

export const recordFileWords = {
  region: '設計記録のファイル',
  export: '記録を書き出す（JSON）',
  import: '記録を読み込む（JSON）',
  exported: (name: string) => `${name} に書き出しました。`,
  tooLargeToExport: '設計記録が大きすぎるため、書き出していません（読み込める大きさを超えます）。',
  imported: (generations: number) =>
    `読み込んで、新しい版として保存しました（${generations}世代）。評価は記録に書かれた内容のままで、この環境では解き直していません。設計要求の欄は、読み込んだ記録の内容に置き換わります。`,
  refused: '読み込めませんでした。',
  notSaved: '保存できなかったため、読み込んでいません。',
  busy: '設計実行や再評価の実行中は読み込めません。',
  pending: '採用済みで未保存の世代がある間は読み込めません。',
  readOnly: '読み取り専用のため読み込めません。',
  none: '設計記録がまだありません。',
} as const;

/** #377: the reading of whether a restored record still fits what it is opened beside. */
export const consistencyWords = {
  region: '設計記録の整合性',
  allHold: (checks: number) =>
    `保存された記録は、いまの解析と CAD に合っています（${checks}項目）。`,
  someFail: (failed: number, checks: number) =>
    `保存された記録のうち、${failed}項目がいまの解析や CAD と合っていません（${checks}項目中）。合っていない項目を下で確認してください。記録は書き換えていません。`,
  marks: { ok: '一致', failed: '不一致' },
  checks: {
    base: '記録の持ち主と基準の CAD',
    conditions: '解析の条件',
    shapes: '各世代の形状',
    evaluations: '各世代の評価',
    adoptions: '採用の記録と CAD の版',
    draft: 'CAD の編集中の内容',
  },
  holds: {
    base: 'この解析とこの CAD の記録で、基準の版が保存されています。',
    conditions: '解析は記録の基準と同じ CAD と条件を読んでいます。',
    shapes: (count: number) => `${count}世代の形状を作り直し、記録のハッシュと一致しました。`,
    evaluations: (count: number, superseded = 0) =>
      `いまの条件で有効な評価は${count}件です。` +
      (superseded ? `以前の条件での評価${superseded}件は、失効した履歴として残っています。` : ''),
    adoptions: (count: number) =>
      count ? `採用${count}件の CAD の版は、すべて保存されています。` : '採用の記録はありません。',
    draft: (applied: string | undefined) =>
      applied ? `${applied} の形状です。` : '記録の基準か採用した版と同じ内容です。',
  },
  issues: {
    'other-analysis': '別の解析（または別の検討）の記録です。',
    'other-cad': '別の CAD の記録です。',
    'base-version': '記録の基準にした CAD の版が、ここに保存されていません。',
    'base-changed': '解析が読んでいる CAD は、記録の基準の版と内容が違います。',
    'conditions-material': '解析の材料が、設計要求と違います。',
    unconfirmed: '設計要求が確定していません。',
    'unknown-generation': '世代が記録にありません。',
    'shape-not-made': '形状が作られていません。',
    base: '基準の CAD が違うため、形状を作り直せません。',
    'not-reproduced': '作り直した形状が、記録のハッシュと一致しません。',
    stale: '評価は、いまの条件では失効しています。',
    'out-of-range': '寸法が、いまの設計変数の範囲の外です。',
    'version-missing': '採用したときの CAD の版が、ここに保存されていません。',
    'no-draft': 'CAD を読めません。',
    'unrelated-edit':
      '記録の基準とも採用した版とも違う内容です（手で編集されています）。元に戻すか、保存した版に合わせると採用できます。',
  } as Record<string, string>,
  /** A code with no wording of its own is shown as it is, never dropped. */
  issue: (code: string, subject: string | undefined) => {
    const text =
      consistencyWords.issues[code] ??
      (code.startsWith('conditions-')
        ? `解析の条件が、設計要求と違います（${code.slice('conditions-'.length)}）。`
        : code);
    return subject ? `${subject}: ${text}` : text;
  },
} as const;
