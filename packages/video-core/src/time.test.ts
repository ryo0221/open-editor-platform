import { describe, expect, it } from 'vitest';
import {
  animationTickForFrame,
  animationTickToTime,
  clipTimelineRange,
  containsTime,
  coordinateSeconds,
  frameSampleRange,
  frameTime,
  sampleIndex,
  sourceToTimeline,
  time,
  timelineToSource,
  timelineToSourceSeconds,
  timeToAnimationTick,
  timeToSourceMedia,
  type ClipTimeMapping,
  type CueLocalTime,
  type SourceCompositionTime,
  type SourceMediaClock,
  type SourceMediaTime,
  type TimelineTime,
} from './index';

const max = Number.MAX_SAFE_INTEGER;
const videoClock = {
  unit: 'pts',
  timebase: time(1, 90_000),
  presentationOrigin: time(-1, 2),
} satisfies SourceMediaClock;
const audioClock = {
  unit: 'sample',
  sampleRate: 44_100,
  presentationOrigin: time(3, 2),
} satisfies SourceMediaClock;

function media(position: number, clock: SourceMediaClock = videoClock): SourceMediaTime {
  return { space: 'source-media', position, clock };
}

function composition(tick: number): SourceCompositionTime {
  return { space: 'source-composition', tick };
}

function timeline(value: number, timescale = 1): TimelineTime {
  return { space: 'timeline', seconds: time(value, timescale) };
}

function cueLocal(value: number, timescale = 1): CueLocalTime {
  return { space: 'cue-local', seconds: time(value, timescale) };
}

describe('C2 coordinates and native media grids', () => {
  it.each([
    [-45_000, -1, 2],
    [0, 0, 1],
    [3_750, 1, 24],
  ])('round-trips original PTS %i without shifting PTS zero', (pts, numerator, denominator) => {
    const original = media(pts);
    const seconds = coordinateSeconds(original);
    expect(seconds).toEqual(time(numerator, denominator));
    expect(timeToSourceMedia(seconds, videoClock)).toEqual(original);
    expect(original.clock.presentationOrigin).toEqual(time(-1, 2));
  });

  it('preserves a positive origin separately from a nonzero first PTS', () => {
    const clock = { ...videoClock, presentationOrigin: time(2, 3) };
    const first = media(45_000, clock);
    expect(coordinateSeconds(first)).toEqual(time(1, 2));
    expect(timeToSourceMedia(time(1, 2), clock)).toEqual(first);
    expect(coordinateSeconds(media(0, clock))).toEqual(time(0));
  });

  it('keeps the four coordinate zeroes distinct and checks signs', () => {
    const zeroes = [media(0), composition(0), timeline(0), cueLocal(0)];
    expect(new Set(zeroes.map((at) => at.space)).size).toBe(4);
    expect(zeroes.map(coordinateSeconds)).toEqual([time(0), time(0), time(0), time(0)]);
    expect(coordinateSeconds(cueLocal(1, 3))).toEqual(time(1, 3));
    for (const origin of [time(0), time(1)]) {
      const clock = { ...videoClock, presentationOrigin: origin };
      expect(() => coordinateSeconds(media(-1, clock))).toThrow('negative media origin');
      expect(() => timeToSourceMedia(time(-1, 90_000), clock)).toThrow('negative media origin');
    }
    for (const position of [composition(-1), timeline(-1), cueLocal(-1)]) {
      expect(() => coordinateSeconds(position)).toThrow('Negative');
    }
  });

  it('uses valid positive grids and rejects fractional PTS and sample edits', () => {
    expect(() => coordinateSeconds(media(1, { ...videoClock, timebase: time(0) }))).toThrow(
      'timebase',
    );
    expect(() => coordinateSeconds(media(0, { ...audioClock, sampleRate: 0 }))).toThrow();
    expect(() => timeToSourceMedia(time(1, 180_000), videoClock)).toThrow('between media PTS');
    expect(() => timeToSourceMedia(time(1, 88_200), audioClock)).toThrow('between source samples');
  });

  it('includes the start and excludes the end only within the same coordinate', () => {
    const range = { start: timeline(0), end: timeline(6) };
    expect(containsTime(range, timeline(0))).toBe(true);
    expect(containsTime(range, timeline(599, 100))).toBe(true);
    expect(containsTime(range, timeline(6))).toBe(false);
    expect(() => containsTime(range, cueLocal(0))).toThrow('coordinates differ');
    expect(() => containsTime({ ...range, end: composition(1) }, timeline(0))).toThrow(
      'coordinates differ',
    );
    for (const end of [timeline(2), timeline(1)]) {
      expect(() => containsTime({ start: timeline(2), end }, timeline(2))).toThrow(
        'positive length',
      );
    }
    const mediaRange = { start: media(0), end: media(90_000) };
    expect(containsTime(mediaRange, media(0))).toBe(true);
    expect(containsTime(mediaRange, media(90_000))).toBe(false);
    for (const differentClock of [
      audioClock,
      { ...videoClock, timebase: time(1, 45_000) },
      { ...videoClock, presentationOrigin: time(0) },
    ]) {
      expect(() => containsTime(mediaRange, media(1, differentClock))).toThrow('clocks differ');
    }
  });
});

