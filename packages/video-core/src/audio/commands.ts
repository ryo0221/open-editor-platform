import { fields, integer, list, requireValue } from '../validation-core';
import { PCM_MAX_CHANNELS, PCM_MIX_RATE, type PcmWindow } from '../pcm/contract';
import { decodeWav } from '../pcm/wav';
import { sampleIndex } from '../time';
import {
  audioClipMapping,
  type AudioClip,
  type AudioCue,
  type AudioDocument,
  type AudioFade,
  type AudioSourceRange,
  type AudioTimelinePoint,
} from './model';

export type AudioCommand =
  | {
      type: 'clip.add';
      id: string;
      sourceId: string;
      stemId: string;
      start: AudioTimelinePoint;
      source: AudioSourceRange;
    }
  | { type: 'clip.move'; id: string; start: AudioTimelinePoint }
  | { type: 'clip.remove'; id: string }
  | { type: 'clip.trim'; id: string; source: AudioSourceRange }
  | { type: 'clip.fade'; id: string; fade: AudioFade }
  | { type: 'clip.gain-pan'; id: string; gain: number; pan: number }
  | { type: 'clip.set-stem'; id: string; stemId: string }
  | { type: 'stem.add' | 'stem.rename'; id: string; name: string }
  | { type: 'stem.remove'; id: string }
  | { type: 'cue.set'; id: string; label: string; at: AudioTimelinePoint }
  | { type: 'cue.remove'; id: string };

function requireText(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string' || value.trim() === '') throw Error(`Invalid ${label}`);
}

function requireEntry<T extends { id: string }>(entries: readonly T[], id: string, label: string) {
  const entry = entries.find((item) => item.id === id);
  if (!entry) throw Error(`Unknown ${label}`);
  return entry;
}

function requireNewId(entries: readonly { id: string }[], id: string, label: string) {
  requireText(id, `${label} ID`);
  if (entries.some((item) => item.id === id)) throw Error(`Duplicate ${label} ID`);
}

function copyTimelinePoint(point: AudioTimelinePoint): AudioTimelinePoint {
  if (point.space !== 'timeline' || sampleIndex(point.time, PCM_MIX_RATE) < 0)
    throw Error('Invalid audio timeline position');
  return { space: 'timeline', time: { ...point.time } };
}

function isFrame(value: number) {
  return Number.isSafeInteger(value) && value >= 0;
}

function checkClip(document: AudioDocument, clip: AudioClip): AudioClip {
  const asset = requireEntry(document.sources, clip.sourceId, 'audio source');
  requireEntry(document.stems, clip.stemId, 'audio stem');
  const { space, start, end } = clip.source;
  if (
    space !== 'source-media' ||
    !isFrame(start) ||
    !isFrame(end) ||
    end <= start ||
    end > asset.frameCount
  )
    throw Error('Invalid audio source range');
  const { inFrames, outFrames } = clip.fade;
  if (!isFrame(inFrames) || !isFrame(outFrames) || inFrames > end - start - outFrames)
    throw Error('Invalid audio fade');
  if (!Number.isFinite(clip.gain) || clip.gain < 0) throw Error('Invalid audio gain');
  if (!Number.isFinite(clip.pan) || clip.pan < -1 || clip.pan > 1) throw Error('Invalid audio pan');
  audioClipMapping(clip, asset); // Reject placements whose exact end cannot be represented.
  return { ...clip, source: { space, start, end }, fade: { inFrames, outFrames } };
}

function editClip(document: AudioDocument, id: string, fields: Partial<AudioClip>): AudioDocument {
  const previous = requireEntry(document.clips, id, 'audio clip');
  const updated = checkClip(document, { ...previous, ...fields });
  return { ...document, clips: document.clips.map((clip) => (clip === previous ? updated : clip)) };
}

/** PCM remains with the caller. The document retains a serializable source record. */
export function importAudioWav(
  document: AudioDocument,
  id: string,
  bytes: Uint8Array,
): { document: AudioDocument; pcm: PcmWindow } {
  requireNewId(document.sources, id, 'audio source');
  const { info, pcm } = decodeWav(bytes);
  return { document: { ...document, sources: [...document.sources, { id, ...info }] }, pcm };
}

