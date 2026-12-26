import { add, time } from '@editor-platform/video-core';
import {
  checkDimensions,
  MAX_PACKETS_PER_TRACK,
  MAX_PACKET_BYTES,
  requireMedia,
  type AudioPacket,
  type FilmTracks,
  type VideoPacket,
} from './tracks';
import { WebmElements, type Element } from './webm-elements';

const NS_PER_SECOND = 1_000_000_000;
const OPUS_RATE = 48000;
const SEGMENT = 0x18538067;
const CLUSTER = 0x1f43b675;
const CUES = 0x1c53bb6b;
const INFO = 0x1549a966;
const TRACKS = 0x1654ae6b;
const SIMPLE_BLOCK = 0xa3;
const BLOCK_GROUP = 0xa0;

function scaleTicks(ticks: number, scale: number) {
  const ns = ticks * scale;
  requireMedia(Number.isSafeInteger(ns), 'WebM timestamp overflow');
  return ns;
}

function opusSampleFromNanoseconds(ns: number) {
  // The container stores nanoseconds, which cannot exactly represent every 48 kHz boundary.
  const numerator = BigInt(ns) * BigInt(OPUS_RATE);
  const denominator = BigInt(NS_PER_SECOND);
  const sample = (numerator + denominator / 2n) / denominator;
  const difference = numerator - sample * denominator;
  requireMedia(
    difference >= -BigInt(OPUS_RATE) && difference <= BigInt(OPUS_RATE),
    'Opus delay or padding is outside the source sample grid',
  );
  return Number(sample);
}

function parseTrack(r: WebmElements, entry: Element) {
  const fields = r.children(entry);
  const id = r.uint(fields, 0xd7);
  const type = r.uint(fields, 0x83);
  const codec = r.text(r.field(fields, 0x86, true));
  requireMedia(
    id > 0 && !fields.some(({ id }) => [0x6d80, 0x23314f, 0x537f, 0x6624, 0x234e7a].includes(id)),
    'Unsupported WebM track encoding or clock',
  );
  if (type === 1 && codec === 'V_VP8') {
    const video = r.children(r.field(fields, 0xe0, true));
    const width = r.uint(video, 0xb0);
    const height = r.uint(video, 0xba);
    checkDimensions(width, height);
    requireMedia(
      r.uint(video, 0x53c0, 0) === 0 &&
        r.uint(video, 0x9a, 0) !== 1 &&
        r.uint(video, 0x54b0, width) === width &&
        r.uint(video, 0x54ba, height) === height &&
        [0x54aa, 0x54bb, 0x54cc, 0x54dd].every((id) => r.uint(video, id, 0) === 0) &&
        !r.field(video, 0x7670) &&
        !r.field(fields, 0x63a2),
      'Unsupported WebM VP8 display profile',
    );
    const duration = r.uint(fields, 0x23e383, 0);
    return { id, kind: 'video' as const, width, height, duration };
  }
  requireMedia(type === 2 && codec === 'A_OPUS', 'Only WebM VP8 and Opus tracks are supported');
  const audio = r.children(r.field(fields, 0xe1, true));
  const channels = r.uint(audio, 0x9f, 1);
  const rate = r.float(r.field(audio, 0xb5, true));
  const outputRate = r.field(audio, 0x78b5);
  const privateData = r.field(fields, 0x63a2, true);
  requireMedia(
    [1, 2].includes(channels) &&
      rate === OPUS_RATE &&
      (!outputRate || r.float(outputRate) === OPUS_RATE) &&
      privateData.end === privateData.data + 19 &&
      r.text({ ...privateData, end: privateData.data + 8 }) === 'OpusHead',
    'Unsupported WebM Opus header or channel mapping',
  );
  const head = privateData.data;
  const skip = r.view.getUint16(head + 10, true);
  const delay = r.uint(fields, 0x56aa, 0);
  requireMedia(
    r.bytes[head + 8] === 1 &&
      r.bytes[head + 9] === channels &&
      r.bytes[head + 18] === 0 &&
      opusSampleFromNanoseconds(delay) === skip,
    'Invalid WebM Opus configuration or CodecDelay',
  );
  const description = r.bytes.slice(head, privateData.end);
  // The indexed audio edit applies pre-skip once, using the container clock.
  description[10] = 0;
  description[11] = 0;
  return { id, kind: 'audio' as const, channels, skip, delay, description };
}