describe('C2 clip trim and rate', () => {
  it('maps signed source PTS in both directions with nonzero trim, origin and rate', () => {
    const mapping: ClipTimeMapping = {
      start: timeline(5, 2),
      source: { start: media(-18_000), end: media(63_000) },
      rate: time(3, 2),
    };
    expect(clipTimelineRange(mapping)).toEqual({ start: timeline(5, 2), end: timeline(31, 10) });
    const points: [SourceMediaTime, TimelineTime][] = [
      [media(-18_000), timeline(5, 2)],
      [media(-4_500), timeline(13, 5)],
      [media(0), timeline(79, 30)],
      [media(49_500), timeline(3)],
    ];
    for (const [source, at] of points) {
      expect(sourceToTimeline(mapping, source)).toEqual(at);
      expect(timelineToSource(mapping, at)).toEqual(source);
    }
    for (const source of [media(-18_001), media(63_000)]) {
      expect(() => sourceToTimeline(mapping, source)).toThrow('outside the clip');
    }
    for (const at of [timeline(249, 100), timeline(31, 10)]) {
      expect(() => timelineToSource(mapping, at)).toThrow('outside the clip');
    }
    expect(() => timelineToSource(mapping, timeline(750_001, 300_000))).toThrow(
      'between media PTS',
    );
  });

  it('round-trips composition trim and separates exact edits from frame evaluation', () => {
    const mapping: ClipTimeMapping = {
      start: timeline(3),
      source: { start: composition(70_000), end: composition(170_000) },
      rate: time(2, 3),
    };
    expect(sourceToTimeline(mapping, composition(70_000))).toEqual(timeline(3));
    expect(sourceToTimeline(mapping, composition(110_000))).toEqual(timeline(13, 4));
    expect(timelineToSource(mapping, timeline(13, 4))).toEqual(composition(110_000));
    expect(() => sourceToTimeline(mapping, composition(170_000))).toThrow('outside the clip');
    expect(() => timelineToSource(mapping, timeline(29, 8))).toThrow('outside the clip');
    const between = timeline(1_440_001, 480_000);
    expect(timelineToSourceSeconds(mapping, between)).toEqual(time(210_001, 720_000));
    expect(animationTickForFrame(timelineToSourceSeconds(mapping, between))).toBe(70_000);
    expect(() => timelineToSource(mapping, between)).toThrow('between animation ticks');
    expect(() => sourceToTimeline(mapping, media(70_000))).toThrow('coordinates differ');
  });

  it('round-trips a 44.1 kHz audio trim without requiring Animation ticks', () => {
    const atSample = (index: number) => media(index, audioClock);
    const mapping: ClipTimeMapping = {
      start: timeline(1),
      source: { start: atSample(1), end: atSample(44_101) },
      rate: time(1, 2),
    };
    expect(clipTimelineRange(mapping)).toEqual({ start: timeline(1), end: timeline(3) });
    expect(sourceToTimeline(mapping, atSample(2))).toEqual(timeline(22_051, 22_050));
    expect(timelineToSource(mapping, timeline(22_051, 22_050))).toEqual(atSample(2));
    expect(() => timelineToSource(mapping, timeline(88_201, 88_200))).toThrow(
      'between source samples',
    );
  });

  it('rejects nonpositive rates and zero-length trims', () => {
    const source = { start: composition(1), end: composition(2) };
    for (const rate of [time(0), time(-1)]) {
      expect(() => clipTimelineRange({ start: timeline(0), source, rate })).toThrow('positive');
    }
    expect(() =>
      clipTimelineRange({
        start: timeline(0),
        source: { ...source, end: source.start },
        rate: time(1),
      }),
    ).toThrow('positive length');
  });
});

