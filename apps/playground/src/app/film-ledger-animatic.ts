import { canonicalJson } from '@editor-platform/artifact-core';
import type { AnimationEmbed2 } from '@editor-platform/animation-core/v2';
import { pinDataCommand } from '@editor-platform/structured-data/session';
import { setCell, type StructuredData } from '@editor-platform/structured-data/model';
import {
  add,
  evaluateVisualV3,
  resolveVideoV4,
  subtract,
  time,
  timeToAnimationTick,
  animationTickForFrame,
  type Time,
  type VideoContentV4,
  type VideoContentV3,
} from '@editor-platform/video-core';
import { inspectLedger, orderedShots } from './film-ledger';

export function pinTake(data: StructuredData, rowId: string, embed: AnimationEmbed2) {
  const row = data.rows.find((r) => r.id === rowId);
  const check = inspectLedger(data);
  if (
    !row ||
    check?.shot !== false ||
    !data.columns.some((c) => c.id === 'animationPin' && c.type === 'text' && !c.readOnly)
  )
    throw Error('固定版を指定できるテイク台帳が必要です。');
  if (row.values.decision === '採用') throw Error('採用を解除してから変更してください。');
  return pinDataCommand(setCell(rowId, 'animationPin', canonicalJson(embed.source)), {
    rowId,
    row: canonicalJson(row),
    columns: canonicalJson(data.columns),
  });
}

/** No snapshot bytes in Data. Resolve exact pins from the authorized local catalog only. */
export function buildAnimatic(
  shots: StructuredData,
  takes: StructuredData,
  sources: readonly AnimationEmbed2[],
  frameRate: Time,
) {
  const check = inspectLedger(takes);
  if (check?.shot !== false) throw Error(check?.problem ?? 'テイク台帳が必要です。');
  const ordered = orderedShots(shots);
  if (!ordered.length || ordered.length > 1000)
    throw Error('ショットは1〜1000件で指定してください。');
  const catalog = new Map(sources.map((s) => [canonicalJson(s.source), s]));
  const accepted = new Map(
    takes.rows.filter((r) => r.values.decision === '採用').map((r) => [r.values.shotId, r.values]),
  );
  const ids = new Set(ordered.map((s) => s.id));
  for (const id of accepted.keys())
    if (!ids.has(String(id))) throw Error(String(id) + ' の対象ショットが見つかりません。');
  let cursor = time(0);
  const clips = ordered.map(({ id, duration }) => {
    const take = accepted.get(id);
    if (!take) throw Error(id + ' に採用テイクがありません。');
    const embed = catalog.get(String(take.animationPin));
    if (!embed) throw Error(id + ' の Animation 固定版を確認してください。');
    const start = cursor;
    cursor = add(start, duration);
    return {
      id,
      kind: 'animation' as const,
      trackId: 'picture',
      sourceRef: { ...embed.source },
      sourceInTick: 0,
      sourceOutTick: timeToAnimationTick(duration),
      start,
      duration,
      rate: time(1),
    };
  });
  const video: VideoContentV4 = {
    schema: 'video-core-prototype-v4',
    sources: [],
    sequence: {
      id: 'animatic',
      duration: cursor,
      frameRate,
      tracks: [{ id: 'picture', kind: 'visual', enabled: true, locked: false }],
      clips,
    },
  };
  const resolved = resolveVideoV4(video, (ref) => catalog.get(canonicalJson(ref)));
  return { video, resolved };
}

export function animaticFrame(resolved: VideoContentV3, at: Time) {
  const { active } = evaluateVisualV3(resolved, at);
  const clip = resolved.sequence.clips.find((c) => active.has(c.id));
  if (clip?.kind !== 'animation') throw Error('ショットの範囲外です。');
  return { id: clip.id, embed: clip.embed, tick: animationTickForFrame(subtract(at, clip.start)) };
}
