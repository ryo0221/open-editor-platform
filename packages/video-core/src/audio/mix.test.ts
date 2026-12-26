import { expect, it } from 'vitest';
import { time } from '../time';
import { wavFixture } from '../pcm/wav.test-support';
import {
  applyAudioCommand,
  createAudioDocument,
  importAudioWav,
  mixAudioWindow,
  type AudioMixRequest,
} from './index';

function fixture(rate: 44100 | 48000 = 48000) {
  const { document, pcm } = importAudioWav(
    createAudioDocument(),
    'source',
    wavFixture(16, rate, 1, Array(512).fill(8192)),
  );
  let doc = document;
  for (const id of ['left', 'right']) {
    doc = applyAudioCommand(doc, { type: 'stem.add', name: id, id });
    doc = applyAudioCommand(doc, {
      type: 'clip.add',
      id,
      stemId: id,
      sourceId: 'source',
      start: { space: 'timeline', time: time(id === 'left' ? 2 : 4, 48000) },
      source: { space: 'source-media', start: 17, end: 25 },
    });
    doc = applyAudioCommand(doc, {
      type: 'clip.gain-pan',
      id,
      pan: id === 'left' ? -1 : 0.5,
      gain: id === 'left' ? 2 : 1,
    });
  }
  doc = applyAudioCommand(doc, {
    type: 'clip.fade',
    id: 'left',
    fade: { inFrames: 2, outFrames: 2 },
  });
  const request: AudioMixRequest = {
    first: 0,
    end: 14,
    signal: new AbortController().signal,
    read: (s, first, end) => ({
      first,
      rate: s.sampleRate,
      planes: pcm.planes.map((p) => p.subarray(first, end)),
    }),
  };
  return { doc, request };
}

it('mixes overlapping stems with absolute cuts, fades and linear balance after reload', () => {
  const { doc, request } = fixture();
  const {
    planes: [l, r],
  } = mixAudioWindow(JSON.parse(JSON.stringify(doc)), request);
  expect(Array.from(l!)).toEqual([
    0, 0, 0, 0.25, 0.625, 0.625, 0.625, 0.625, 0.625, 0.375, 0.125, 0.125, 0, 0,
  ]);
  expect(Array.from(r!)).toEqual([
    0, 0, 0, 0, 0.25, 0.25, 0.25, 0.25, 0.25, 0.25, 0.25, 0.25, 0, 0,
  ]);
  expect(Array.from(mixAudioWindow(doc, { ...request, stemId: 'left' }).planes[1]!)).toEqual(
    Array(14).fill(0),
  );
});

it('seeks to fractional 44.1 kHz fade positions without restarting a ramp', () => {
  const { doc, request } = fixture(44100);
  const full = mixAudioWindow(doc, request);
  expect(full.planes[0]![3]).toBeCloseTo((0.25 * 44100) / 48000, 6);
  expect(full.planes[1]![12]).toBe(0.25);
  expect(full.planes[1]![13]).toBe(0);
  for (let i = 0; i < 14; i++) {
    const step = mixAudioWindow(doc, { ...request, first: i, end: i + 1 });
    expect(step.planes.map((p) => p[0])).toEqual(full.planes.map((p) => p[i]));
  }
});

it('rejects missing coverage, unknown stems, revocation and oversized output', () => {
  const { doc, request } = fixture();
  expect(() => mixAudioWindow(doc, { ...request, stemId: 'missing' })).toThrow(/stem/);
  expect(() => mixAudioWindow(doc, { ...request, end: 4097 })).toThrow(/range/);
  expect(() =>
    mixAudioWindow(doc, { ...request, read: () => ({ first: 0, rate: 48000, planes: [] }) }),
  ).toThrow(/coverage/);
  const controller = new AbortController();
  expect(() =>
    mixAudioWindow(doc, {
      ...request,
      signal: controller.signal,
      read: (...args) => {
        controller.abort(Error('revoked'));
        return request.read(...args);
      },
    }),
  ).toThrow(/revoked/);
});
