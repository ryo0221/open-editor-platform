import type { Decimal, Rounding } from '@editor-platform/calculation-core';

/** Sum floor((rate * i + offset) / denominator) over 0 <= i < count. */
function sumFloors(count: bigint, denominator: bigint, rate: bigint, offset: bigint): bigint {
  let total = 0n;
  // Reduce the integer parts, then exchange the axes of the remaining lattice points.
  while (count > 0n) {
    total += ((count * (count - 1n)) / 2n) * (rate / denominator);
    total += count * (offset / denominator);
    rate %= denominator;
    offset %= denominator;
    const height = count * rate + offset;
    if (height < denominator) break;
    count = height / denominator;
    offset = height % denominator;
    [rate, denominator] = [denominator, rate];
  }
  return total;
}

function sumRounded(count: bigint, start: bigint, rate: bigint, unit: bigint, rounding: Rounding) {
  const offset = start * rate;
  if (rounding === 'floor') return sumFloors(count, unit, rate, offset);
  if (rounding === 'ceil') return sumFloors(count, unit, rate, offset + unit - 1n);
  const halfUp = sumFloors(count, 2n * unit, 2n * rate, 2n * offset + unit);
  if (rounding === 'half-up') return halfUp;
  // Half-even rounds down at even + 0.5, exactly when 2 * amount == unit (mod 4 * unit).
  const ties = 2n * offset + 3n * unit;
  return (
    halfUp -
    (sumFloors(count, 4n * unit, 2n * rate, ties) -
      sumFloors(count, 4n * unit, 2n * rate, ties - 1n))
  );
}

/** Find the first whole count reaching the rounded fixed charge at a positive unit margin. */
export function firstRoundedBreakEven(
  price: Decimal,
  cost: Decimal,
  roundedFixed: Decimal,
  minorScale: number,
  rounding: Rounding,
): bigint {
  const scale = Math.max(price.scale, cost.scale, minorScale);
  const unit = 10n ** BigInt(scale - minorScale);
  const rate = (amount: Decimal) => amount.coefficient * 10n ** BigInt(scale - amount.scale);
  const revenue = rate(price);
  const variableCost = rate(cost);
  const fixed = rate(roundedFixed) / unit;
  if (fixed === 0n) return 0n;

  const margin = revenue - variableCost;
  const lower = ((fixed - 1n) * unit) / margin;
  const upper = (fixed * unit + margin - 1n) / margin;

  // The rounding error of the difference is at most one minor unit. The exact endpoints can
  // include half-even ties. In between, each rounded contribution is either fixed or fixed - 1.
  const meetsFixedCharge = (count: bigint) =>
    sumRounded(1n, count, revenue, unit, rounding) -
      sumRounded(1n, count, variableCost, unit, rounding) >=
    fixed;
  if (meetsFixedCharge(lower)) return lower;
  const start = lower + 1n;
  const reachesBreakEven = (end: bigint) => {
    const count = end - start;
    return (
      sumRounded(count, start, revenue, unit, rounding) -
        sumRounded(count, start, variableCost, unit, rounding) >
      (fixed - 1n) * count
    );
  };
  if (!reachesBreakEven(upper)) return meetsFixedCharge(upper) ? upper : upper + 1n;

  // The contribution can dip again, but the existence of a break-even count in a prefix is
  // monotone. Search those prefixes so even very small margins stay cheap to evaluate.
  let first = start;
  let last = upper - 1n;
  while (first < last) {
    const middle = (first + last) / 2n;
    if (reachesBreakEven(middle + 1n)) last = middle;
    else first = middle + 1n;
  }
  return first;
}
