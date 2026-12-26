import { PCM_MAX_CHANNELS, PCM_MIX_RATE, type PcmWindow } from './contract';

export interface WavInfo {
  readonly sampleRate: number;
  readonly channels: number;
  readonly bitDepth: 16 | 24;
  readonly frameCount: number;
}

export interface DecodedWav {
  info: WavInfo;
  pcm: PcmWindow;
}

const PCM_SUBFORMAT = [1, 0, 0, 0, 0, 0, 16, 0, 128, 0, 0, 170, 0, 56, 155, 113];

function readFormat(view: DataView, size: number): Omit<WavInfo, 'frameCount'> {
  if (size < 16) throw Error('Truncated WAV format');
  const code = view.getUint16(0, true);
  const channels = view.getUint16(2, true);
  const sampleRate = view.getUint32(4, true);
  const byteRate = view.getUint32(8, true);
  const blockAlign = view.getUint16(12, true);
  const bitDepth = view.getUint16(14, true);
  if (code === 0xfffe) {
    if (
      size < 40 ||
      view.getUint16(16, true) < 22 ||
      view.getUint16(16, true) + 18 !== size ||
      view.getUint16(18, true) !== bitDepth ||
      !PCM_SUBFORMAT.every((byte, index) => view.getUint8(24 + index) === byte)
    )
      throw Error('Unsupported extensible WAV format');
    const channelMask = view.getUint32(20, true);
    if (channelMask !== 0 && channelMask !== (channels === 1 ? 4 : 3))
      throw Error('Unsupported WAV channel layout');
  } else if (code !== 1 || (size !== 16 && (size !== 18 || view.getUint16(16, true) !== 0))) {
    throw Error('Unsupported WAV encoding');
  }
  if (
    channels < 1 ||
    channels > PCM_MAX_CHANNELS ||
    (sampleRate !== 44100 && sampleRate !== PCM_MIX_RATE) ||
    (bitDepth !== 16 && bitDepth !== 24)
  )
    throw Error('Unsupported WAV PCM profile');
  if (blockAlign !== channels * (bitDepth / 8) || byteRate !== sampleRate * blockAlign)
    throw Error('Invalid WAV block alignment or byte rate');
  return { sampleRate, channels, bitDepth };
}

/** Decode an in-memory RIFF/WAVE file at its original rate into owned PCM planes. */
export function decodeWav(bytes: Uint8Array): DecodedWav {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    view.byteLength < 12 ||
    view.getUint32(0) !== 0x52494646 || // RIFF
    view.getUint32(8) !== 0x57415645 // WAVE
  )
    throw Error('Expected RIFF/WAVE');
  if (view.getUint32(4, true) !== view.byteLength - 8) throw Error('Invalid WAV RIFF size');

  let format: ReturnType<typeof readFormat> | undefined;
  let data: DataView | undefined;
  for (let offset = 12; offset < view.byteLength; ) {
    if (offset + 8 > view.byteLength) throw Error('Truncated WAV chunk header');
    const tag = view.getUint32(offset);
    const size = view.getUint32(offset + 4, true);
    const start = offset + 8;
    const next = start + size + (size % 2);
    if (next > view.byteLength) throw Error('Truncated WAV chunk');
    if (tag === 0x666d7420) {
      // fmt
      if (format) throw Error('Duplicate WAV format');
      format = readFormat(new DataView(bytes.buffer, bytes.byteOffset + start, size), size);
    } else if (tag === 0x64617461) {
      // data
      if (!format || data) throw Error('Missing WAV format or duplicate WAV data');
      data = new DataView(bytes.buffer, bytes.byteOffset + start, size);
    }
    offset = next;
  }
  if (!format || !data) throw Error('Missing WAV format or data');

  const { channels, bitDepth, sampleRate } = format;
  const sampleBytes = bitDepth / 8;
  const frameCount = data.byteLength / (channels * sampleBytes);
  if (!Number.isInteger(frameCount) || frameCount === 0) throw Error('Invalid WAV data size');
  const planes = Array.from({ length: channels }, () => new Float32Array(frameCount));
  let at = 0;
  for (let frame = 0; frame < frameCount; frame++) {
    for (const plane of planes) {
      plane[frame] =
        bitDepth === 16
          ? data.getInt16(at, true) / 32768
          : (data.getUint16(at, true) | (data.getInt8(at + 2) << 16)) / 8388608;
      at += sampleBytes;
    }
  }
  return {
    info: { ...format, frameCount },
    pcm: { first: 0, rate: sampleRate, planes },
  };
}
