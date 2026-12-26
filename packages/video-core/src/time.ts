/** Provisional rational seconds. JSON boundaries contain safe integers only. */
export interface Time {
  value: number;
  timescale: number;
}
const MAX = BigInt(Number.MAX_SAFE_INTEGER);
function gcd(a: bigint, b: bigint): bigint {
  a = a < 0n ? -a : a;
  while (b) [a, b] = [b, a % b];
  return a;
}
function reduced(n: bigint, d: bigint): Time {
  if (d <= 0n) throw new Error('Time denominator must be positive');
  const factor = gcd(n, d);
  n /= factor;
  d /= factor;
  if (n > MAX || n < -MAX || d > MAX) throw new Error('Time overflow');
  return { value: Number(n), timescale: Number(d) };
}
export function time(value: number, timescale = 1): Time {
  if (!Number.isSafeInteger(value) || !Number.isSafeInteger(timescale))
    throw new Error('Unsafe time');
  return reduced(BigInt(value), BigInt(timescale));
}
export function isTime(value: unknown): value is Time {
  if (!value || typeof value !== 'object') return false;
  const t = value as Time;
  if (
    Object.keys(t).length !== 2 ||
    !Number.isSafeInteger(t.value) ||
    !Number.isSafeInteger(t.timescale) ||
    t.timescale <= 0 ||
    Object.is(t.value, -0)
  )
    return false;
  const canonical = time(t.value, t.timescale);
  return canonical.value === t.value && canonical.timescale === t.timescale;
}
function check(t: Time) {
  if (!isTime(t)) throw new Error('Noncanonical time');
}
export function add(a: Time, b: Time): Time {
  check(a);
  check(b);
  return reduced(
    BigInt(a.value) * BigInt(b.timescale) + BigInt(b.value) * BigInt(a.timescale),
    BigInt(a.timescale) * BigInt(b.timescale),
  );
}
export function subtract(a: Time, b: Time): Time {
  check(b);
  return add(a, { value: -b.value || 0, timescale: b.timescale });
}
export function multiply(a: Time, b: Time): Time {
  check(a);
  check(b);
  return reduced(BigInt(a.value) * BigInt(b.value), BigInt(a.timescale) * BigInt(b.timescale));
}
export function compare(a: Time, b: Time): number {
  check(a);
  check(b);
  const delta = BigInt(a.value) * BigInt(b.timescale) - BigInt(b.value) * BigInt(a.timescale);
  return delta < 0n ? -1 : delta > 0n ? 1 : 0;
}
/** Exact sample boundary; never silently rounds source audio edits. */
export function sampleIndex(t: Time, sampleRate: number): number {
  if (!Number.isSafeInteger(sampleRate) || sampleRate <= 0) throw new Error('Invalid sample rate');
  const scaled = multiply(t, time(sampleRate));
  if (scaled.timescale !== 1) throw new Error('Edit is between source samples');
  return scaled.value;
}
/** CFR output timestamps computed from index, never accumulated rounded deltas. */
export function frameTime(index: number, fps: Time): Time {
  if (!Number.isSafeInteger(index) || index < 0 || !isTime(fps) || fps.value <= 0)
    throw new Error('Invalid frame');
  return multiply(time(index), time(fps.timescale, fps.value));
}

export const ANIMATION_TICKS_PER_SECOND = 240_000;

/** Native media grid. The presentation origin is retained separately from PTS zero. */
export type SourceMediaClock = { presentationOrigin: Time } & (
  | { unit: 'pts'; timebase: Time }
  | { unit: 'sample'; sampleRate: number }
);

export interface SourceMediaTime {
  space: 'source-media';
  /** Original PTS or sample index, in the units of the clock. */
  position: number;
  clock: SourceMediaClock;
}

export interface SourceCompositionTime {
  space: 'source-composition';
  tick: number;
}

export interface TimelineTime {
  space: 'timeline';
  seconds: Time;
}

export interface CueLocalTime {
  space: 'cue-local';
  seconds: Time;
}

