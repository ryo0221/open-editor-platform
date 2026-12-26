import { add, compare, time, type VideoContent } from '@editor-platform/video-core';
import { prepareImportSetV1 } from '../file-source/import-v1';
import { filmProbeV1 } from '../file-source/probe-v1';
import { filmProbe, prepareImportSet } from '../import';
import type { FilmFrame } from './decode';
import { openFilmReader, probeFilm } from './reader';

interface VideoReference {
  pts: number;
  key: number;
  sha256: string;
}

interface Fixture {
  name: string;
  sha256: string;
  rate: number;
  channels: number;
  size: [number, number];
  sampleStart: number;
  samplesPerChannel: number;
  pcmSha256: string;
  videoTimebase: string;
  frames: VideoReference[];
  presentationStreams: { start_pts: number; time_base: string }[];
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function rejects(action: () => Promise<unknown>, diagnostic: string) {
  try {
    await action();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    check(message.includes(diagnostic), 'Expected ' + diagnostic + ' but got ' + message);
    return message;
  }
  throw new Error('Input unexpectedly accepted, expected ' + diagnostic);
}

async function load(name: string) {
  const result = await fetch('/fixture/' + name);
  check(result.ok, 'Missing fixture ' + name);
  return result.blob();
}

async function sha256(bytes: ArrayBuffer) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (v) =>
    v.toString(16).padStart(2, '0'),
  ).join('');
}

async function hashFrame({ frame }: FilmFrame) {
  try {
    check(frame.format === 'I420', 'Expected an I420 WebCodecs frame');
    const bytes = new Uint8Array(frame.allocationSize());
    await frame.copyTo(bytes);
    return await sha256(bytes.buffer);
  } finally {
    frame.close();
  }
}

function clock(value: number, timebase: string) {
  const [numerator, denominator] = timebase.split('/').map(Number);
  return time(value * numerator, denominator);
}

async function nativeSeek(original: Blob, format: string, at: number) {
  const player = document.createElement('video');
  const url = URL.createObjectURL(new Blob([original], { type: 'video/' + format }));
  const waitFor = (event: string) =>
    new Promise<void>((resolve, reject) => {
      const options = { once: true, signal: AbortSignal.timeout(5000) };
      options.signal.addEventListener(
        'abort',
        () => reject(new Error('Native player timeout for ' + event)),
        { once: true },
      );
      player.addEventListener(event, () => resolve(), options);
      player.addEventListener('error', () => reject(new Error(player.error?.message)), options);
    });
  try {
    player.muted = true;
    const loaded = waitFor('loadeddata');
    player.src = url;
    await loaded;
    check(player.videoWidth > 0 && player.videoHeight > 0, 'Native player has no image');
    const seeked = waitFor('seeked');
    player.currentTime = at;
    await seeked;
    check(Math.abs(player.currentTime - at) < 0.001, 'Native player seek time mismatch');
  } finally {
    player.removeAttribute('src');
    player.load();
    URL.revokeObjectURL(url);
  }
}