/** Apply one edit to a valid document, throwing before committing an invalid edit. */
export function applyAudioCommand(document: AudioDocument, command: AudioCommand): AudioDocument {
  switch (command.type) {
    case 'clip.add': {
      const { id, sourceId, stemId, start, source } = command;
      requireNewId(document.clips, id, 'audio clip');
      const clip = checkClip(document, {
        id,
        sourceId,
        stemId,
        start: copyTimelinePoint(start),
        source,
        fade: { inFrames: 0, outFrames: 0 },
        gain: 1,
        pan: 0,
      });
      return { ...document, clips: [...document.clips, clip] };
    }
    case 'clip.move':
      return editClip(document, command.id, { start: copyTimelinePoint(command.start) });
    case 'clip.remove': {
      const clip = requireEntry(document.clips, command.id, 'audio clip');
      return { ...document, clips: document.clips.filter((item) => item !== clip) };
    }
    case 'clip.trim':
      return editClip(document, command.id, { source: command.source });
    case 'clip.fade':
      return editClip(document, command.id, { fade: command.fade });
    case 'clip.gain-pan':
      return editClip(document, command.id, { gain: command.gain, pan: command.pan });
    case 'clip.set-stem':
      return editClip(document, command.id, { stemId: command.stemId });
    case 'stem.add': {
      requireNewId(document.stems, command.id, 'audio stem');
      requireText(command.name, 'audio stem name');
      return { ...document, stems: [...document.stems, { id: command.id, name: command.name }] };
    }
    case 'stem.rename': {
      const stem = requireEntry(document.stems, command.id, 'audio stem');
      requireText(command.name, 'audio stem name');
      const stems = document.stems.map((item) =>
        item === stem ? { ...stem, name: command.name } : item,
      );
      return { ...document, stems };
    }
    case 'stem.remove': {
      const stem = requireEntry(document.stems, command.id, 'audio stem');
      if (document.clips.some((clip) => clip.stemId === stem.id))
        throw Error('Audio stem is in use');
      return { ...document, stems: document.stems.filter((item) => item !== stem) };
    }
    case 'cue.set': {
      requireText(command.id, 'audio cue ID');
      requireText(command.label, 'audio cue label');
      const cue: AudioCue = {
        id: command.id,
        label: command.label,
        at: copyTimelinePoint(command.at),
      };
      const previous = document.cues.find((item) => item.id === cue.id);
      const cues = previous
        ? document.cues.map((item) => (item === previous ? cue : item))
        : [...document.cues, cue];
      return { ...document, cues };
    }
    case 'cue.remove': {
      const cue = requireEntry(document.cues, command.id, 'audio cue');
      return { ...document, cues: document.cues.filter((item) => item !== cue) };
    }
  }
  throw Error('Unknown audio command');
}

/** Validate B1 metadata. Media ownership and byte verification stay with the Host. */
export function assertAudioDocument(value: unknown): asserts value is AudioDocument {
  const root = fields(value, ['kind', 'schema', 'sources', 'stems', 'clips', 'cues']);
  requireValue(root.kind === 'audio' && root.schema === 1, 'Unsupported audio schema');
  function rows(input: unknown, keys: string[]) {
    const ids = new Set<string>();
    return list(input, 1000).map((raw) => {
      const row = fields(raw, ['id', ...keys]);
      requireText(row.id, 'audio ID');
      requireValue(!ids.has(row.id), 'Duplicate audio ID');
      ids.add(row.id);
      return row;
    });
  }
  for (const source of rows(root.sources, ['sampleRate', 'channels', 'bitDepth', 'frameCount'])) {
    integer(source.channels, 1, PCM_MAX_CHANNELS);
    integer(source.frameCount, 1);
    requireValue(source.bitDepth === 16 || source.bitDepth === 24, 'Unsupported WAV depth');
    requireValue(
      source.sampleRate === 44100 || source.sampleRate === PCM_MIX_RATE,
      'Unsupported WAV rate',
    );
  }
  for (const stem of rows(root.stems, ['name'])) requireText(stem.name, 'stem name');
  for (const cue of rows(root.cues, ['label', 'at'])) {
    requireText(cue.label, 'cue label');
    fields(cue.at, ['space', 'time']);
    copyTimelinePoint(cue.at as AudioTimelinePoint);
  }
  const keys = ['sourceId', 'stemId', 'start', 'source', 'fade', 'gain', 'pan'];
  for (const clip of rows(root.clips, keys)) {
    fields(clip.start, ['space', 'time']);
    fields(clip.source, ['space', 'start', 'end']);
    fields(clip.fade, ['inFrames', 'outFrames']);
    copyTimelinePoint(clip.start as AudioTimelinePoint);
    checkClip(value as AudioDocument, clip as unknown as AudioClip);
  }
}
