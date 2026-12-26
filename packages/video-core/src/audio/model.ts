import type { Mapping } from '../pcm/contract';
import type { WavInfo } from '../pcm/wav';
import { add, time, type Time } from '../time';

export interface AudioTimelinePoint {
  readonly space: 'timeline';
  readonly time: Readonly<Time>;
}

export interface AudioSourceRange {
  readonly space: 'source-media';
  readonly start: number;
  readonly end: number;
}

export interface AudioSource extends WavInfo {
  readonly id: string;
}

export interface AudioFade {
  /** Fade lengths in frames of the original source. Zero disables that fade. */
  readonly inFrames: number;
  readonly outFrames: number;
}

export interface AudioClip {
  readonly id: string;
  readonly sourceId: string;
  readonly stemId: string;
  readonly start: AudioTimelinePoint;
  readonly source: AudioSourceRange;
  readonly fade: AudioFade;
  /** Linear gain multiplier. Pan is -1 (left) through 1 (right). */
  readonly gain: number;
  readonly pan: number;
}

export interface AudioStem {
  readonly id: string;
  readonly name: string;
}

export interface AudioCue {
  readonly id: string;
  readonly label: string;
  readonly at: AudioTimelinePoint;
}

export interface AudioDocument {
  readonly schema: 1;
  readonly kind: 'audio';
  readonly sources: readonly AudioSource[];
  readonly clips: readonly AudioClip[];
  readonly stems: readonly AudioStem[];
  readonly cues: readonly AudioCue[];
}

export function createAudioDocument(): AudioDocument {
  return { schema: 1, kind: 'audio', sources: [], clips: [], stems: [], cues: [] };
}

/** Map an Audio clip onto the same original-media clock used by the Video renderer. */
export function audioClipMapping(clip: AudioClip, source: AudioSource): Mapping {
  if (clip.sourceId !== source.id) throw Error('Audio clip source does not match');
  const { value, timescale } = clip.start.time;
  const start = time(value, timescale);
  return {
    start,
    end: add(start, time(clip.source.end - clip.source.start, source.sampleRate)),
    sourceStart: time(clip.source.start, source.sampleRate),
    speed: time(1),
  };
}
