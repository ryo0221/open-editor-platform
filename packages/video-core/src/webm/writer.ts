import {
  element,
  elementId,
  float,
  master,
  positiveInt,
  serialize,
  string,
  uint,
  type Element,
} from './ebml';
import {
  checkWebmOpusLength,
  opusHead,
  opusPacketSamples,
  OPUS_SAMPLE_RATE,
  sampleNanoseconds,
} from './opus';

export interface EncodedOpus {
  channels: 1 | 2;
  preSkip: number;
  packets: readonly Uint8Array[];
  /** Presentation origin in microseconds, before any encoder delay. */
  originUs?: number;
}

export interface Vp8Packet {
  timestampUs: number;
  durationUs: number;
  keyframe: boolean;
  bytes: Uint8Array;
}

export interface EncodedVp8 {
  width: number;
  height: number;
  packets: readonly Vp8Packet[];
}

interface Block {
  tick: number;
  track: number;
  keyframe: boolean;
  bytes: Uint8Array;
  discardPadding?: bigint;
}

const INFO = 0x1549a966;
const TRACKS = 0x1654ae6b;
const CUES = 0x1c53bb6b;
const VIDEO_TRACK = 1;
const TIMESTAMP_SCALE_NS = 100_000;
const TICK_US = TIMESTAMP_SCALE_NS / 1000;
const SEEK_PRE_ROLL_NS = 80_000_000;

function checkInteger(value: number, min: number, name: string, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new RangeError(`Invalid ${name}`);
  }
}

function audioBlocks(audio: EncodedOpus, outputSamples: number, track: number) {
  checkInteger(audio.channels, 1, 'Opus channel count', 2);
  checkInteger(audio.preSkip, 0, 'Opus pre-skip', 65_535);
  const originUs = audio.originUs ?? 0;
  checkInteger(originUs, 0, 'Opus origin');
  checkInteger(
    originUs + Math.ceil((outputSamples / OPUS_SAMPLE_RATE) * 1_000_000),
    1,
    'Opus end timestamp',
  );
  const originTick = Math.round(originUs / TICK_US);
  let decoded = 0;
  let finalPacketSamples = 0;
  const blocks: Block[] = audio.packets.map((bytes) => {
    // Opus packet durations are multiples of 2.5 ms and fit the timestamp scale exactly.
    const tick = originTick + (decoded / 120) * (2500 / TICK_US);
    finalPacketSamples = opusPacketSamples(bytes);
    decoded += finalPacketSamples;
    return { tick, track, keyframe: true, bytes };
  });
  const discardSamples = decoded - audio.preSkip - outputSamples;
  const last = blocks.at(-1);
  if (!last || discardSamples < 0 || discardSamples >= finalPacketSamples) {
    throw new RangeError('Opus packets do not cover the requested output');
  }
  if (discardSamples > 0) last.discardPadding = sampleNanoseconds(discardSamples);
  return blocks;
}

function videoBlocks(video: EncodedVp8): Block[] {
  checkInteger(video.width, 1, 'VP8 width');
  checkInteger(video.height, 1, 'VP8 height');
  if (!video.packets[0]?.keyframe) throw new RangeError('VP8 must start with a keyframe');
  let previousTick = -1;
  return video.packets.map(({ timestampUs, durationUs, keyframe, bytes }) => {
    checkInteger(timestampUs, 0, 'VP8 timestamp');
    checkInteger(durationUs, 1, 'VP8 duration');
    checkInteger(timestampUs + durationUs, 1, 'VP8 end timestamp');
    const tick = Math.round(timestampUs / TICK_US);
    if (tick <= previousTick || !bytes.length) throw new RangeError('Invalid VP8 packet sequence');
    previousTick = tick;
    return { tick, track: VIDEO_TRACK, keyframe, bytes };
  });
}

function trackFields(number: number, type: number, codec: string): Element[] {
  return [
    uint(0xd7, number),
    uint(0x73c5, number),
    uint(0x83, type),
    uint(0x9c, 0),
    string(0x86, codec),
  ];
}

function tracks(audio: EncodedOpus, audioTrack: number, video?: EncodedVp8) {
  const entries = [
    element(
      0xae,
      ...trackFields(audioTrack, 2, 'A_OPUS'),
      element(0x63a2, opusHead(audio.channels, audio.preSkip)),
      uint(0x56aa, sampleNanoseconds(audio.preSkip)),
      uint(0x56bb, SEEK_PRE_ROLL_NS),
      element(0xe1, float(0xb5, OPUS_SAMPLE_RATE), uint(0x9f, audio.channels)),
    ),
  ];
  if (video) {
    const duration = video.packets[0].durationUs;
    const timing = video.packets.every((packet) => packet.durationUs === duration)
      ? [uint(0x23e383, BigInt(duration) * 1000n)]
      : [];
    entries.unshift(
      element(
        0xae,
        ...trackFields(VIDEO_TRACK, 1, 'V_VP8'),
        ...timing,
        element(0xe0, uint(0xb0, video.width), uint(0xba, video.height)),
      ),
    );
  }
  return element(TRACKS, ...entries);
}

