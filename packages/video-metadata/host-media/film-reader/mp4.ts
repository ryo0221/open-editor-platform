import { sampleIndex } from '@editor-platform/video-core';
import { inspectFilmMp4Tracks } from '../mp4-probe';
import { Mp4Reader, one, type Box } from '../mp4-boxes';
// @ts-expect-error The shared JavaScript index has no declaration.
import { mp4Index } from '../mp4-index.mjs';
import {
  checkDimensions,
  MAX_PACKET_BYTES,
  requireMedia,
  type AudioTrack,
  type FilmTracks,
  type PacketBytes,
  type VideoTrack,
} from './tracks';

interface IndexedSample extends PacketBytes {
  pts: number;
  dts: number;
  duration: number;
}
interface IndexedTrack {
  id: number;
  scale: number;
  samples: IndexedSample[];
}

function checkPayload(samples: IndexedSample[], media: Box[]) {
  let end = 0;
  let range = 0;
  for (const { offset, size } of samples.sort((a, b) => a.offset - b.offset)) {
    while (range < media.length && offset >= media[range].end) range++;
    const box = media[range];
    requireMedia(
      offset >= end && box && offset >= box.data && offset + size <= box.end,
      'MP4 packet outside disjoint mdat coverage',
    );
    end = offset + size;
  }
}

function sampleTable(r: Mp4Reader, track: Box) {
  const table = ['mdia', 'minf', 'stbl'].reduce((box, type) => one(r.children(box), type), track);
  return r.children(table);
}

function avcPacket(bytes: Uint8Array, packet: IndexedSample, width: number, key: boolean) {
  const end = packet.offset + packet.size;
  let at = packet.offset;
  let idr = false;
  let picture = false;
  while (at < end) {
    requireMedia(at + width < end, 'Truncated AVC NAL length');
    let length = 0;
    for (let i = 0; i < width; i++) length = length * 256 + bytes[at++];
    requireMedia(length > 0 && at + length <= end && !(bytes[at] & 0x80), 'Invalid AVC NAL');
    const type = bytes[at] & 31;
    if (type === 5) idr = true;
    if (type === 1 || type === 5) picture = true;
    at += length;
  }
  requireMedia(picture && idr === key, 'AVC sync sample must match an IDR picture');
}

function videoTrack(r: Mp4Reader, table: Box[], entry: Box, samples: IndexedSample[]) {
  const width = r.view.getUint16(entry.data + 24);
  const height = r.view.getUint16(entry.data + 26);
  checkDimensions(width, height);
  const avc = one(r.boxes(entry.data + 78, entry.end), 'avcC');
  const description = r.bytes.slice(avc.data, avc.end);
  const lengthWidth = (description[4] & 3) + 1;
  requireMedia(lengthWidth !== 3, 'Unsupported AVC NAL length width');
  const sync = table.find((box) => box.type === 'stss');
  const keys = new Set<number>();
  if (sync) {
    const count = r.u32(sync, sync.data + 4);
    for (let i = 0; i < count; i++) keys.add(r.u32(sync, sync.data + 8 + i * 4) - 1);
  }
  const codec =
    'avc1.' +
    Array.from(description.slice(1, 4), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return {
    config: {
      codec,
      codedWidth: width,
      codedHeight: height,
      description,
      hardwareAcceleration: 'prefer-software',
    } satisfies VideoDecoderConfig,
    packets: samples.map((sample, i) => {
      const key = !sync || keys.has(i);
      avcPacket(r.bytes, sample, lengthWidth, key);
      return { ...sample, key };
    }),
  };
}

function aacDescription(r: Mp4Reader, entry: Box) {
  const esds = one(r.boxes(entry.data + 28, entry.end), 'esds');
  // The shared profile has checked the descriptor hierarchy and AAC object type.
  const payload = (at: number, tag: number) => {
    requireMedia(r.bytes[at++] === tag, 'AAC descriptor tag');
    let size = 0;
    let byte: number;
    do {
      requireMedia(at < esds.end, 'Truncated AAC descriptor');
      byte = r.bytes[at++];
      size = size * 128 + (byte & 127);
    } while (byte & 128);
    requireMedia(size <= esds.end - at, 'Invalid AAC descriptor size');
    return { at, size };
  };
  const es = payload(esds.data + 4, 3);
  const config = payload(es.at + 3, 4);
  const asc = payload(config.at + 13, 5);
  requireMedia((r.bytes[asc.at + 1] & 7) === 0, 'Unsupported AAC-LC frame configuration');
  return r.bytes.slice(asc.at, asc.at + asc.size);
}

export async function demuxMp4(
  original: Blob,
  bytes: Uint8Array<ArrayBuffer>,
  signal: AbortSignal,
): Promise<FilmTracks> {
  const r = new Mp4Reader(bytes);
  const roots = r.boxes(0, bytes.length);
  const admitted = await inspectFilmMp4Tracks(original, signal);
  const { tracks } = mp4Index(bytes.buffer, {
    sourceProfile: 'baseline',
    maximumSampleBytes: MAX_PACKET_BYTES,
    fileBytes: bytes.length,
  }) as { tracks: IndexedTrack[] };
  checkPayload(
    tracks.flatMap((track) => track.samples),
    roots.filter((b) => b.type === 'mdat'),
  );
  const trackBoxes = r.children(one(roots, 'moov')).filter((box) => box.type === 'trak');
  requireMedia(
    new Set(tracks.map((track) => track.id)).size === tracks.length,
    'Duplicate MP4 track ID',
  );

  let video: VideoTrack | undefined;
  let audio: AudioTrack | undefined;
  for (const [i, track] of admitted.entries()) {
    const { samples, id, scale } = tracks[i];
    const table = sampleTable(r, trackBoxes[i]);
    const stsd = one(table, 'stsd');
    const entry = one(r.boxes(stsd.data + 8, stsd.end), track.kind === 'video' ? 'avc1' : 'mp4a');
    const window = {
      id: String(id),
      mediaStart: track.mediaStart,
      mediaEnd: track.mediaEnd,
      presentationStart: track.presentationStart,
    };
    if (track.kind === 'video') {
      video = { ...window, timescale: scale, ...videoTrack(r, table, entry, samples) };
    } else {
      const firstSample = sampleIndex(track.mediaStart, scale);
      const endSample = sampleIndex(track.mediaEnd, scale);
      requireMedia(
        firstSample >= 0 &&
          endSample > firstSample &&
          samples.every(
            ({ pts, dts, duration }, i) =>
              pts === dts && (duration === 1024 || (i === samples.length - 1 && duration < 1024)),
          ),
        'Unsupported AAC packet clock or edit',
      );
      audio = {
        ...window,
        firstSample,
        sampleCount: endSample - firstSample,
        config: {
          codec: 'mp4a.40.2',
          sampleRate: scale,
          numberOfChannels: track.channels!,
          description: aacDescription(r, entry),
        },
        packets: samples.map(({ offset, size, dts }) => ({
          offset,
          size,
          start: dts,
          frames: 1024,
        })),
      };
    }
  }
  requireMedia(video, 'MP4 requires one AVC video track');
  signal.throwIfAborted();
  return { container: 'mp4', video, audio };
}