describe('C2 frame and sample timing', () => {
  it.each([
    { fps: time(24), ticksPerFrame: 10_000, longFrameSeconds: time(10_000) },
    { fps: time(24_000, 1_001), ticksPerFrame: 10_010, longFrameSeconds: time(10_010) },
    { fps: time(25), ticksPerFrame: 9_600, longFrameSeconds: time(9_600) },
    { fps: time(30), ticksPerFrame: 8_000, longFrameSeconds: time(8_000) },
  ])('has exact tick spacing and no drift at $fps', ({ fps, ticksPerFrame, longFrameSeconds }) => {
    const last = 240_000;
    expect(frameTime(last, fps)).toEqual(longFrameSeconds);
    for (const frame of [0, 1, 2, 1_001, last - 1, last]) {
      const at = frameTime(frame, fps);
      const ticks = frame * ticksPerFrame;
      expect(timeToAnimationTick(at)).toBe(ticks);
      expect(animationTickForFrame(at)).toBe(ticks);
      expect(animationTickToTime(ticks)).toEqual(at);
    }
  });

  it('aligns every frame of a 24 fps second with 2,000 samples at 48 kHz', () => {
    const sixtyMinutes = 172_800_000;
    for (const frame of [...Array.from({ length: 25 }, (_, index) => index), 86_400]) {
      const at = frameTime(frame, time(24));
      expect(sampleIndex(at, 48_000)).toBe(frame * 2_000);
      expect(timeToAnimationTick(at)).toBe(frame * 10_000);
    }
    for (const sample of [1, 1_999, 2_000, sixtyMinutes - 1, sixtyMinutes]) {
      const at = time(sample, 48_000);
      expect(sampleIndex(at, 48_000)).toBe(sample);
      expect(timeToAnimationTick(at)).toBe(sample * 5);
    }
    expect(() => sampleIndex(time(1, 96_000), 48_000)).toThrow('between source samples');
  });

  it('retains individual 44.1 kHz samples and NTSC frames on their own grids over an hour', () => {
    const hour = 158_760_000;
    for (const sample of [1, 146, 147, 148, hour - 1, hour]) {
      const original = media(sample, audioClock);
      const at = coordinateSeconds(original);
      expect(at).toEqual(time(sample, 44_100));
      expect(timeToSourceMedia(at, audioClock)).toEqual(original);
    }
    expect(coordinateSeconds(media(hour, audioClock))).toEqual(time(3_600));
    expect(timeToAnimationTick(time(hour, 44_100))).toBe(864_000_000);
    expect(timeToAnimationTick(time(147, 44_100))).toBe(800);
    expect(() => timeToAnimationTick(time(hour - 1, 44_100))).toThrow('between animation ticks');
    expect(() => timeToAnimationTick(time(1, 44_100))).toThrow('between animation ticks');
    expect(() => sampleIndex(frameTime(1, time(24_000, 1_001)), 44_100)).toThrow(
      'between source samples',
    );
    expect(sampleIndex(frameTime(80, time(24_000, 1_001)), 44_100)).toBe(147_147);
  });

  it('floors fractional frame queries in both directions without rounding edits', () => {
    expect(timeToAnimationTick(time(-1, 240_000))).toBe(-1);
    expect(animationTickForFrame(time(-1, 240_000))).toBe(-1);
    expect(animationTickForFrame(time(-1, 480_000))).toBe(-1);
    expect(animationTickForFrame(time(-3, 480_000))).toBe(-2);
    expect(animationTickForFrame(time(3, 480_000))).toBe(1);
    expect(animationTickForFrame(time(1, 480_000))).toBe(0);
    expect(() => timeToAnimationTick(time(-1, 480_000))).toThrow('between animation ticks');
    expect(() => timeToAnimationTick(time(1, 480_000))).toThrow('between animation ticks');
  });
});