function encodeBlock(block: Block, clusterTick: number) {
  const relative = block.tick - clusterTick;
  const header = Uint8Array.of(0x80 | block.track, relative >> 8, relative & 255, 0);
  if (block.discardPadding !== undefined) {
    return element(
      0xa0,
      element(0xa1, header, block.bytes),
      positiveInt(0x75a2, block.discardPadding),
    );
  }
  if (block.keyframe) header[3] = 0x80;
  return element(0xa3, header, block.bytes);
}

function makeClusters(blocks: Block[], hasVideo: boolean) {
  const clusters: { tick: number; cue: boolean; entry: Element }[] = [];
  let fields: Element[] = [];
  let clusterTick = 0;
  let cue = false;
  function finish() {
    clusters.push({ tick: clusterTick, cue, entry: element(0x1f43b675, ...fields) });
  }
  // Equal timestamps put VP8 first, so the seek target starts with its keyframe.
  blocks.sort((a, b) => a.tick - b.tick || a.track - b.track);
  for (const block of blocks) {
    const videoKeyframe = hasVideo && block.track === VIDEO_TRACK && block.keyframe;
    const limit = hasVideo ? 32_767 : 10_000;
    if (!fields.length || videoKeyframe || block.tick - clusterTick > limit) {
      if (fields.length) finish();
      clusterTick = block.tick;
      cue = !hasVideo || videoKeyframe;
      fields = [uint(0xe7, clusterTick)];
    }
    fields.push(encodeBlock(block, clusterTick));
  }
  finish();
  return clusters;
}

function seekHead(infoOffset: number, tracksOffset: number, cuesOffset: number) {
  function seek(id: number, offset: number) {
    return element(0x4dbb, element(0x53ab, elementId(id)), uint(0x53ac, offset, 8));
  }
  return element(
    0x114d9b74,
    seek(INFO, infoOffset),
    seek(TRACKS, tracksOffset),
    seek(CUES, cuesOffset),
  );
}

/** Mux already encoded Opus and optional VP8 into one seekable WebM. */
export function writeWebmOpus(outputSamples: number, audio: EncodedOpus, video?: EncodedVp8) {
  checkWebmOpusLength(outputSamples);
  const audioTrack = video ? 2 : 1;
  const blocks = audioBlocks(audio, outputSamples, audioTrack);
  if (video) {
    for (const block of videoBlocks(video)) blocks.push(block);
  }
  const clusters = makeClusters(blocks, !!video);
  const audioOrigin = Math.round((audio.originUs ?? 0) / TICK_US) * TICK_US;
  let endUs = audioOrigin + (outputSamples * 1_000_000) / OPUS_SAMPLE_RATE;
  for (const packet of video?.packets ?? []) {
    endUs = Math.max(endUs, Math.round(packet.timestampUs / TICK_US) * TICK_US + packet.durationUs);
  }
  const info = element(
    INFO,
    uint(0x2ad7b1, TIMESTAMP_SCALE_NS),
    float(0x4489, endUs / TICK_US),
    string(0x4d80, 'OEP'),
    string(0x5741, 'OEP'),
  );
  const entries = tracks(audio, audioTrack, video);
  // Seek positions and cue positions are relative to the Segment payload.
  const infoOffset = seekHead(0, 0, 0).byteLength;
  const tracksOffset = infoOffset + info.byteLength;
  let clusterOffset = tracksOffset + entries.byteLength;
  const points: Element[] = [];
  for (const { tick, cue, entry } of clusters) {
    if (cue) {
      points.push(
        element(
          0xbb,
          uint(0xb3, tick),
          element(0xb7, uint(0xf7, video ? VIDEO_TRACK : audioTrack), uint(0xf1, clusterOffset)),
        ),
      );
    }
    clusterOffset += entry.byteLength;
  }
  return serialize(
    element(
      0x1a45dfa3,
      uint(0x4286, 1),
      uint(0x42f7, 1),
      uint(0x42f2, 4),
      uint(0x42f3, 8),
      string(0x4282, 'webm'),
      uint(0x4287, 4),
      uint(0x4285, 2),
    ),
    master(0x18538067, [
      seekHead(infoOffset, tracksOffset, clusterOffset),
      info,
      entries,
      ...clusters.map(({ entry }) => entry),
      master(CUES, points),
    ]),
  );
}
