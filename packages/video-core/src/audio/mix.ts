import { PCM_MIX_RATE as rate, type PcmWindow } from '../pcm/contract';
import { LIMITS, planWindow, renderPcm, sampleSpan } from '../pcm/render';
import { multiply, subtract, time } from '../time';
import { assertAudioDocument } from './commands';
import { audioClipMapping, type AudioDocument, type AudioSource } from './model';

export interface AudioMixRequest {
  /** Absolute output samples at 48 kHz, half open. Omit stemId for the master. */
  first: number;
  end: number;
  stemId?: string;
  signal: AbortSignal;
  /** Host-owned, authorized PCM. Borrowed only during this call. */
  read: (source: AudioSource, first: number, end: number) => PcmWindow;
}

/** Linear balance, mono duplicated, no normalization. Only WAV quantization saturates. */
export function mixAudioWindow(document: AudioDocument, request: AudioMixRequest): PcmWindow {
  const { first, end, stemId, signal } = request;
  signal.throwIfAborted();
  assertAudioDocument(document);
  if (
    !Number.isSafeInteger(first) ||
    !Number.isSafeInteger(end) ||
    first < 0 ||
    end <= first ||
    end - first > LIMITS.outputFrames
  )
    throw Error('Audio mix range');
  if (stemId !== undefined && !document.stems.some((s) => s.id === stemId))
    throw Error('Unknown audio stem');
  const sums = [new Float64Array(end - first), new Float64Array(end - first)];
  const sources = new Map(document.sources.map((s) => [s.id, s]));
  for (const clip of document.clips) {
    if (stemId !== undefined && clip.stemId !== stemId) continue;
    const source = sources.get(clip.sourceId)!;
    const mapping = audioClipMapping(clip, source);
    const span = sampleSpan(mapping, rate);
    const lo = Math.max(first, span.first),
      hi = Math.min(end, span.end);
    if (hi <= lo) continue;
    const { sampleRate, channels, frameCount } = source;
    const valid = { start: time(0), end: time(frameCount, sampleRate) };
    const mode = 'edge-hold-v0';
    const plan = planWindow(mapping, lo, hi, rate, sampleRate, valid, channels, mode);
    const pcm = request.read(source, plan.first, plan.end);
    signal.throwIfAborted();
    if (
      pcm.first !== plan.first ||
      pcm.rate !== sampleRate ||
      pcm.planes.length !== channels ||
      !pcm.planes.every((p) => p instanceof Float32Array && p.length === plan.end - plan.first)
    )
      throw Error('Audio source coverage');
    const rendered = renderPcm(mapping, lo, hi, rate, pcm, signal, { mode, valid });
    const { inFrames, outFrames } = clip.fade;
    const balance = [Math.min(1, 1 - clip.pan), Math.min(1, 1 + clip.pan)];
    for (let i = lo; i < hi; ++i) {
      // Use distances from the actual cuts, independent of block boundaries or seeking.
      const at = time(i, rate);
      const a = inFrames ? multiply(subtract(at, mapping.start), time(sampleRate)) : undefined;
      const b = outFrames ? multiply(subtract(mapping.end, at), time(sampleRate)) : undefined;
      const gain =
        clip.gain *
        Math.min(
          1,
          a ? a.value / a.timescale / inFrames : 1,
          b ? b.value / b.timescale / outFrames : 1,
        );
      for (let ch = 0; ch < 2; ++ch) {
        sums[ch]![i - first] += gain * balance[ch]! * rendered.planes[ch % channels]![i - lo]!;
      }
    }
  }
  const planes = sums.map((sum) => Float32Array.from(sum));
  if (!planes.every((p) => p.every(Number.isFinite))) throw Error('Nonfinite audio mix');
  return { first, rate, planes };
}