function parseBlock(r: WebmElements, element: Element, clusterTime: number) {
  const group = element.id === BLOCK_GROUP ? r.children(element) : undefined;
  const block = group ? r.field(group, 0xa1, true) : element;
  const track = r.vint(block.data, block.end);
  const offset = track.next + 3;
  requireMedia(offset < block.end, 'Truncated WebM block header or packet');
  const ticks = clusterTime + r.view.getInt16(track.next);
  const flags = r.bytes[track.next + 2];
  const padding = group && r.field(group, 0x75a2);
  const duration = group && r.field(group, 0x9b);
  requireMedia(
    !(flags & (group ? 0xf9 : 0x78)) &&
      (!group || group.every(({ id }) => [0xa1, 0x9b, 0xfb, 0x75a2].includes(id))),
    'Unsupported WebM block flags or additions',
  );
  return {
    track: track.value,
    ticks,
    key: group ? !group.some(({ id }) => id === 0xfb) : !!(flags & 0x80),
    padding: padding ? r.int(padding, true) : 0,
    duration: duration ? r.int(duration) : undefined,
    lacing: (flags >> 1) & 3,
    offset,
    end: block.end,
  };
}

function splitLaces(r: WebmElements, offset: number, end: number, lacing: number) {
  if (!lacing) return [{ offset, size: end - offset }];
  const count = r.bytes[offset++] + 1;
  requireMedia(count >= 2 && offset < end, 'Truncated WebM lace header');
  const sizes: number[] = [];
  if (lacing === 2) {
    requireMedia((end - offset) % count === 0, 'Invalid fixed WebM lace size');
    return Array.from({ length: count }, (_, i) => {
      const size = (end - offset) / count;
      return { offset: offset + i * size, size };
    });
  }
  let total = 0;
  for (let i = 0; i < count - 1; i++) {
    let size = 0;
    if (lacing === 1) {
      let byte: number;
      do {
        requireMedia(offset < end, 'Truncated Xiph lace size');
        byte = r.bytes[offset++];
        size += byte;
      } while (byte === 255);
    } else {
      const encoded = r.vint(offset, end);
      size =
        i === 0
          ? encoded.value
          : sizes[i - 1] + encoded.value - (2 ** (7 * (encoded.next - offset) - 1) - 1);
      offset = encoded.next;
    }
    requireMedia(size > 0 && size <= end - offset - total, 'Invalid WebM lace size');
    sizes.push(size);
    total += size;
  }
  sizes.push(end - offset - total);
  return sizes.map((size) => {
    const packet = { offset, size };
    offset += size;
    return packet;
  });
}

function opusFrames(r: WebmElements, offset: number, size: number) {
  const toc = r.bytes[offset];
  const config = toc >> 3;
  const perFrame =
    config >= 16
      ? 120 << (config & 3)
      : config >= 12
        ? 480 << (config & 1)
        : [480, 960, 1920, 2880][config & 3];
  const code = toc & 3;
  requireMedia(size >= (code === 3 ? 2 : 1), 'Truncated Opus packet header');
  const frames = code === 0 ? 1 : code === 3 ? r.bytes[offset + 1] & 63 : 2;
  requireMedia(frames > 0 && frames * perFrame <= 5760, 'Invalid Opus packet duration');
  return frames * perFrame;
}

function vp8Frame(r: WebmElements, packet: VideoPacket, width: number, height: number) {
  const { offset, size, key } = packet;
  requireMedia(size >= (key ? 10 : 3), 'Truncated VP8 frame header');
  const tag = r.bytes[offset] | (r.view.getUint16(offset + 1, true) << 8);
  requireMedia(
    (tag & 1) === Number(!key) && tag & 16 && tag >> 5 <= size - (key ? 10 : 3),
    'Invalid VP8 keyframe flag or first partition',
  );
  if (key)
    requireMedia(
      r.bytes[offset + 3] === 0x9d &&
        r.view.getUint16(offset + 4) === 0x012a &&
        r.view.getUint16(offset + 6, true) === width &&
        r.view.getUint16(offset + 8, true) === height,
      'Invalid VP8 keyframe signature or dimensions',
    );
}

