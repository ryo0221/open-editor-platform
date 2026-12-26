import { canonicalJson } from '@editor-platform/artifact-core';
import { sourceRef2, type AnimationEmbed2 } from '@editor-platform/animation-core/v2';
import type { EditorCommand } from '@editor-platform/editor-core';
import { add, animationTickToTime, sampleIndex, subtract, timeToAnimationTick } from '../time';
import { fields, integer, list, requireValue as need } from '../validation-core';
import type { AnimationClipV3, ClipV3, VideoContentV3 } from '../v3/model';
import { videoCommandV3, type VideoEditV3 } from '../v3/commands';
import { assertVideoContentV3 } from '../v3/validation';

type Reference = AnimationEmbed2['source'];
/** Trusted Host lookup of an authorized immutable version and its closure. Never read from JSON. */
export type ResolveAnimationVersion = (ref: Readonly<Reference>) => AnimationEmbed2 | undefined;
type MediaClip = Extract<ClipV3, { kind: 'video' | 'audio' }>;
export type AnimationClipV4 = Omit<AnimationClipV3, 'embed' | 'sourceIn' | 'sourceOut'> & {
  sourceRef: Reference;
  sourceInTick: number;
  sourceOutTick: number;
};
type ClipV4 = Exclude<ClipV3, AnimationClipV3> | AnimationClipV4;
/** Private C1 subset. Media windows and their fade anchors are in raw seconds. */
export interface VideoContentV4 extends Omit<VideoContentV3, 'schema' | 'sequence'> {
  schema: 'video-core-prototype-v4';
  sequence: Omit<VideoContentV3['sequence'], 'clips'> & { clips: ClipV4[] };
}

function shiftMedia(
  sources: VideoContentV3['sources'],
  clip: MediaClip,
  toRaw: boolean,
): MediaClip {
  const source = sources.find((s) => s.id === clip.sourceId);
  need(source && !('kind' in source), 'Missing media source');
  const stream = source.streams.find((s) => s.id === clip.streamId);
  need(stream && stream.kind === clip.kind, 'Missing media stream');
  const shift = toRaw ? subtract : add;
  const origin = stream.presentationOrigin;
  const window = {
    sourceIn: shift(clip.sourceIn, origin),
    sourceOut: shift(clip.sourceOut, origin),
  };
  if (clip.kind === 'video') {
    const f = clip.visualFade;
    return {
      ...clip,
      ...window,
      ...(f
        ? { visualFade: { ...f, start: shift(f.start, origin), end: shift(f.end, origin) } }
        : {}),
    };
  }
  need(stream.kind === 'audio', 'Missing audio stream');
  const fade = {
    ...clip.fade,
    start: shift(clip.fade.start, origin),
    end: shift(clip.fade.end, origin),
  };
  const raw = toRaw ? { ...window, fade } : clip;
  for (const t of [raw.sourceIn, raw.sourceOut, raw.fade.start, raw.fade.end])
    sampleIndex(subtract(t, stream.sampleOrigin), stream.sampleRate);
  sampleIndex(fade.in, stream.sampleRate);
  sampleIndex(fade.out, stream.sampleRate);
  return { ...clip, ...window, fade };
}

/** Resolve for existing evaluators only. The projection is never persisted over the source. */
export function resolveVideoV4(
  value: VideoContentV4,
  resolve?: ResolveAnimationVersion,
): VideoContentV3 {
  const root = fields(value, ['schema', 'sequence', 'sources']);
  need(root.schema === 'video-core-prototype-v4', 'Expected Video v4');
  const q = fields(
    root.sequence,
    ['id', 'duration', 'frameRate', 'tracks', 'clips'],
    ['transitions'],
  );
  list(q.clips, 1000);
  list(root.sources, 1000);
  const clips = value.sequence.clips.map((clip): ClipV3 => {
    if (clip.kind === 'video' || clip.kind === 'audio')
      return shiftMedia(value.sources, clip, false);
    if (clip.kind !== 'animation') return clip;
    const { sourceInTick, sourceOutTick, sourceRef, ...base } = clip;
    need(
      !('embed' in base || 'sourceIn' in base || 'sourceOut' in base),
      'Mixed Animation formats',
    );
    integer(sourceInTick, 0);
    integer(sourceOutTick, sourceInTick + 1);
    sourceRef2(sourceRef);
    const embed = resolve?.({ ...sourceRef });
    need(embed, 'Missing or unauthorized Animation version');
    need(canonicalJson(embed.source) === canonicalJson(sourceRef), 'Animation version mismatch');
    return {
      ...base,
      sourceIn: animationTickToTime(sourceInTick),
      sourceOut: animationTickToTime(sourceOutTick),
      embed,
    };
  });
  const projected: VideoContentV3 = {
    ...value,
    schema: 'video-core-prototype-v3',
    sequence: { ...value.sequence, clips },
  };
  assertVideoContentV3(projected);
  return projected;
}

/** Explicit operation on a reviewed Draft. No version creation, fallback to latest or in-place writes. */
export function migrateVideoV3(
  reviewed: VideoContentV3,
  resolve: ResolveAnimationVersion,
): EditorCommand<VideoContentV3 | VideoContentV4> {
  assertVideoContentV3(reviewed);
  const expected = canonicalJson(reviewed);
  return {
    type: 'video.prototype.v4.migrate',
    label: 'Use pinned Animation versions',
    reads: { content: ['*'] },
    readonlyInput: true,
    apply(input) {
      need(
        input.schema === 'video-core-prototype-v3' && canonicalJson(input) === expected,
        'Reviewed Video changed',
      );
      return toPinned(input, resolve);
    },
  };
}

function toPinned(input: VideoContentV3, resolve: ResolveAnimationVersion): VideoContentV4 {
  const source = structuredClone(input);
  const clips = source.sequence.clips.map((clip): ClipV4 => {
    if (clip.kind === 'video' || clip.kind === 'audio')
      return shiftMedia(source.sources, clip, true);
    if (clip.kind !== 'animation') return clip;
    const { embed, sourceIn, sourceOut, ...base } = clip;
    return {
      ...base,
      sourceRef: embed.source,
      sourceInTick: timeToAnimationTick(sourceIn),
      sourceOutTick: timeToAnimationTick(sourceOut),
    };
  });
  const next: VideoContentV4 = {
    ...source,
    schema: 'video-core-prototype-v4',
    sequence: { ...source.sequence, clips },
  };
  // The v3 validator recomputes the resolved snapshot hash and checks composition and playback.
  resolveVideoV4(next, resolve);
  return next;
}

/** Edit existing placements through the same timeline engine. Admission of new media is separate. */
export function videoCommandV4(
  edit: Exclude<VideoEditV3, { type: 'insert' }>,
  resolve: ResolveAnimationVersion,
): EditorCommand<VideoContentV4> {
  need((edit as VideoEditV3).type !== 'insert', 'Use Host media admission');
  const command = videoCommandV3(edit);
  return {
    type: 'video.prototype.v4.' + edit.type,
    label: command.label,
    reads: { content: ['*'] },
    readonlyInput: true,
    apply(input) {
      const result = command.apply(resolveVideoV4(input, resolve));
      return toPinned(result, resolve);
    },
  };
}
