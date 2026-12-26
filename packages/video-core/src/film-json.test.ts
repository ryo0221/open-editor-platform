import { EditorSession } from '@editor-platform/editor-core';
import { describe, expect, it } from 'vitest';
import { applyAudioCommand } from './audio/commands';
import { createAudioDocument } from './audio/model';
import { readFilmJson, time, videoCommandV3 } from './index';
import { fixture } from './v3/fixture.test-support';

describe('native film JSON', () => {
  it.each([0, 1, 2, 3])('preserves the v%i discriminator', (version) => {
    const body = fixture();
    body.sequence.clips = [];
    const input = { ...body, schema: 'video-core-prototype-v' + version };
    expect(readFilmJson(JSON.stringify(input))).toEqual({ ok: true, content: input });
  });

  it('reopens a timeline edit with the original snapshot and supports another edit', () => {
    const session = new EditorSession(fixture());
    const move = videoCommandV3({ type: 'move', clipId: 'animation-clip', delta: time(1) });
    session.execute(move);
    const result = readFilmJson(JSON.stringify(session.content));
    if (!result.ok || result.content.schema !== 'video-core-prototype-v3') throw Error('Reopen');
    expect(result.content).toEqual(session.content);
    const reopened = new EditorSession(result.content);
    reopened.execute(move);
    expect(reopened.content.sequence.clips[0].start).toEqual(time(3));
    reopened.undo();
    expect(reopened.content).toEqual(session.content);
    reopened.redo();
    expect(reopened.content.sequence.clips[0].start).toEqual(time(3));
  });

  it('preserves B1 sample ranges, gain, pan and fades and rejects dangling sources', () => {
    const base = applyAudioCommand(createAudioDocument(), {
      type: 'stem.add',
      id: 'voice',
      name: 'Voice',
    });
    const content = applyAudioCommand(
      {
        ...base,
        sources: [{ id: 'wav', sampleRate: 44100, channels: 2, bitDepth: 24, frameCount: 44100 }],
      },
      {
        type: 'clip.add',
        id: 'clip',
        sourceId: 'wav',
        stemId: 'voice',
        start: { space: 'timeline', time: time(1, 48000) },
        source: { space: 'source-media', start: 1, end: 44100 },
      },
    );
    const mixed = applyAudioCommand(content, {
      type: 'clip.gain-pan',
      id: 'clip',
      gain: 1.5,
      pan: -0.25,
    });
    const edited = applyAudioCommand(mixed, {
      type: 'clip.fade',
      id: 'clip',
      fade: { inFrames: 5, outFrames: 20 },
    });
    expect(readFilmJson(JSON.stringify(edited))).toEqual({ ok: true, content: edited });
    for (const patch of [
      { sources: [] },
      { stems: [] },
      { clips: [...edited.clips, ...edited.clips] },
      { clips: [{ ...edited.clips[0], pan: -2 }] },
      { sources: [{ ...edited.sources[0], channels: 0 }] },
      { extra: true },
    ])
      expect(readFilmJson(JSON.stringify({ ...edited, ...patch }))).toMatchObject({
        ok: false,
        code: 'invalid-content',
      });
  });

  it('rejects malformed, oversized, incompatible and broken inputs without upgrading', () => {
    expect(readFilmJson('{')).toMatchObject({ code: 'invalid-json' });
    expect(readFilmJson(' '.repeat(8 * 1024 * 1024 + 1))).toMatchObject({ code: 'input-limit' });
    expect(readFilmJson('{"schema":"video-core-prototype-v4"}')).toMatchObject({
      code: 'unsupported-schema',
    });
    const body = fixture();
    body.sequence.clips[0].trackId = 'missing';
    expect(readFilmJson(JSON.stringify(body))).toMatchObject({ code: 'invalid-content' });
  });
});
