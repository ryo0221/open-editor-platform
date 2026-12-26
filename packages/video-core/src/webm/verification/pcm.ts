import { signal } from '../../../../video-metadata/experiments/opus-functional/signal.mjs';
import { LIMITS, planWindow, renderPcm, sampleSpan } from '../../pcm/render';
import { time } from '../../time';
import type { WebmOpusPcm } from '../export';

export function fixturePcm(inputSamples: number, inputRate: 44100 | 48000): WebmOpusPcm {
  const interleaved = signal(inputSamples, inputRate);
  const left = new Float32Array(inputSamples);
  const right = new Float32Array(inputSamples);
  for (let index = 0; index < inputSamples; index++) {
    left[index] = interleaved[index * 2];
    right[index] = interleaved[index * 2 + 1];
  }
  if (inputRate === 48000) return { sampleRate: 48000, planes: [left, right] };

  const start = time(0);
  const end = time(inputSamples, inputRate);
  const mapping = { start, end, sourceStart: start, speed: time(1) };
  const valid = { start, end };
  const { end: frames } = sampleSpan(mapping, 48000);
  const output = [new Float32Array(frames), new Float32Array(frames)] as const;
  for (let first = 0; first < frames; first += LIMITS.outputFrames) {
    const stop = Math.min(first + LIMITS.outputFrames, frames);
    const window = planWindow(mapping, first, stop, 48000, inputRate, valid, 2, 'valid-taps-v0');
    const source = {
      first: window.first,
      rate: inputRate,
      planes: [left.subarray(window.first, window.end), right.subarray(window.first, window.end)],
    };
    const rendered = renderPcm(mapping, first, stop, 48000, source, new AbortController().signal, {
      mode: 'valid-taps-v0',
      valid,
    });
    output[0].set(rendered.planes[0], first);
    output[1].set(rendered.planes[1], first);
  }
  return { sampleRate: 48000, planes: output };
}
