export const OPUS_SAMPLE_RATE = 48_000;
export const WEBM_OPUS_MIN_OUTPUT_SAMPLES = 960;
const SILK_FRAME_SAMPLES = [480, 960, 1920, 2880];
const HYBRID_FRAME_SAMPLES = [480, 960];
const CELT_FRAME_SAMPLES = [120, 240, 480, 960];

export function checkWebmOpusLength(outputSamples: number) {
  if (!Number.isSafeInteger(outputSamples) || outputSamples < WEBM_OPUS_MIN_OUTPUT_SAMPLES) {
    throw new RangeError('WebM/Opus output requires at least 960 samples at 48 kHz');
  }
}

export function sampleNanoseconds(samples: number) {
  return (BigInt(samples) * 1_000_000_000n + 24_000n) / 48_000n;
}

export function opusHead(channels: 1 | 2, preSkip: number) {
  const bytes = new Uint8Array(19);
  bytes.set(new TextEncoder().encode('OpusHead'));
  bytes[8] = 1;
  bytes[9] = channels;
  const view = new DataView(bytes.buffer);
  view.setUint16(10, preSkip, true);
  view.setUint32(12, OPUS_SAMPLE_RATE, true);
  return bytes;
}

// The TOC declares frame duration and frame count. The encoder supplies the packet payload.
export function opusPacketSamples(packet: Uint8Array): number {
  const toc = packet[0];
  if (toc === undefined) throw new RangeError('Empty Opus packet');
  const config = toc >> 3;
  const frameSamples =
    config < 12
      ? SILK_FRAME_SAMPLES[config % 4]
      : config < 16
        ? HYBRID_FRAME_SAMPLES[config % 2]
        : CELT_FRAME_SAMPLES[config % 4];
  const code = toc & 3;
  const frames = code === 0 ? 1 : code === 3 ? (packet[1] ?? 0) & 63 : 2;
  const samples = frames * frameSamples;
  if (!frames || samples > 5760) throw new RangeError('Invalid Opus packet duration');
  return samples;
}
