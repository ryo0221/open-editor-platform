// A6a fixture muxer adapted from 94465b23. Not registered with a Host.
import { rate, frame as aacFrame } from './audio.mjs';
const movieScale = 1000;
import { width, height, fps, seconds, videoTime, audioTime, audio } from './profile.mjs';
const utf8 = new globalThis.TextEncoder();
const word = (bytes, value) => {
  if (!Number.isSafeInteger(value) || value < 0 || value >= 2 ** (8 * bytes)) {
    throw new Error('MP4 integer out of range: ' + value);
  }
  return Uint8Array.from({ length: bytes }, (_, i) => (value >>> (8 * (bytes - i - 1))) & 255);
};
const u16 = (value) => word(2, value),
  u32 = (value) => word(4, value);
const zero = (n) => new Uint8Array(n),
  text = (value) => utf8.encode(value);
function bytes(...parts) {
  const output = zero(parts.reduce((n, part) => n + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}
const box = (name, ...parts) =>
  bytes(u32(8 + parts.reduce((n, p) => n + p.length, 0)), text(name), ...parts);
const full = (name, flags, ...parts) => box(name, u32(flags), ...parts);
const identity = bytes(...[65536, 0, 0, 0, 65536, 0, 0, 0, 0x40000000].map(u32));

function aacEntry(description) {
  // AAC-LC, 48 kHz, mono, 1024 PCM samples per access unit.
  if (description.length < 2 || description[0] !== 0x11 || (description[1] & 0xfe) !== 0x88) {
    throw new Error('Unexpected AAC AudioSpecificConfig: ' + Array.from(description));
  }
  const desc = (tag, ...parts) => {
    const payload = bytes(...parts);
    if (payload.length >= 128) throw new Error('Unexpected long MPEG-4 descriptor');
    return bytes(Uint8Array.of(tag, payload.length), payload);
  };
  const decoder = desc(
    4,
    Uint8Array.of(0x40, 0x15),
    zero(3),
    u32(audio.bitrate),
    u32(audio.bitrate),
    desc(5, description),
  );
  const esds = full('esds', 0, desc(3, u16(2), zero(1), decoder, desc(6, Uint8Array.of(2))));
  return box('mp4a', zero(6), u16(1), zero(8), u16(1), u16(16), zero(4), u32(rate * 65536), esds);
}

function avcEntry(description) {
  return box(
    'avc1',
    zero(6),
    u16(1),
    zero(16),
    u16(width),
    u16(height),
    u32(72 * 65536),
    u32(72 * 65536),
    u32(0),
    u16(1),
    zero(32),
    u16(24),
    u16(65535),
    box('avcC', description),
    box('colr', text('nclx'), u16(1), u16(1), u16(1), zero(1)),
  );
}

function track(encoded, isVideo, offset, audioEdit) {
  const { samples, description } = encoded;
  const id = isVideo ? 1 : 2,
    scale = isVideo ? fps : rate,
    step = isVideo ? 1 : aacFrame;
  const isExpectedTime = (sample, i) =>
    isVideo
      ? sample.pts === videoTime(i)
      : Math.abs(sample.pts - samples[0].pts - audioTime(i * step)) <= 1;
  if (samples.some((sample, i) => !isExpectedTime(sample, i))) {
    throw new Error('Non-contiguous or reordered ' + (isVideo ? 'AVC' : 'AAC') + ' timestamps');
  }
  if (isVideo && (samples.length !== seconds * fps || !samples[0].key)) {
    throw new Error('Incomplete AVC output');
  }
  const mediaDuration = samples.length * step;
  const duration = ((isVideo ? mediaDuration : audioEdit.sourceSamples) * movieScale) / scale;
  const edits = isVideo
    ? []
    : [
        box(
          'edts',
          full('elst', 0, u32(1), u32(duration), u32(audioEdit.primingSamples), u16(1), u16(0)),
        ),
      ];
  const tkhd = full(
    'tkhd',
    3,
    zero(8),
    u32(id),
    zero(4),
    u32(duration),
    zero(12),
    u16(isVideo ? 0 : 256),
    zero(2),
    identity,
    u32(isVideo ? width * 65536 : 0),
    u32(isVideo ? height * 65536 : 0),
  );
  const mdhd = full('mdhd', 0, zero(8), u32(scale), u32(mediaDuration), u16(0x55c4), zero(2));
  const hdlr = full(
    'hdlr',
    0,
    zero(4),
    text(isVideo ? 'vide' : 'soun'),
    zero(12),
    text(isVideo ? 'Video' : 'Audio'),
    zero(1),
  );
  const header = isVideo ? full('vmhd', 1, zero(8)) : full('smhd', 0, zero(4));
  const dinf = box('dinf', full('dref', 0, u32(1), full('url ', 1)));
  const entry = isVideo ? avcEntry(description) : aacEntry(description);
  const keys = isVideo ? samples.flatMap((sample, i) => (sample.key ? [u32(i + 1)] : [])) : [];
  const stbl = box(
    'stbl',
    full('stsd', 0, u32(1), entry),
    full('stts', 0, u32(1), u32(samples.length), u32(step)),
    ...(isVideo ? [full('stss', 0, u32(keys.length), ...keys)] : []),
    full('stsc', 0, u32(1), u32(1), u32(samples.length), u32(1)),
    full(
      'stsz',
      0,
      zero(4),
      u32(samples.length),
      ...samples.map((sample) => u32(sample.bytes.length)),
    ),
    full('stco', 0, u32(1), u32(offset)),
  );
  return {
    duration,
    data: box('trak', tkhd, ...edits, box('mdia', mdhd, hdlr, box('minf', header, dinf, stbl))),
  };
}

export function mux(v, a, audioEdit) {
  const ftyp = box('ftyp', text('isom'), u32(512), text('isomiso2avc1mp41'));
  const videoBytes = v.samples.map((sample) => sample.bytes);
  const audioBytes = a ? a.samples.map((sample) => sample.bytes) : [];
  const videoLength = videoBytes.reduce((n, packet) => n + packet.length, 0);
  function moov(offset) {
    const vTrack = track(v, true, offset),
      aTrack = a && track(a, false, offset + videoLength, audioEdit);
    const mvhd = full(
      'mvhd',
      0,
      zero(8),
      u32(movieScale),
      u32(Math.max(vTrack.duration, aTrack?.duration ?? 0)),
      u32(65536),
      u16(256),
      zero(10),
      identity,
      zero(24),
      u32(a ? 3 : 2),
    );
    return box('moov', mvhd, vTrack.data, ...(aTrack ? [aTrack.data] : []));
  }
  const header = moov(ftyp.length + moov(0).length + 8);
  return new globalThis.Blob([ftyp, header, box('mdat', ...videoBytes, ...audioBytes)], { type: 'video/mp4' });
}
