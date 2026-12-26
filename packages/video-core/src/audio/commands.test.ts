import { describe, expect, it } from 'vitest';
import { PCM_MIX_RATE, type Mapping, type PcmWindow, type SourceBoundary } from '../pcm/contract';
import { prepare } from '../pcm/prepare';
import { renderPcm, sampleSpan, sourceAt, WindowCollector } from '../pcm/render';
import { wavFixture } from '../pcm/wav.test-support';
import { time } from '../time';
import { applyAudioCommand, importAudioWav, type AudioCommand } from './commands';
import { audioClipMapping, createAudioDocument } from './model';

const source = (start: number, end: number) => ({ space: 'source-media' as const, start, end });
const timeline = (sample: number) => ({
  space: 'timeline' as const,
  time: time(sample, PCM_MIX_RATE),
});
const clip = {
  type: 'clip.add',
  id: 'clip',
  sourceId: 'wav',
  stemId: 'music',
  start: timeline(0),
  source: source(0, 200),
} as const;

function audioFixture() {
  const empty = createAudioDocument();
  const withStem = applyAudioCommand(empty, { type: 'stem.add', id: 'music', name: 'Music' });
  const samples = Array.from({ length: 200 }, () => [8192, -16384]).flat();
  return importAudioWav(withStem, 'wav', wavFixture(16, 44100, 2, samples));
}

describe('Audio native commands', () => {
  it('imports WAV atomically and keeps the source record serializable', () => {
    const empty = createAudioDocument();
    expect(() => importAudioWav(empty, 'wav', Uint8Array.of(0))).toThrow('Expected RIFF/WAVE');
    expect(empty.sources).toEqual([]);
    const { document, pcm } = audioFixture();
    expect(document.sources).toEqual([
      { id: 'wav', channels: 2, sampleRate: 44100, bitDepth: 16, frameCount: 200 },
    ]);
    expect(JSON.parse(JSON.stringify(document))).toEqual(document);
    expect(pcm.planes.map((plane) => plane[0])).toEqual([0.25, -0.5]);
    expect(() => importAudioWav(document, 'wav', wavFixture(16, 48000, 1, [0]))).toThrow(
      'Duplicate audio source ID',
    );
  });

  it('places, moves, trims, fades, changes gain and pan, and removes a clip immutably', () => {
    const { document } = audioFixture();
    const placed = applyAudioCommand(document, clip);
    const start = timeline(40);
    const trimmedRange = source(10, 130);
    const fade = { inFrames: 20, outFrames: 100 };
    const moved = applyAudioCommand(placed, { type: 'clip.move', id: clip.id, start });
    const trimmed = applyAudioCommand(moved, {
      type: 'clip.trim',
      id: clip.id,
      source: trimmedRange,
    });
    const faded = applyAudioCommand(trimmed, { type: 'clip.fade', id: clip.id, fade });
    const adjusted = applyAudioCommand(faded, {
      type: 'clip.gain-pan',
      id: clip.id,
      gain: 0.25,
      pan: -0.5,
    });
    start.time.value = 9;
    trimmedRange.end = 100;
    fade.outFrames = 0;
    expect(adjusted.clips[0]).toEqual({
      id: 'clip',
      sourceId: 'wav',
      stemId: 'music',
      start: timeline(40),
      source: source(10, 130),
      fade: { inFrames: 20, outFrames: 100 },
      gain: 0.25,
      pan: -0.5,
    });
    expect(placed.clips[0]).toMatchObject({
      start: timeline(0),
      source: source(0, 200),
      gain: 1,
      pan: 0,
    });
    expect(document.clips).toEqual([]);
    expect(applyAudioCommand(adjusted, { type: 'clip.remove', id: clip.id }).clips).toEqual([]);
  });

  it('routes a clip between stems and edits a timeline cue by stable ID', () => {
    const initial = applyAudioCommand(audioFixture().document, clip);
    expect(() => applyAudioCommand(initial, { type: 'stem.remove', id: 'music' })).toThrow(
      'Audio stem is in use',
    );
    const withFx = applyAudioCommand(initial, { type: 'stem.add', id: 'fx', name: 'FX' });
    const routed = applyAudioCommand(withFx, { type: 'clip.set-stem', id: 'clip', stemId: 'fx' });
    const removed = applyAudioCommand(routed, { type: 'stem.remove', id: 'music' });
    const renamed = applyAudioCommand(removed, { type: 'stem.rename', id: 'fx', name: 'Effects' });
    expect(renamed.clips[0].stemId).toBe('fx');
    expect(renamed.stems).toEqual([{ id: 'fx', name: 'Effects' }]);
    const withCue = applyAudioCommand(renamed, {
      type: 'cue.set',
      id: 'hit',
      at: timeline(15),
      label: 'Hit',
    });
    const cueAt = timeline(20);
    const changed = applyAudioCommand(withCue, {
      type: 'cue.set',
      id: 'hit',
      at: cueAt,
      label: 'Beat',
    });
    cueAt.time.value = 0;
    expect(changed.cues).toEqual([{ id: 'hit', at: timeline(20), label: 'Beat' }]);
    expect(withCue.cues[0].at).toEqual(timeline(15));
    expect(applyAudioCommand(changed, { type: 'cue.remove', id: 'hit' }).cues).toEqual([]);
  });

  const offGrid = { space: 'timeline' as const, time: time(1, 96000) };
  const badEdits: [string, AudioCommand, string][] = [
    [
      'fractional clip placement',
      { ...clip, id: 'other', start: offGrid },
      'between source samples',
    ],
    [
      'fractional source in',
      { ...clip, id: 'other', source: source(0.5, 200) },
      'Invalid audio source range',
    ],
    [
      'fractional source out',
      { type: 'clip.trim', id: 'clip', source: source(0, 2.5) },
      'Invalid audio source range',
    ],
    [
      'unsafe source sample',
      { type: 'clip.trim', id: 'clip', source: source(0, 2 ** 53) },
      'Invalid audio source range',
    ],
    [
      'empty trim',
      { type: 'clip.trim', id: 'clip', source: source(40, 40) },
      'Invalid audio source range',
    ],
    [
      'outside the source',
      { type: 'clip.trim', id: 'clip', source: source(0, 201) },
      'Invalid audio source range',
    ],
    [
      'fractional move',
      { type: 'clip.move', id: 'clip', start: offGrid },
      'between source samples',
    ],
    [
      'negative move',
      { type: 'clip.move', id: 'clip', start: timeline(-1) },
      'Invalid audio timeline position',
    ],
    [
      'overflowing inferred end',
      { type: 'clip.move', id: 'clip', start: timeline(Number.MAX_SAFE_INTEGER) },
      'Time overflow',
    ],
    [
      'fractional fade',
      { type: 'clip.fade', id: 'clip', fade: { inFrames: 0.5, outFrames: 0 } },
      'Invalid audio fade',
    ],
    [
      'overlong fades',
      { type: 'clip.fade', id: 'clip', fade: { inFrames: 105, outFrames: 96 } },
      'Invalid audio fade',
    ],
    [
      'fractional cue',
      { type: 'cue.set', id: 'cue', at: offGrid, label: 'Cue' },
      'between source samples',
    ],
    [
      'nonfinite gain',
      { type: 'clip.gain-pan', id: 'clip', gain: Infinity, pan: 0 },
      'Invalid audio gain',
    ],
    [
      'out-of-range pan',
      { type: 'clip.gain-pan', id: 'clip', gain: 1, pan: -1.01 },
      'Invalid audio pan',
    ],
    [
      'missing stem',
      { type: 'clip.set-stem', id: 'clip', stemId: 'unassigned' },
      'Unknown audio stem',
    ],
    ['duplicate clip', clip, 'Duplicate audio clip ID'],
  ];

  it.each(badEdits)('rejects %s without changing the document', (_label, command, error) => {
    const document = applyAudioCommand(audioFixture().document, clip);
    const snapshot = JSON.stringify(document);
    expect(() => applyAudioCommand(document, command)).toThrow(error);
    expect(JSON.stringify(document)).toBe(snapshot);
  });

  it('rejects a trim that would cut across existing fades', () => {
    const document = applyAudioCommand(audioFixture().document, clip);
    const faded = applyAudioCommand(document, {
      type: 'clip.fade',
      id: 'clip',
      fade: { inFrames: 30, outFrames: 40 },
    });
    expect(() =>
      applyAudioCommand(faded, { type: 'clip.trim', id: 'clip', source: source(50, 100) }),
    ).toThrow('Invalid audio fade');
  });
});