export type ClipSourceTime = SourceMediaTime | SourceCompositionTime;
export type CoordinateTime = ClipSourceTime | TimelineTime | CueLocalTime;

export interface TimeRange<T extends CoordinateTime = CoordinateTime> {
  start: T;
  end: T;
}

export interface ClipTimeMapping {
  start: TimelineTime;
  source: TimeRange<ClipSourceTime>;
  /** Source seconds per timeline second. */
  rate: Time;
}

export function animationTickToTime(tick: number): Time {
  return time(tick, ANIMATION_TICKS_PER_SECOND);
}

function animationTick(t: Time, forFrame: boolean): number {
  check(t);
  const numerator = BigInt(t.value) * BigInt(ANIMATION_TICKS_PER_SECOND);
  const denominator = BigInt(t.timescale);
  const remainder = numerator % denominator;
  if (!forFrame && remainder !== 0n) throw new Error('Edit is between animation ticks');
  const quotient = numerator / denominator;
  const tick = remainder < 0n ? quotient - 1n : quotient;
  if (tick < -MAX || tick > MAX) throw new Error('Time overflow');
  return Number(tick);
}

/** Exact conversion for edit boundaries, including trim and split. */
export function timeToAnimationTick(t: Time): number {
  return animationTick(t, false);
}

/** Frame evaluation floors towards negative infinity. */
export function animationTickForFrame(t: Time): number {
  return animationTick(t, true);
}

function mediaTimebase(clock: SourceMediaClock): Time {
  check(clock.presentationOrigin);
  if (clock.unit === 'sample') return time(1, clock.sampleRate);
  if (clock.unit !== 'pts') throw new Error('Invalid media clock unit');
  check(clock.timebase);
  if (clock.timebase.value <= 0) throw new Error('Invalid media timebase');
  return clock.timebase;
}

/** Exact inverse of raw media position to seconds, with the original clock retained. */
export function timeToSourceMedia(seconds: Time, clock: SourceMediaClock): SourceMediaTime {
  const step = mediaTimebase(clock);
  check(seconds);
  if (seconds.value < 0 && clock.presentationOrigin.value >= 0)
    throw new Error('Negative time requires a negative media origin');
  if (clock.unit === 'sample')
    return { space: 'source-media', position: sampleIndex(seconds, clock.sampleRate), clock };
  const pts = multiply(seconds, time(step.timescale, step.value));
  if (pts.timescale !== 1) throw new Error('Edit is between media PTS positions');
  return { space: 'source-media', position: pts.value, clock };
}

/** Seconds relative to the coordinate's own zero (raw PTS zero for source media). */
export function coordinateSeconds(at: CoordinateTime): Time {
  switch (at.space) {
    case 'source-media': {
      const step = mediaTimebase(at.clock);
      if (at.position < 0 && at.clock.presentationOrigin.value >= 0)
        throw new Error('Negative time requires a negative media origin');
      return multiply(time(at.position), step);
    }
    case 'source-composition':
      if (at.tick < 0) throw new Error('Negative composition time');
      return animationTickToTime(at.tick);
    case 'timeline':
    case 'cue-local':
      check(at.seconds);
      if (at.seconds.value < 0) throw new Error(`Negative ${at.space} time`);
      return at.seconds;
    default:
      throw new Error('Invalid time coordinate');
  }
}

function requireSameCoordinate(a: CoordinateTime, b: CoordinateTime): void {
  if (a.space !== b.space) throw new Error('Time coordinates differ');
  if (
    a.space === 'source-media' &&
    b.space === 'source-media' &&
    (a.clock.unit !== b.clock.unit ||
      compare(a.clock.presentationOrigin, b.clock.presentationOrigin) !== 0 ||
      compare(mediaTimebase(a.clock), mediaTimebase(b.clock)) !== 0)
  ) {
    throw new Error('Media clocks differ');
  }
}

function rangeSeconds(range: TimeRange): { start: Time; end: Time } {
  const start = coordinateSeconds(range.start);
  const end = coordinateSeconds(range.end);
  requireSameCoordinate(range.start, range.end);
  if (compare(start, end) >= 0) throw new Error('Time range must have positive length');
  return { start, end };
}

