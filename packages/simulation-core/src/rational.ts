/** Exact CAD evidence. Denominators are strictly positive. */
type Ratio = { n: bigint; d: bigint };

export function parseRatio(value: string): Ratio {
  if (typeof value !== 'string' || !/^-?\d+(?:\/[1-9]\d*)?$/.test(value))
    throw Error('invalid rational');
  const [n, d = '1'] = value.split('/');
  return { n: BigInt(n), d: BigInt(d) };
}

export function decimalRatio(value: string): Ratio {
  if (typeof value !== 'string' || !/^\d+(?:\.\d+)?$/.test(value)) throw Error('invalid decimal');
  const [a, b = ''] = value.split('.');
  return { n: BigInt(a + b), d: 10n ** BigInt(b.length) };
}

export function compareRatios(a: Ratio, b: Ratio) {
  return a.n * b.d - b.n * a.d;
}

/** Divide in integer arithmetic at the binary64 spacing of the quotient.
 * Only the rounded significand (at most 2^53) becomes a Number.
 * Nearest uses ties to even, directed bounds also cover subnormal values. */
export function binary64({ n, d }: Ratio, mode: 'nearest' | 'lower' | 'upper'): number {
  if (d <= 0n) throw Error('invalid denominator');
  if (n === 0n) return 0;
  const negative = n < 0n;
  const a = negative ? -n : n;
  let e = a.toString(2).length - d.toString(2).length;
  if (e >= 0 ? a < d << BigInt(e) : a << BigInt(-e) < d) e--;
  if (e > 1023) throw Error('out of display range');
  const shift = Math.max(-1074, e - 52);
  const num = a << BigInt(Math.max(0, -shift)),
    den = d << BigInt(Math.max(0, shift));
  let m = num / den;
  const rem = num % den;
  const increment =
    mode === 'nearest'
      ? 2n * rem > den || (2n * rem === den && m % 2n === 1n)
      : rem !== 0n && (mode === 'lower') === negative;
  if (increment) m++;
  const result = Number(m) * 2 ** shift;
  if (!Number.isFinite(result)) throw Error('out of display range');
  return negative ? -result : result;
}

export function displayRatio(value: string) {
  return binary64(parseRatio(value), 'nearest');
}

export function outwardSpan(span: string[]) {
  if (!Array.isArray(span) || span.length !== 2) throw Error('invalid interval');
  const [a, b] = span.map(parseRatio);
  if (compareRatios(a, b) > 0n) throw Error('reversed interval');
  return [binary64(a, 'lower'), binary64(b, 'upper')];
}
