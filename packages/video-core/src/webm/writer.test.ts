import { describe, expect, it } from 'vitest';
import { opusPacketSamples } from './opus';
import { writeWebmOpus } from './writer';

describe('WebM/Opus mux inputs', () => {
  it.each([
    [[0x80], 120],
    [[0x89], 480],
    [[0x92], 960],
    [[0x83, 4], 480],
    [[0x19], 5760],
  ])('reads the Opus packet duration from TOC bytes %j', (bytes, samples) => {
    expect(opusPacketSamples(Uint8Array.from(bytes))).toBe(samples);
  });

  it('supports shorter Opus frames inside an output meeting the product minimum', () => {
    const packets = Array.from({ length: 8 }, () => Uint8Array.of(0x80, 1));
    const file = writeWebmOpus(960, { channels: 1, packets, preSkip: 0 });
    expect(file.length).toBeGreaterThan(16);
    expect(file.slice(0, 4)).toEqual(Uint8Array.of(0x1a, 0x45, 0xdf, 0xa3));
  });

  it('rejects truncated coverage, excess packets, and invalid frame counts', () => {
    const packet = Uint8Array.of(0xfc, 1);
    expect(() => writeWebmOpus(960, { channels: 2, preSkip: 312, packets: [packet] })).toThrow(
      'do not cover',
    );
    expect(() =>
      writeWebmOpus(960, { channels: 2, preSkip: 312, packets: [packet, packet, packet] }),
    ).toThrow('do not cover');
    expect(() => opusPacketSamples(Uint8Array.of(0x83))).toThrow('Invalid Opus packet duration');
    expect(() => opusPacketSamples(Uint8Array.of(0x1b, 3))).toThrow('Invalid Opus packet duration');
  });
});
