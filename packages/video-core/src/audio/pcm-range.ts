import { PCM_MAX_CHANNELS, PCM_MIX_RATE, type PcmWindow } from '../pcm/contract';
import type { AudioSourceRange } from './model';

function frames(pcm: PcmWindow, range: AudioSourceRange) {
  const n = pcm.planes[0]?.length;
  if (
    !n ||
    pcm.planes.length > PCM_MAX_CHANNELS ||
    ![44100, PCM_MIX_RATE].includes(pcm.rate) ||
    !Number.isSafeInteger(pcm.first) ||
    pcm.first < 0 ||
    !Number.isSafeInteger(n + pcm.first) ||
    !pcm.planes.every((p) => p instanceof Float32Array && p.length === n) ||
    range.space !== 'source-media' ||
    !Number.isSafeInteger(range.start) ||
    !Number.isSafeInteger(range.end) ||
    range.start < pcm.first ||
    range.end > pcm.first + n ||
    range.end <= range.start
  )
    throw Error('Invalid source PCM range');
  return range.end - range.start;
}

function sample(plane: Float32Array, index: number) {
  const value = plane[index]!;
  if (!Number.isFinite(value)) throw Error('Invalid PCM sample');
  return value;
}

/** Bins also carry the exact half-open trim selection for the existing clip.trim command. */
export function waveformColumns(pcm: PcmWindow, range: AudioSourceRange, width: number) {
  const count = frames(pcm, range);
  if (!Number.isSafeInteger(width) || width < 1 || width > 16384)
    throw Error('Invalid waveform width');
  const bins = Math.min(width, count);
  // Compute offsets relative to this window, even when first is near MAX_SAFE_INTEGER.
  const edge = (x: number) => range.start + Math.floor((x * count) / bins);
  return Array.from({ length: bins }, (_, x) => {
    const start = edge(x),
      end = edge(x + 1);
    const channels = pcm.planes.map((plane) => {
      let min = Infinity,
        max = -Infinity;
      for (let i = start - pcm.first; i < end - pcm.first; i++) {
        const value = sample(plane, i);
        min = Math.min(min, value);
        max = Math.max(max, value);
      }
      return { min, max };
    });
    const source: AudioSourceRange = { space: 'source-media', start, end };
    return { source, channels };
  });
}

/** Interleaved signed PCM, nearest with half ties away from zero, saturating, no dither.
 * Host supplies an authorized window and a byte budget. No source or output is retained. */
export function encodePcmWav(
  pcm: PcmWindow,
  range: AudioSourceRange,
  bits: 16 | 24,
  maxBytes: number,
) {
  const count = frames(pcm, range);
  const stride = pcm.planes.length * (bits / 8);
  const length = stride * count;
  const total = 44 + length + (length % 2);
  if (
    (bits !== 16 && bits !== 24) ||
    !Number.isSafeInteger(maxBytes) ||
    total > Math.min(256 * 1024 ** 2, maxBytes)
  )
    throw Error('Unsupported WAV format or capacity');
  const bytes = new Uint8Array(total);
  const v = new DataView(bytes.buffer);
  v.setUint32(0, 0x52494646);
  v.setUint32(4, total - 8, true);
  v.setUint32(8, 0x57415645);
  v.setUint32(12, 0x666d7420);
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, pcm.planes.length, true);
  v.setUint32(24, pcm.rate, true);
  v.setUint32(28, pcm.rate * stride, true);
  v.setUint16(32, stride, true);
  v.setUint16(34, bits, true);
  v.setUint32(36, 0x64617461);
  v.setUint32(40, length, true);
  const scale = 2 ** (bits - 1);
  let pos = 44;
  for (let i = range.start - pcm.first; i < range.end - pcm.first; i++) {
    for (const plane of pcm.planes) {
      const s = sample(plane, i);
      const q = Math.min(
        scale - 1,
        Math.max(-scale, Math.sign(s) * Math.round(Math.abs(s) * scale)),
      );
      v.setInt16(pos, q, true);
      if (bits === 24) v.setInt8(pos + 2, q >> 16);
      pos += bits / 8;
    }
  }
  return bytes;
}
