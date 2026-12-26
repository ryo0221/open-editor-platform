import { EditorSession } from '@editor-platform/editor-core';
import { describe, expect, it } from 'vitest';
import { applyAudioCommand } from './audio/commands';
import { createAudioDocument } from './audio/model';
import {
  migrateVideoV3,
  resolveVideoV4,
  type VideoContentV3,
  type VideoContentV4,
  readFilmJson,
  time,
  videoCommandV3,
} from './index';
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
    expect(readFilmJson('{"schema":"video-core-prototype-v5"}')).toMatchObject({
      code: 'unsupported-schema',
    });
    const body = fixture();
    body.sequence.clips[0].trackId = 'missing';
    expect(readFilmJson(JSON.stringify(body))).toMatchObject({ code: 'invalid-content' });
  });
});

it('keeps pinned image and caption references with an Animation snapshot', () => {
  const body = fixture();
  const still = { assetId: 'still', sha256: '1'.repeat(64), byteLength: 2000 };
  const font = { assetId: 'font', sha256: '2'.repeat(64), byteLength: 17000000 };
  body.sources.push(
    {
      id: 'pic',
      kind: 'image',
      asset: still,
      mime: 'image/png',
      width: 320,
      height: 180,
      orientation: 1,
    },
    {
      id: 'typeface',
      kind: 'font',
      asset: font,
      fontProfile: 'noto-cjk-jp-2.004',
      weight: 'regular',
    },
  );
  const placement = {
    trackId: 'visual',
    sourceIn: time(0),
    sourceOut: time(1),
    duration: time(1),
    rate: time(1),
  };
  body.sequence.clips.push(
    { ...placement, id: 'opening', kind: 'image', sourceId: 'pic', start: time(0) },
    {
      ...placement,
      id: 'credits',
      kind: 'caption',
      sourceId: 'typeface',
      text: '字幕',
      start: time(3),
      style: { x: 0, y: 0.8, width: 1, height: 0.2, size: 0.04, color: '#ffffff', align: 'center' },
    },
  );
  expect(readFilmJson(JSON.stringify(body))).toEqual({ ok: true, content: body });
  for (const source of body.sources) {
    expect(readFilmJson(JSON.stringify({ ...body, sources: [source] }))).toMatchObject({
      ok: false,
      code: 'invalid-content',
      message: expect.stringMatching(/Missing (title font|image source)/),
    });
  }
});

it('keeps nonzero presentation origins, rational frame rates and audio sample origins', () => {
  const body = fixture();
  body.sequence.frameRate = time(30000, 1001);
  body.sequence.tracks.push({ id: 'sound', kind: 'audio', locked: false, enabled: true });
  body.sources.push({
    id: 'movie',
    asset: { assetId: 'movie', sha256: 'a'.repeat(64), byteLength: 12345 },
    streams: [
      {
        id: 'avc',
        kind: 'video',
        presentationOrigin: time(1),
        timebase: time(1, 90000),
        startPts: 0,
        endPts: 180000,
      },
      {
        id: 'aac',
        kind: 'audio',
        presentationOrigin: time(1),
        sampleOrigin: time(1, 10),
        sampleRate: 48000,
        sampleCount: 96000,
        validity: { start: time(1, 10), end: time(21, 10) },
      },
    ],
  });
  const placement = {
    sourceId: 'movie',
    start: time(3),
    sourceIn: time(11, 10),
    sourceOut: time(21, 10),
    duration: time(1),
  };
  body.sequence.clips.push(
    {
      ...placement,
      id: 'video-clip',
      kind: 'video',
      streamId: 'avc',
      trackId: 'visual',
      rate: time(1),
    },
    {
      ...placement,
      id: 'audio-clip',
      kind: 'audio',
      streamId: 'aac',
      trackId: 'sound',
      gain: 0.5,
      fade: {
        start: placement.sourceIn,
        end: placement.sourceOut,
        in: time(1, 10),
        out: time(1, 10),
      },
    },
  );
  expect(readFilmJson(JSON.stringify(body))).toEqual({ ok: true, content: body });
  const clip = body.sequence.clips[0];
  if (clip.kind !== 'animation') throw Error('Fixture');
  const session = new EditorSession<VideoContentV3 | VideoContentV4>(body);
  const resolve = () => clip.embed;
  session.execute(migrateVideoV3(body, resolve));
  const result = readFilmJson(JSON.stringify(session.content), resolve);
  if (!result.ok || result.content.schema !== 'video-core-prototype-v4') throw Error('Reopen');
  expect(result.content.sequence.clips[1]).toMatchObject({
    sourceIn: time(1, 10),
    sourceOut: time(11, 10),
  });
  expect(result.content.sequence.clips[2]).toMatchObject({
    fade: { start: time(1, 10), end: time(11, 10) },
  });
  expect(resolveVideoV4(result.content, resolve)).toEqual(body);
  const audio = result.content.sequence.clips[2];
  if (audio.kind !== 'audio') throw Error('Fixture');
  audio.fade.in = time(1, 96000);
  expect(readFilmJson(JSON.stringify(result.content), resolve)).toMatchObject({
    ok: false,
    code: 'invalid-content',
  });
  expect(readFilmJson(JSON.stringify({ ...body, sources: [] }))).toMatchObject({
    ok: false,
    code: 'invalid-content',
  });
});
