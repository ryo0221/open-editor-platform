import { canonicalJson } from '@editor-platform/artifact-core';
import { pinDataCommand } from '@editor-platform/structured-data/session';
import { makeRow, setCell, type StructuredData } from '@editor-platform/structured-data/model';
import { time } from '@editor-platform/video-core';
import { fmeaTemplateOptions, type FmeaTemplateId } from './fmea-templates';

export type FilmLedger = 'shot-list' | 'take-list';
export type DataTemplateId = FmeaTemplateId | FilmLedger;
export const dataTemplateOptions = [
  ...fmeaTemplateOptions,
  { id: 'shot-list', label: 'ショット台帳 (ST)' },
  { id: 'take-list', label: 'テイク台帳 (TK)' },
] as const;

// Ordinary Data rows own the identifiers. Column order, view filters and row numbers do not.
const idFor = (shot: boolean, rowId: string) => (shot ? 'ST-' : 'TK-') + rowId;
export function createFilmLedger(template: FilmLedger) {
  const shot = template === 'shot-list';
  const key = shot ? 'shotId' : 'takeId';
  const content: StructuredData = {
    schemaVersion: 3,
    columns: [
      { id: key, name: shot ? 'ST' : 'TK', type: 'text', required: true },
      {
        id: 'title',
        name: '名称',
        type: 'text',
        required: true,
        defaultValue: shot ? 'ショット' : 'テイク',
      },
      ...(shot
        ? [
            { id: 'shotOrder', name: '順番', type: 'number' as const, required: true },
            {
              id: 'durationTicks',
              name: '尺（単位数）',
              type: 'number' as const,
              required: true,
              defaultValue: 5,
            },
            {
              id: 'timescale',
              name: '1秒の単位数',
              type: 'number' as const,
              required: true,
              defaultValue: 1,
            },
            { id: 'sceneId', name: 'シーン (SC)', type: 'text' as const },
            { id: 'dialogueId', name: '台詞 (DL)', type: 'text' as const },
          ]
        : [
            { id: 'shotId', name: '対象ショット (ST)', type: 'text' as const, required: true },
            { id: 'animationPin', name: 'Animation 固定版', type: 'text' as const },
            {
              id: 'decision',
              name: '採否',
              type: 'select' as const,
              options: ['保留', '採用', '却下'],
              defaultValue: '保留',
            },
          ]),
      {
        id: 'state',
        name: '状態',
        type: 'select',
        options: ['未着手', '制作中', '確認中', '完了'],
        defaultValue: '未着手',
      },
    ],
    rows: [],
    items: [
      {
        kind: shot ? 'film-shot' : 'film-take',
        id: key,
        title: 'title',
        refs: shot ? ['sceneId', 'dialogueId'] : ['shotId'],
      },
    ],
  };
  if (shot) {
    const row = makeRow(content);
    row.values.shotId = idFor(true, row.id);
    row.values.shotOrder = 1;
    content.rows.push(row);
  }
  return { name: shot ? 'ショット台帳' : 'テイク台帳', content };
}

/** Validate the entire ledger, independent of the filtered display. Never rewrite imported IDs. */
export function inspectLedger(data: StructuredData) {
  const item = data.items?.find((x) => x.kind === 'film-shot' || x.kind === 'film-take');
  if (!item) return;
  const shot = item.kind === 'film-shot';
  const key = shot ? 'shotId' : 'takeId';
  if (
    item.id !== key ||
    !data.columns.some((c) => c.id === key && !c.readOnly && c.type === 'text')
  )
    return { problem: 'ID 列の定義を確認してください。' };
  const seen = new Set<number>();
  const chosen = new Set<string>();
  for (const row of data.rows) {
    const { id, values: v } = row;
    const expected = idFor(shot, id);
    if (v[key] == null || v[key] === '')
      return {
        problem: '新しい行に ID を割り当ててください。',
        assign: pinDataCommand(setCell(id, key, expected), {
          rowId: id,
          row: canonicalJson(row),
          columns: canonicalJson(data.columns),
        }),
        expected,
      };
    if (v[key] !== expected)
      return { problem: '行と ID の対応が一致しません。元の行を確認してください。' };
    if (typeof v.title !== 'string' || !v.title.trim())
      return { problem: expected + ' の名称を入力してください。' };
    if (shot) {
      const order = v.shotOrder;
      if (!positive(order) || seen.has(order))
        return { problem: expected + ' の順番に重複しない正の整数を指定してください。' };
      seen.add(order);
      if (!positive(v.durationTicks) || !positive(v.timescale))
        return { problem: expected + ' の尺と1秒の単位数に正の整数を指定してください。' };
    } else {
      if (typeof v.shotId !== 'string' || !/^ST-\S+$/.test(v.shotId))
        return { problem: expected + ' の対象ショットを指定してください。' };
      if (v.decision === '採用') {
        if (chosen.has(v.shotId)) return { problem: v.shotId + ' の採用が重複しています。' };
        chosen.add(v.shotId);
      }
    }
  }
  return { count: data.rows.length, shot };
}
function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

/** Read for downstream consumers. The Data table remains the only editable source. */
export function orderedShots(data: StructuredData) {
  const check = inspectLedger(data);
  if (!check?.shot) throw Error(check?.problem ?? 'ショット台帳が必要です。');
  return data.rows
    .map(({ values: v }) => ({
      id: v.shotId as string,
      order: v.shotOrder as number,
      duration: time(v.durationTicks as number, v.timescale as number),
    }))
    .sort((a, b) => a.order - b.order);
}
