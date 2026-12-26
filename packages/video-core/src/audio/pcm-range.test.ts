import { describe, it, expect } from 'vitest';
import { decodeWav } from '../pcm/wav';
import { waveformColumns, encodePcmWav } from './index';

const first = Number.MAX_SAFE_INTEGER - 10;
const pcm = {
  first,
  rate: 44100,
  planes: [
    Float32Array.of(0, -1.5, -0.25, 0.25, 0.5, 1.5, 0),
    Float32Array.of(0, 0, 0.5, 0, -0.25, 0, 0),
  ],
};
const range = { space: 'source-media' as const, start: first + 1, end: first + 6 };
describe('Audio PCM selections', () => {
  it('partitions exact source ranges, keeping transients and channels separate', () => {
    const bins = waveformColumns(pcm, range, 2);
    expect(bins.map((c) => [c.source.start - first, c.source.end - first])).toEqual([
      [1, 3],
      [3, 6],
    ]);
    expect(bins.map((c) => c.channels)).toEqual([
      [
        { min: -1.5, max: -0.25 },
        { min: 0, max: 0.5 },
      ],
      [
        { min: 0.25, max: 1.5 },
        { min: -0.25, max: 0 },
      ],
    ]);
    expect(waveformColumns(pcm, range, 15)).toHaveLength(5);
  });
  for (const bits of [16, 24] as const)
    it('quantizes and saturates a stereo subrange at ' + bits + ' bits', () => {
      const { info, pcm: decoded } = decodeWav(encodePcmWav(pcm, range, bits, 100));
      expect(info).toEqual({ channels: 2, bitDepth: bits, sampleRate: 44100, frameCount: 5 });
      expect([...decoded.planes[0]!]).toEqual([-1, -0.25, 0.25, 0.5, 1 - 2 ** (1 - bits)]);
      expect([...decoded.planes[1]!]).toEqual([0, 0.5, 0, -0.25, 0]);
    });
  it('pads odd bytes outside data and rounds ties away from zero', () => {
    const output = encodePcmWav(
      { first, rate: 48000, planes: [Float32Array.of(0, 2 ** -24, -(2 ** -24), 0)] },
      { ...range, end: first + 4 },
      24,
      54,
    );
    expect(output.length).toBe(54);
    expect([...output.slice(44)]).toEqual([1, 0, 0, 255, 255, 255, 0, 0, 0, 0]);
    expect(decodeWav(output).info.frameCount).toBe(3);
  });
  it('rejects invalid ranges, insufficient budget, malformed planes and samples', () => {
    expect(() => encodePcmWav(pcm, range, 24, 73)).toThrow();
    expect(() => waveformColumns(pcm, range, Infinity)).toThrow();
    expect(() => waveformColumns(pcm, { ...range, end: range.start }, 2)).toThrow();
    expect(() => waveformColumns(pcm, { ...range, start: first - 1 }, 3)).toThrow();
    for (const planes of [[pcm.planes[0]!, new Float32Array(1)], [new Float32Array(7).fill(NaN)]]) {
      expect(() => waveformColumns({ ...pcm, planes }, range, 3)).toThrow();
      expect(() => encodePcmWav({ ...pcm, planes }, range, 16, 100)).toThrow();
    }
  });
});