describe('Audio and Video PCM compatibility', () => {
  it('feeds imported PCM and exact clip mapping through the existing Video paths', () => {
    const { document, pcm } = audioFixture();
    const placed = applyAudioCommand(document, {
      ...clip,
      start: timeline(24),
      source: source(25, 172),
    });
    const mapping: Mapping = audioClipMapping(placed.clips[0], document.sources[0]);
    const window: PcmWindow = pcm;
    expect(mapping.sourceStart).toEqual(time(25, 44100));
    expect(sourceAt(mapping, mapping.start)).toEqual(time(25, 44100));
    expect(() => sourceAt(mapping, mapping.end)).toThrow('Outside clip');
    const span = sampleSpan(mapping, PCM_MIX_RATE);
    expect(span).toEqual({ first: 24, end: 184 });
    const boundary: SourceBoundary = {
      mode: 'edge-hold-v0',
      valid: { start: time(0), end: time(200, 44100) },
    };
    const collector = new WindowCollector({ first: 0, end: 200, rate: 44100, channels: 2 });
    collector.push(window);
    const decoded = collector.finish();
    const rendered = renderPcm(
      mapping,
      span.first,
      span.end,
      PCM_MIX_RATE,
      decoded,
      new AbortController().signal,
      boundary,
    );
    expect(rendered).toEqual({
      first: 24,
      rate: 48000,
      planes: [new Float32Array(160).fill(0.25), new Float32Array(160).fill(-0.5)],
    });
    expect(prepare(mapping, span.first, span.end, PCM_MIX_RATE, decoded, boundary).channels).toBe(
      2,
    );
  });

  it('preserves the exact derived timeline endpoint of a one-frame 44.1 kHz clip', () => {
    const { document } = audioFixture();
    const placed = applyAudioCommand(document, {
      ...clip,
      start: timeline(1),
      source: source(0, 1),
    });
    const mapping = audioClipMapping(placed.clips[0], document.sources[0]);
    expect(mapping.end).toEqual(time(307, 7056000));
    expect(sampleSpan(mapping, PCM_MIX_RATE)).toEqual({ first: 1, end: 3 });
  });
});
