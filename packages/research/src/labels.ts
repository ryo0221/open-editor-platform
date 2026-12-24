import type {
  Action,
  FindingBasis,
  FindingStatus,
  JourneyEntry,
  JourneyLane,
  MissingReason,
  ObservationState,
  PersonaClaimKind,
  QuestionType,
  Stance,
} from '@editor-platform/research-core';
import { roundTenth } from '@editor-platform/research-core';

export const questionTypes: Record<QuestionType, string> = {
  text: '自由記述',
  single: '単一選択',
  multi: '複数選択',
  scale: '尺度',
  number: '数値',
};
export const missingReasons: Record<MissingReason, string> = {
  skipped: 'スキップ',
  'not-applicable': '該当なし',
  unknown: '不明',
};
export const stances: Record<Stance, string> = { supports: '支持', counters: '反証' };
export const observationStates: Record<ObservationState, string> = {
  supports: '支持',
  counters: '反証',
  both: '支持と反証',
  'not-mentioned': '言及なし',
  'not-observed': '未観測（回答・記録なし）',
  'not-asked': '未質問',
  'undetermined-choice-only': '判定不能（選択式の回答だけ）',
  'undetermined-no-question': '判定不能（関係する質問なし）',
};
export const findingStates: Record<FindingStatus['state'], string> = {
  hypothesis: '仮説',
  supported: '根拠で支持（確認済み）',
  recheck: '要再確認',
};
export const basisParts: Record<keyof FindingBasis, string> = {
  statement: '文',
  qualification: '限定条件',
  claim: '主張',
  support: '支持の根拠',
  counter: '反証の根拠',
  quantitative: '定量の条件・結果',
};
export function counterText(status: FindingStatus): string {
  const count = `反証 ${status.counterCount}件`;
  if (status.counter === 'unchecked') return `${count}・反証は未確認`;
  return status.counterCount ? `${count}・反証を確認済み` : '反証を確認済み（反証なし）';
}
/** Why a finding needs another look, or an empty string. */
export function recheckText(status: FindingStatus): string {
  if (status.changed.length)
    return `確認の後に変わった点: ${status.changed.map((key) => basisParts[key]).join('、')}`;
  if (status.state !== 'recheck') return '';
  return status.supportCount ? 'まだ確認していません' : '支持する根拠がありません';
}
export const lanes: Record<JourneyLane, string> = {
  action: '行動',
  touchpoint: '接点',
  emotion: '感情',
  pain: '課題',
  opportunity: '機会',
};
export const entryBases: Record<JourneyEntry['basis'], string> = {
  observed: '観察',
  'self-reported': '自己申告',
  inferred: '推定',
};
export const emotions: Record<string, string> = {
  '2': 'とても良い（+2）',
  '1': '良い（+1）',
  '0': 'どちらでもない（0）',
  '-1': '悪い（-1）',
  '-2': 'とても悪い（-2）',
};
export const claimKinds: Record<PersonaClaimKind, string> = {
  goal: '目標',
  behavior: '行動',
  need: 'ニーズ',
  pain: '課題',
  counterexample: '反例',
};
export const confidences: Record<Action['confidence'], string> = {
  unknown: '未評価',
  low: '低い',
  medium: '中くらい',
  high: '高い',
};
export const actionStates: Record<Action['state'], string> = {
  idea: '案',
  planned: '計画',
  testing: '試行中',
  done: '完了',
  dropped: '取りやめ',
};
/** A dash where there is no number, so it never reads as zero. */
export const decimal = (value: number | null) =>
  value === null ? '—' : roundTenth(value).toFixed(1);
export const percent = (value: number | null) => (value === null ? '—' : `${decimal(value)}%`);
export function timeText(ms: number | undefined): string {
  if (ms === undefined) return '';
  const seconds = Math.floor(ms / 1000),
    two = (n: number) => String(n).padStart(2, '0');
  const hours = Math.floor(seconds / 3600);
  return `${hours ? `${hours}:` : ''}${two(Math.floor(seconds / 60) % 60)}:${two(seconds % 60)}`;
}
