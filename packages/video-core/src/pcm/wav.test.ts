import { describe, expect, it } from 'vitest';
import { decodeWav } from './wav';
import { wavFixture } from './wav.test-support';

describe('WAV to shared PCM', () => {
  it.each([44100, 48000])('decodes 16-bit stereo at %i Hz without changing the rate', (rate) => {
    const wav = wavFixture(16, rate, 2, [-32768, 32767, 0, -16384], { oddChunk: true });
    const padded = new Uint8Array(wav.length + 5);
    padded.set(wav, 3);
    const { info, pcm } = decodeWav(padded.subarray(3, 3 + wav.length));
    expect(info).toEqual({ sampleRate: rate, channels: 2, bitDepth: 16, frameCount: 2 });
    expect(pcm).toEqual({
      first: 0,
      rate,
      planes: [Float32Array.of(-1, 0), Float32Array.of(32767 / 32768, -0.5)],
    });
    padded.fill(0);
    expect(pcm.planes[0][0]).toBe(-1);
  });

  it.each([44100, 48000])('sign-extends 24-bit mono at %i Hz with odd data padding', (rate) => {
    const wav = wavFixture(24, rate, 1, [-8388608, -1, 8388607]);
    const { info, pcm } = decodeWav(wav);
    expect(info).toEqual({ sampleRate: rate, channels: 1, bitDepth: 24, frameCount: 3 });
    expect(pcm.planes).toEqual([Float32Array.of(-1, -1 / 8388608, 8388607 / 8388608)]);
  });

  it('decodes extensible PCM with the stereo channel order', () => {
    const wav = wavFixture(24, 48000, 2, [-4194304, 4194304], { extensible: true });
    expect(decodeWav(wav).pcm.planes).toEqual([Float32Array.of(-0.5), Float32Array.of(0.5)]);
    wav[44] = 3;
    expect(() => decodeWav(wav)).toThrow('Unsupported extensible WAV format');
  });

  it.each([
    ['missing fmt', 12, 74, 'Missing WAV format'],
    ['wrong RIFF size', 4, 0, 'Invalid WAV RIFF size'],
    ['truncated data', 40, 20, 'Truncated WAV chunk'],
    ['partial data frame', 40, 1, 'Invalid WAV data size'],
    ['bad block alignment', 32, 0, 'Invalid WAV block alignment'],
    ['non-PCM format', 20, 3, 'Unsupported WAV encoding'],
    ['missing data', 36, 74, 'Missing WAV format or data'],
  ] as const)('rejects %s', (_name, offset, byte, error) => {
    const wav = wavFixture(16, 48000, 1, [0]);
    wav[offset] = byte;
    expect(() => decodeWav(wav)).toThrow(error);
  });

  it('rejects empty PCM and unsupported rates or channel counts', () => {
    expect(() => decodeWav(wavFixture(16, 48000, 1, []))).toThrow('Invalid WAV data size');
    expect(() => decodeWav(wavFixture(16, 96000, 1, [0]))).toThrow('Unsupported WAV PCM profile');
    expect(() => decodeWav(wavFixture(16, 48000, 3, [0, 0, 0]))).toThrow(
      'Unsupported WAV PCM profile',
    );
  });
});