function checkCues(
  r: WebmElements,
  cues: Element,
  videoId: number,
  keys: Map<number, { cluster: number; block: number }>,
) {
  const seen = new Set<number>();
  for (const cue of r.children(cues).filter(({ id }) => id === 0xbb)) {
    const fields = r.children(cue);
    const ticks = r.uint(fields, 0xb3);
    for (const position of fields.filter(({ id }) => id === 0xb7)) {
      const location = r.children(position);
      if (r.uint(location, 0xf7) !== videoId) continue;
      const actual = keys.get(ticks);
      requireMedia(
        !seen.has(ticks) &&
          actual &&
          actual.cluster === r.uint(location, 0xf1) &&
          actual.block === r.uint(location, 0xf0, actual.block),
        'WebM cue does not point to a verified VP8 keyframe',
      );
      seen.add(ticks);
    }
  }
}

export function demuxWebm(bytes: Uint8Array<ArrayBuffer>): FilmTracks {
  const r = new WebmElements(bytes);
  const roots = r.elements(0, bytes.length);
  const header = r.children(r.field(roots, 0x1a45dfa3, true));
  requireMedia(
    roots[0].id === 0x1a45dfa3 &&
      r.text(r.field(header, 0x4282, true)) === 'webm' &&
      r.uint(header, 0x42f7, 1) === 1 &&
      r.uint(header, 0x4285, 1) <= 4,
    'Unsupported WebM EBML document',
  );
  const segment = r.field(roots, SEGMENT, true);
  requireMedia(
    roots.every(({ id }) => [0x1a45dfa3, SEGMENT, 0xec].includes(id)),
    'Unsupported WebM root element',
  );
  const fields = r.children(segment);
  requireMedia(
    fields.every(({ id }) =>
      [CLUSTER, CUES, INFO, TRACKS, 0x114d9b74, 0x1254c367, 0xec].includes(id),
    ),
    'Unsupported WebM segment element',
  );
  const scale = r.uint(r.children(r.field(fields, INFO, true)), 0x2ad7b1, 1_000_000);
  requireMedia(scale > 0 && scale <= 1_000_000, 'Unsupported WebM timestamp scale');
  const entries = r.children(r.field(fields, TRACKS, true)).filter(({ id }) => id === 0xae);
  requireMedia(entries.length >= 1 && entries.length <= 2, 'Unsupported WebM track count');
  const tracks = entries.map((track) => parseTrack(r, track));
  const video = tracks.find((track) => track.kind === 'video');
  const audio = tracks.find((track) => track.kind === 'audio');
  requireMedia(
    video && tracks.length === (audio ? 2 : 1) && video.id !== audio?.id,
    'WebM needs one VP8 track and optional distinct Opus track',
  );

  const frames: VideoPacket[] = [];
  const audioPackets: AudioPacket[] = [];
  const keys = new Map<number, { cluster: number; block: number }>();
  let firstAudioPts = 0;
  let audioFrames = 0;
  let padding = 0;
  let previousCluster = 0;
  for (const cluster of fields.filter(({ id }) => id === CLUSTER)) {
    const blocks = r.children(cluster);
    const clusterTime = r.uint(blocks, 0xe7);
    requireMedia(clusterTime >= previousCluster, 'Unordered WebM clusters');
    previousCluster = clusterTime;
    for (const element of blocks) {
      if (element.id !== SIMPLE_BLOCK && element.id !== BLOCK_GROUP) {
        requireMedia(
          [0xe7, 0xab, 0xa7, 0xec].includes(element.id),
          'Unsupported WebM cluster element',
        );
        continue;
      }
      const block = parseBlock(r, element, clusterTime);
      const pts = scaleTicks(block.ticks, scale);
      const packets = splitLaces(r, block.offset, block.end, block.lacing);
      requireMedia(
        pts >= 0 && packets.every(({ size }) => size > 0 && size <= MAX_PACKET_BYTES),
        'Invalid WebM packet range or timestamp',
      );
      if (block.track === video.id) {
        requireMedia(
          packets.length === 1 && !block.padding && frames.length < MAX_PACKETS_PER_TRACK,
          'Unsupported VP8 block layout or packet count',
        );
        const frame = {
          ...packets[0],
          pts,
          duration: block.duration === undefined ? 0 : scaleTicks(block.duration, scale),
          key: block.key,
        };
        vp8Frame(r, frame, video.width, video.height);
        requireMedia(!frames.length || pts > frames[frames.length - 1].pts, 'Unordered VP8 PTS');
        frames.push(frame);
        if (frame.key)
          keys.set(block.ticks, {
            cluster: cluster.at - segment.data,
            block: element.at - cluster.data,
          });
      } else {
        requireMedia(
          audio &&
            block.track === audio.id &&
            !padding &&
            block.padding >= 0 &&
            audioPackets.length + packets.length <= MAX_PACKETS_PER_TRACK,
          'Unsupported Opus track, padding position or packet count',
        );
        if (!audioPackets.length) firstAudioPts = pts;
        const discrepancy =
          BigInt(pts - firstAudioPts) * BigInt(OPUS_RATE) -
          BigInt(audioFrames) * BigInt(NS_PER_SECOND);
        const tolerance = BigInt(scale) * BigInt(OPUS_RATE);
        requireMedia(
          discrepancy >= -tolerance && discrepancy <= tolerance,
          'Discontinuous Opus packet clock',
        );
        for (const packet of packets) {
          const frames = opusFrames(r, packet.offset, packet.size);
          audioPackets.push({ ...packet, start: audioFrames, frames });
          audioFrames += frames;
        }
        padding = block.padding;
      }
    }
  }
  const cues = r.field(fields, CUES);
  if (cues) checkCues(r, cues, video.id, keys);
  requireMedia(frames.length > 0, 'WebM VP8 track contains no frames');
  for (const [i, frame] of frames.entries()) {
    if (frame.duration) continue;
    const next = frames[i + 1];
    const delta = next && next.pts - frame.pts;
    frame.duration =
      delta && (!video.duration || delta <= video.duration + scale) ? delta : video.duration;
    requireMedia(frame.duration > 0, 'Missing WebM video frame duration');
  }
  const last = frames[frames.length - 1];
  const videoStart = time(frames[0].pts, NS_PER_SECOND);
  if (audio) {
    requireMedia(
      audioPackets.length > 0 &&
        padding <= (audioPackets[audioPackets.length - 1].frames * NS_PER_SECOND) / OPUS_RATE,
      'Missing Opus packets or invalid tail padding',
    );
    const trimmedEnd = audioFrames - opusSampleFromNanoseconds(padding);
    requireMedia(trimmedEnd > audio.skip, 'Empty Opus sample window');
    audioFrames = trimmedEnd;
  }
  return {
    container: 'webm',
    video: {
      id: String(video.id),
      config: { codec: 'vp8', codedWidth: video.width, codedHeight: video.height },
      timescale: NS_PER_SECOND,
      mediaStart: videoStart,
      mediaEnd: time(last.pts + last.duration, NS_PER_SECOND),
      presentationStart: videoStart,
      packets: frames,
    },
    ...(audio && {
      audio: {
        id: String(audio.id),
        config: {
          codec: 'opus',
          sampleRate: OPUS_RATE,
          numberOfChannels: audio.channels,
          description: audio.description,
        },
        mediaStart: time(audio.skip, OPUS_RATE),
        mediaEnd: time(audioFrames, OPUS_RATE),
        presentationStart: add(
          time(firstAudioPts - audio.delay, NS_PER_SECOND),
          time(audio.skip, OPUS_RATE),
        ),
        firstSample: audio.skip,
        sampleCount: audioFrames - audio.skip,
        packets: audioPackets,
      },
    }),
  };
}
