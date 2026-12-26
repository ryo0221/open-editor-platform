import { compare, indexMediaFrames, time, type Time } from '@editor-platform/video-core';
import { decodeAudio, decodeGop, paddedDimension, type FilmFrame } from './decode';
import { demuxMp4 } from './mp4';
import { MAX_FILM_BYTES, requireMedia, type FilmTracks } from './tracks';
import { demuxWebm } from './webm';

function openIndex(tracks: FilmTracks) {
  const video = tracks.video;
  const index = indexMediaFrames(video.packets, video.timescale);
  const { codedWidth, codedHeight } = video.config;
  requireMedia(codedWidth && codedHeight, 'Missing film video dimensions');
  for (const [i, start] of index.groups.entries()) {
    const length = (index.groups[i + 1] ?? video.packets.length) - start;
    requireMedia(
      length <= 128 &&
        length * paddedDimension(codedWidth) * paddedDimension(codedHeight) <= 32_000_000,
      'Film video GOP exceeds decoder quota',
    );
    if (i > 0) {
      const previous = index.groups[i - 1];
      requireMedia(
        video.packets
          .slice(previous, start)
          .every(({ pts, duration }) => pts + duration <= video.packets[start].pts),
        'Unsupported video GOP crossing a sync boundary',
      );
    }
    const end = index.groups[i + 1] ?? video.packets.length;
    requireMedia(
      video.packets.slice(start, end).every(({ pts }) => pts >= video.packets[start].pts),
      'Unsupported video frame before its GOP restart',
    );
  }
  return index;
}

async function inspectFilm(original: Blob, signal: AbortSignal) {
  signal.throwIfAborted();
  requireMedia(original.size > 0 && original.size <= MAX_FILM_BYTES, 'Film original byte quota');
  const bytes = new Uint8Array(await original.arrayBuffer());
  signal.throwIfAborted();
  const webm = bytes.length >= 4 && new DataView(bytes.buffer).getUint32(0) === 0x1a45dfa3;
  const mp4 = bytes.length >= 8 && String.fromCharCode(...bytes.subarray(4, 8)) === 'ftyp';
  requireMedia(webm || mp4, 'Unsupported film container; expected WebM or MP4');
  try {
    const tracks = webm ? demuxWebm(bytes) : await demuxMp4(original, bytes, signal);
    const index = openIndex(tracks);
    signal.throwIfAborted();
    return { bytes, tracks, index };
  } catch (cause) {
    signal.throwIfAborted();
    const message = cause instanceof Error ? cause.message : String(cause);
    throw new Error((webm ? 'WebM' : 'MP4') + ' film probe rejected input. ' + message, { cause });
  }
}

function metadata({ container, video, audio }: FilmTracks) {
  return structuredClone({
    container,
    video: {
      id: video.id,
      codec: video.config.codec,
      width: video.config.codedWidth!,
      height: video.config.codedHeight!,
      timescale: video.timescale,
      mediaStart: video.mediaStart,
      mediaEnd: video.mediaEnd,
      presentationStart: video.presentationStart,
    },
    audio: audio && {
      id: audio.id,
      codec: audio.config.codec,
      sampleRate: audio.config.sampleRate,
      channels: audio.config.numberOfChannels,
      firstSample: audio.firstSample,
      sampleCount: audio.sampleCount,
      mediaStart: audio.mediaStart,
      mediaEnd: audio.mediaEnd,
      presentationStart: audio.presentationStart,
    },
  });
}

export async function probeFilm(original: Blob, signal: AbortSignal) {
  return metadata((await inspectFilm(original, signal)).tracks);
}

/** Open an immutable local original. This Host-private reader owns no URL or external process. */
export async function openFilmReader(original: Blob, signal: AbortSignal) {
  const { bytes, tracks, index } = await inspectFilm(original, signal);
  const { video, audio } = tracks;
  requireMedia(typeof VideoDecoder !== 'undefined', 'WebCodecs video decoder unavailable');
  requireMedia(
    (await VideoDecoder.isConfigSupported(video.config)).supported,
    'Unsupported WebCodecs video configuration',
  );
  signal.throwIfAborted();
  if (audio) {
    requireMedia(typeof AudioDecoder !== 'undefined', 'WebCodecs audio decoder unavailable');
    requireMedia(
      (await AudioDecoder.isConfigSupported(audio.config)).supported,
      'Unsupported WebCodecs audio configuration',
    );
    signal.throwIfAborted();
  }

  const visible = ({ pts, end }: { pts: number; end: number }) =>
    compare(time(pts, video.timescale), video.mediaEnd) < 0 &&
    compare(time(end, video.timescale), video.mediaStart) > 0;
  const groups = index.groups.map((start, i) => ({
    start,
    end: index.groups[i + 1] ?? video.packets.length,
  }));
  const all = index.frames.filter(visible);
  let readingVideo = false;
  let readingAudio = false;
  return {
    metadata: metadata(tracks),
    async *readVideo(signal: AbortSignal): AsyncGenerator<FilmFrame> {
      signal.throwIfAborted();
      requireMedia(!readingVideo, 'Film video read already active');
      readingVideo = true;
      let cursor = 0;
      try {
        for (const { start, end } of groups) {
          if (!all[cursor] || all[cursor].packet >= end) continue;
          const decoded = await decodeGop(bytes, video, start, end, signal);
          try {
            while (all[cursor]?.packet >= start && all[cursor].packet < end) {
              signal.throwIfAborted();
              const packet = all[cursor++].packet;
              const frame = decoded.get(packet)!;
              decoded.delete(packet);
              yield frame;
            }
          } finally {
            for (const { frame } of decoded.values()) frame.close();
          }
        }
      } finally {
        readingVideo = false;
      }
    },
    async seekVideo(at: Time, signal: AbortSignal): Promise<FilmFrame> {
      signal.throwIfAborted();
      requireMedia(!readingVideo, 'Film video read already active');
      requireMedia(
        compare(at, video.mediaStart) >= 0 && compare(at, video.mediaEnd) < 0,
        'Seek outside selected video interval',
      );
      const { packet, start, end } = index.locate(at);
      readingVideo = true;
      try {
        return (await decodeGop(bytes, video, start, end, signal, packet)).get(packet)!;
      } finally {
        readingVideo = false;
      }
    },
    async readAudio(start: number, end: number, signal: AbortSignal) {
      requireMedia(audio, 'Film has no audio track');
      requireMedia(!readingAudio, 'Film audio read already active');
      readingAudio = true;
      try {
        return await decodeAudio(bytes, audio, start, end, signal);
      } finally {
        readingAudio = false;
      }
    },
  };
}