async function checkFixture(ref: Fixture) {
  const signal = new AbortController().signal;
  const original = await load(ref.name);
  check((await sha256(await original.arrayBuffer())) === ref.sha256, 'Fixture bytes changed');
  const reader = await openFilmReader(original, signal);
  const { video, audio } = reader.metadata;
  check(
    video.width === ref.size[0] &&
      video.height === ref.size[1] &&
      compare(
        video.presentationStart,
        clock(ref.presentationStreams[0].start_pts, ref.presentationStreams[0].time_base),
      ) === 0,
    'Video dimensions or presentation start differ from ffprobe',
  );
  check(
    audio &&
      audio.channels === ref.channels &&
      audio.sampleRate === ref.rate &&
      audio.firstSample === ref.sampleStart &&
      audio.sampleCount === ref.samplesPerChannel,
    'Audio clock or validity differs from independent reference',
  );
  const legacy = await filmProbe.inspect(original, signal);
  const versioned = await filmProbeV1.inspect(original, signal);
  check(
    legacy.streams.length === 2 &&
      versioned.streams.length === 2 &&
      compare(legacy.streams[0].presentationStart, video.presentationStart) === 0 &&
      compare(versioned.streams[1].mediaStart, audio.mediaStart) === 0,
    'Host original probes differ from film reader',
  );
  const initialContent: VideoContent = {
    schema: 'video-core-prototype-v0',
    sources: [],
    sequence: {
      id: 'sequence',
      duration: time(0),
      frameRate: time(24),
      clips: [],
      tracks: [
        { id: 'visual', kind: 'visual', locked: false, enabled: true },
        { id: 'audio', kind: 'audio', locked: false, enabled: true },
      ],
    },
  };
  const asset = { assetId: 'fixture', sha256: ref.sha256, byteLength: original.size };
  const imported = prepareImportSet(initialContent, legacy, asset, 'source');
  const importedV1 = prepareImportSetV1(
    {
      schema: 'video-core-prototype-v1',
      sources: [],
      sequence: { ...initialContent.sequence, clips: [] },
    },
    versioned,
    asset,
    'source',
  );
  const audioV1 = importedV1.sources[0].streams.find((s) => s.kind === 'audio');
  check(
    imported.sequence.clips.length === 2 &&
      importedV1.sequence.clips.length === 2 &&
      audioV1 &&
      compare(audioV1.validity.start, audio.mediaStart) === 0 &&
      compare(audioV1.validity.end, audio.mediaEnd) === 0,
    'Film import did not preserve the selected audio window',
  );
  let frames = 0;
  const frameClocks: { pts: number; timescale: number; duration: number }[] = [];
  for await (const frame of reader.readVideo(signal)) {
    const actual = await hashFrame(frame);
    const expected = ref.frames[frames++];
    check(expected?.sha256 === actual, 'Independent video frame mismatch at ' + (frames - 1));
    check(
      compare(time(frame.pts, frame.timescale), clock(expected.pts, ref.videoTimebase)) === 0,
      'Raw video PTS differs from ffprobe at frame ' + (frames - 1),
    );
    const { pts, timescale, duration } = frame;
    frameClocks.push({ pts, timescale, duration });
  }
  check(frames === ref.frames.length, 'Video frame count differs');
  for (let i = frames - 1; i >= 0; i--) {
    const { pts, timescale, duration } = frameClocks[i];
    const at = add(time(pts, timescale), time(duration, 2 * timescale));
    const frame = await reader.seekVideo(at, signal);
    const actual = await hashFrame(frame);
    check(
      actual === ref.frames[i].sha256 && frame.pts === pts,
      'Video seek mismatch at frame ' + i,
    );
  }
  await rejects(() => reader.seekVideo(video.mediaEnd, signal), 'outside selected video interval');

  const raw = await (await load(ref.name + '.f32')).arrayBuffer();
  check((await sha256(raw)) === ref.pcmSha256, 'Reference PCM bytes changed');
  const reference = new Float32Array(raw);
  const first = audio.firstSample;
  const end = first + audio.sampleCount;
  const full = await reader.readAudio(first, end, signal);
  let maxPcmError = 0;
  let audioSeeks = 0;
  const tolerance = 0.00001;
  for (let limit = end; limit > first; limit -= 4093) {
    const start = Math.max(first, limit - 4093);
    const selected = await reader.readAudio(start, limit, signal);
    audioSeeks++;
    for (let ch = 0; ch < audio.channels; ch++) {
      for (let i = start; i < limit; i++) {
        const value = full.planes[ch][i - first];
        const expected = reference[(i - first) * audio.channels + ch];
        const difference = Math.abs(value - expected);
        check(
          Number.isFinite(difference) && difference <= tolerance,
          'Independent PCM difference at ' + i + ' channel ' + ch + '. ' + difference,
        );
        check(selected.planes[ch][i - start] === value, 'Sample-range seek mismatch at ' + i);
        maxPcmError = Math.max(maxPcmError, difference);
      }
    }
  }
  await rejects(
    () => reader.readAudio(first - 1, first + 1, signal),
    'outside source sample interval',
  );
  await rejects(() => reader.readAudio(end, end + 1, signal), 'outside source sample interval');

  const cancelled = new AbortController();
  cancelled.abort(new Error('fixture cancelled'));
  await rejects(() => openFilmReader(original, cancelled.signal), 'fixture cancelled');
  await rejects(() => reader.seekVideo(video.mediaStart, cancelled.signal), 'fixture cancelled');
  await rejects(() => reader.readAudio(first, end, cancelled.signal), 'fixture cancelled');
  const abortAudio = new AbortController();
  const pendingAudio = reader.readAudio(first, end, abortAudio.signal);
  abortAudio.abort(new Error('cancelled during audio decode'));
  await rejects(() => pendingAudio, 'cancelled during audio decode');
  await reader.readAudio(first, first + 1, signal);
  const abortVideo = new AbortController();
  const pendingVideo = reader.seekVideo(video.mediaStart, abortVideo.signal);
  abortVideo.abort(new Error('cancelled during video decode'));
  await rejects(() => pendingVideo, 'cancelled during video decode');
  const iterator = reader.readVideo(signal);
  const initial = await iterator.next();
  check(!initial.done, 'Missing initial video frame');
  await hashFrame(initial.value);
  await rejects(() => reader.seekVideo(video.mediaStart, signal), 'already active');
  await iterator.return(undefined);
  const afterClose = await reader.seekVideo(video.mediaStart, signal);
  await hashFrame(afterClose);

  const native = ref.frames.length === 24;
  if (native) await nativeSeek(original, reader.metadata.container, 0.63);
  return {
    name: ref.name,
    nativePlayerSeek: native ? 'PASS' : 'NOT RUN',
    frames,
    frameSeeks: frames,
    frameBytes: 'bit-exact I420 vs independent decoder',
    rawFirstVideoPts: time(frameClocks[0].pts, frameClocks[0].timescale),
    videoPresentationStart: video.presentationStart,
    audioFirstSample: first,
    audioPresentationStart: audio.presentationStart,
    samplesPerChannel: audio.sampleCount,
    audioSeeks,
    maxPcmError,
    tolerance,
    seekPcm: 'bit-exact vs full WebCodecs decode',
  };
}

async function checkInvalid(name: string, diagnostic: string) {
  const original = await load(name);
  const signal = new AbortController().signal;
  return rejects(async () => {
    if (name === 'broken-aac.mp4') {
      const reader = await openFilmReader(original, signal);
      const audio = reader.metadata.audio!;
      await reader.readAudio(audio.firstSample, audio.firstSample + audio.sampleCount, signal);
    } else {
      await probeFilm(original, signal);
    }
  }, diagnostic);
}

export const filmChecks = { checkFixture, checkInvalid };
Object.assign(globalThis, { filmChecks });
