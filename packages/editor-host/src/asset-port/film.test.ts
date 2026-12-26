import { expect, it } from 'vitest';
import { containsSourceMediaRange, type SourceMediaRange } from './film';

it('checks the original PTS timebase and distinguishes sample indexes', () => {
  const pts: SourceMediaRange = {
    space: 'source-media',
    unit: 'pts',
    start: -4,
    end: 6,
    timebase: { numerator: 1, denominator: 48_000 },
  };
  const samples: SourceMediaRange = {
    space: 'source-media',
    unit: 'sample',
    start: 0,
    end: 6,
    sampleRate: 48_000,
  };
  expect(containsSourceMediaRange(pts, { ...pts, start: -2 })).toBe(true);
  expect(containsSourceMediaRange(pts, { ...pts, start: -5 })).toBe(false);
  expect(
    containsSourceMediaRange(pts, { ...pts, timebase: { numerator: 1, denominator: 90_000 } }),
  ).toBe(false);
  expect(containsSourceMediaRange(pts, samples)).toBe(false);
  expect(containsSourceMediaRange(samples, { ...samples, start: 1 })).toBe(true);
  expect(containsSourceMediaRange(samples, { ...samples, sampleRate: 44_100 })).toBe(false);
  expect(containsSourceMediaRange(samples, { ...samples, start: 1.5 })).toBe(false);
  expect(containsSourceMediaRange(samples, { ...samples, end: Number.MAX_SAFE_INTEGER + 1 })).toBe(
    false,
  );
});
