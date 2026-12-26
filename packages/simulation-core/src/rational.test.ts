import { execFileSync } from 'node:child_process';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { it, expect } from 'vitest';
import { binary64, parseRatio, displayRatio, outwardSpan } from './rational';

it.runIf(process.env.CAD_CONTROL_PYTHON)(
  'matches Fraction for nearest and directed binary64 conversion',
  () => {
    const script = fileURLToPath(
      new URL('../../../scripts/fem-mesher/test_rational_bounds.py', import.meta.url),
    );
    const rows: [string, number, number, number][] = JSON.parse(
      execFileSync(process.env.CAD_CONTROL_PYTHON!, [script], { encoding: 'utf8' }),
    );
    expect(rows.length).toBeGreaterThan(20);
    for (const [text, nearest, lo, hi] of rows) {
      expect(displayRatio(text)).toBe(nearest);
      expect(outwardSpan([text, text])).toEqual([lo, hi]);
    }
  },
);
it('rejects reversed endpoints even when both display as one', () => {
  const k = 10n ** 404n;
  const x = String(k + 1n) + '/' + String(k);
  expect(displayRatio(x)).toBe(1);
  expect(() => outwardSpan([x, '1'])).toThrow();
  expect(outwardSpan(['1', x])).toEqual([1, 1 + Number.EPSILON]);
});
it('rejects invalid and out-of-range evidence', () => {
  for (const q of ['1/0', '1/-2', '1/2/3', 'NaN', String(10n ** 404n)])
    expect(() => displayRatio(q)).toThrow();
  expect(() => binary64(parseRatio(String(2n ** 1024n - 1n)), 'upper')).toThrow();
});