function inTimeRange(at: Time, { start, end }: { start: Time; end: Time }): boolean {
  return compare(at, start) >= 0 && compare(at, end) < 0;
}

export function containsTime(range: TimeRange, at: CoordinateTime): boolean {
  const bounds = rangeSeconds(range);
  const seconds = coordinateSeconds(at);
  requireSameCoordinate(range.start, at);
  return inTimeRange(seconds, bounds);
}

/** Evaluate offset + (at - origin) * scale before reducing the result. */
function mapTime(at: Time, origin: Time, scale: Time, offset: Time): Time {
  const delta =
    BigInt(at.value) * BigInt(origin.timescale) - BigInt(origin.value) * BigInt(at.timescale);
  const divisor = BigInt(at.timescale) * BigInt(origin.timescale) * BigInt(scale.timescale);
  return reduced(
    BigInt(offset.value) * divisor + delta * BigInt(scale.value) * BigInt(offset.timescale),
    divisor * BigInt(offset.timescale),
  );
}

function clipTimes(mapping: ClipTimeMapping) {
  if (mapping.start.space !== 'timeline') throw new Error('Clip start must be on the timeline');
  if (
    mapping.source.start.space !== 'source-media' &&
    mapping.source.start.space !== 'source-composition'
  )
    throw new Error('Invalid clip source coordinate');
  check(mapping.rate);
  if (mapping.rate.value <= 0) throw new Error('Clip rate must be positive');
  return { start: coordinateSeconds(mapping.start), source: rangeSeconds(mapping.source) };
}

export function clipTimelineRange(mapping: ClipTimeMapping): TimeRange<TimelineTime> {
  const { start, source } = clipTimes(mapping);
  const inverseRate = time(mapping.rate.timescale, mapping.rate.value);
  const end = mapTime(source.end, source.start, inverseRate, start);
  return { start: mapping.start, end: { space: 'timeline', seconds: end } };
}

export function sourceToTimeline(mapping: ClipTimeMapping, at: ClipSourceTime): TimelineTime {
  const { start, source } = clipTimes(mapping);
  const seconds = coordinateSeconds(at);
  requireSameCoordinate(mapping.source.start, at);
  if (!inTimeRange(seconds, source)) throw new Error('Time is outside the clip');
  const inverseRate = time(mapping.rate.timescale, mapping.rate.value);
  return { space: 'timeline', seconds: mapTime(seconds, source.start, inverseRate, start) };
}

/** Exact source position for evaluation, including positions between grid points. */
export function timelineToSourceSeconds(mapping: ClipTimeMapping, at: TimelineTime): Time {
  const { start, source } = clipTimes(mapping);
  requireSameCoordinate(mapping.start, at);
  const seconds = mapTime(coordinateSeconds(at), start, mapping.rate, source.start);
  if (!inTimeRange(seconds, source)) throw new Error('Time is outside the clip');
  return seconds;
}

/** Convert a timeline edit back to its native source grid. */
export function timelineToSource(mapping: ClipTimeMapping, at: TimelineTime): ClipSourceTime {
  const seconds = timelineToSourceSeconds(mapping, at);
  const source = mapping.source.start;
  if (source.space === 'source-media') return timeToSourceMedia(seconds, source.clock);
  return { space: 'source-composition', tick: timeToAnimationTick(seconds) };
}

/** Half-open output PCM coverage. Edits still require exact sampleIndex. */
export function frameSampleRange(index: number, fps: Time, sampleRate: number) {
  if (!Number.isSafeInteger(sampleRate) || sampleRate <= 0) throw new Error('Invalid sample rate');
  function boundary(at: Time) {
    const n = BigInt(at.value) * BigInt(sampleRate);
    const d = BigInt(at.timescale);
    const sample = (n + d - 1n) / d;
    if (sample > MAX) throw new Error('Sample index overflow');
    return Number(sample);
  }
  return { first: boundary(frameTime(index, fps)), end: boundary(frameTime(index + 1, fps)) };
}