describe('C2 safe integer limits', () => {
  it('round-trips both extreme safe ticks and rejects unsafe tick results and inputs', () => {
    for (const tick of [-max, max]) {
      expect(timeToAnimationTick(animationTickToTime(tick))).toBe(tick);
      expect(animationTickForFrame(animationTickToTime(tick))).toBe(tick);
    }
    // The scaled rational has a numerator larger than MAX_SAFE_INTEGER; its floor is safe.
    expect(animationTickForFrame(time(max, 480_001))).toBe(4_503_590_244_890_818);
    expect(() => animationTickForFrame(time(max, 239_999))).toThrow('overflow');
    expect(() => animationTickForFrame(time(-max, 239_999))).toThrow('overflow');
    expect(() => timeToAnimationTick(time(max))).toThrow('overflow');
    expect(() => animationTickToTime(max + 1)).toThrow('Unsafe');
    expect(() => coordinateSeconds(media(max + 1))).toThrow('Unsafe');
    expect(() => coordinateSeconds(media(max, { ...videoClock, timebase: time(2) }))).toThrow(
      'overflow',
    );
    expect(() => timeToSourceMedia(time(max), videoClock)).toThrow('overflow');
    expect(() => sampleIndex(time(max), 48_000)).toThrow('overflow');
    expect(() => frameTime(max, time(1, 2))).toThrow('overflow');
  });

  it('rejects an overflowing clip result while allowing exact BigInt cancellation', () => {
    const mapping: ClipTimeMapping = {
      start: timeline(max - 1),
      source: { start: composition(0), end: composition(480_000) },
      rate: time(1),
    };
    expect(sourceToTimeline(mapping, composition(240_000))).toEqual(timeline(max));
    expect(() => sourceToTimeline(mapping, composition(360_000))).toThrow('overflow');
    expect(() => clipTimelineRange(mapping)).toThrow('overflow');
    expect(() =>
      clipTimelineRange({
        start: timeline(0),
        source: { start: composition(0), end: composition(1) },
        rate: time(max),
      }),
    ).toThrow('overflow');
    const clock = { ...videoClock, timebase: time(1) };
    const wider: ClipTimeMapping = {
      start: timeline(0),
      source: { start: media(-max, clock), end: media(max, clock) },
      rate: time(2),
    };
    expect(clipTimelineRange(wider).end).toEqual(timeline(max));
    const source = media(max - 2, clock);
    expect(sourceToTimeline(wider, source)).toEqual(timeline(max - 1));
    expect(timelineToSource(wider, timeline(max - 1))).toEqual(source);
  });
});

describe('absolute frame to PCM coverage', () => {
  it.each([24, 25, 30, 60, 24_000, 30_000])('keeps adjacent ranges at %i', (numerator) => {
    const denominator = numerator >= 1000 ? 1001 : 1;
    const fps = time(numerator, denominator);
    const last = Math.floor((24 * 3600 * numerator) / denominator);
    for (const rate of [44_100, 48_000]) {
      for (const frame of [0, 1, 2, last - 1, last]) {
        const { first, end } = frameSampleRange(frame, fps, rate);
        expect(end).toBe(frameSampleRange(frame + 1, fps, rate).first);
        for (const [index, sample] of [
          [frame, first],
          [frame + 1, end],
        ]) {
          const delta = sample * numerator - index * denominator * rate;
          expect(delta).toBeGreaterThanOrEqual(0);
          expect(delta).toBeLessThan(numerator);
        }
      }
    }
  });
  it('refuses unsafe indices and keeps non-grid edits strict', () => {
    const fps = time(30_000, 1001);
    expect(frameSampleRange(0, fps, 48_000)).toEqual({ first: 0, end: 1602 });
    expect(() => sampleIndex(frameTime(1, fps), 48_000)).toThrow('between');
    expect(() => frameSampleRange(max - 1, time(1), 2)).toThrow('overflow');
    expect(() => frameSampleRange(1, fps, 0)).toThrow('sample rate');
  });
});
