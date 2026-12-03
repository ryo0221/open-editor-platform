import {
  CalculationError,
  greatestCommonDivisor,
  multiply,
  persistedDecimalDigits,
  type Decimal,
  type Rounding,
} from '@editor-platform/calculation-core';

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
function firstRoundedBreakEven(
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

function requiredQuantityStep(rate: Decimal, count: bigint): bigint {
  const coefficient = rate.coefficient * count;
  const excessDigits = coefficient.toString().length - persistedDecimalDigits;
  if (excessDigits <= 0) return 1n;
  if (excessDigits > rate.scale) throw new CalculationError('numeric-overflow');
  const divisor = 10n ** BigInt(excessDigits);
  if (coefficient % divisor === 0n) return 1n;
  return divisor / greatestCommonDivisor(rate.coefficient, divisor);
}

/** Find the first profitable count whose unrounded account amounts fit the persisted precision. */
export function firstPersistableRoundedBreakEven(
  price: Decimal,
  cost: Decimal,
  roundedFixed: Decimal,
  minorScale: number,
  rounding: Rounding,
): bigint {
  let step = 1n;
  let revenuePerStep = price;
  let costPerStep = cost;
  for (;;) {
    const count = firstRoundedBreakEven(
      revenuePerStep,
      costPerStep,
      roundedFixed,
      minorScale,
      rounding,
    );
    const revenueStep = requiredQuantityStep(revenuePerStep, count);
    const costStep = requiredQuantityStep(costPerStep, count);
    if (revenueStep === 1n && costStep === 1n) return count * step;

    // A later candidate cannot have fewer unnormalized coefficient digits. It must cancel at least these
    // many trailing zeros from both accounts. Restrict the next search to the common step.
    const nextStep = (revenueStep / greatestCommonDivisor(revenueStep, costStep)) * costStep;
    const multiplier = { coefficient: nextStep, scale: 0 };
    step *= nextStep;
    revenuePerStep = multiply(revenuePerStep, multiplier);
    costPerStep = multiply(costPerStep, multiplier);
  }
}

function lowerBound(start: bigint, end: bigint, matches: (index: bigint) => boolean): bigint {
  while (start < end) {
    const middle = (start + end) / 2n;
    if (matches(middle)) end = middle;
    else start = middle + 1n;
  }
  return start;
}

/** Count rounded costs equal to the residue modulo a power of ten. */
function countCostResidue(
  count: bigint,
  rate: bigint,
  offset: bigint,
  unit: bigint,
  modulus: bigint,
  residue: bigint,
  rounding: Rounding,
): bigint {
  if (modulus === 1n) return count;
  const half = rounding === 'half-up' || rounding === 'half-even';
  const denominator = half ? 2n * unit : unit;
  const coefficient = half ? 2n * rate : rate;
  const roundedOffset = half ? 2n * offset + unit : offset + (rounding === 'ceil' ? unit - 1n : 0n);
  function sumQuotients(shift: bigint) {
    const divisor = modulus * denominator;
    const sum = sumFloors(count, divisor, coefficient, roundedOffset + shift * denominator);
    if (rounding !== 'half-even') return sum;
    const roundedUp = (modulus - shift) % modulus;
    if (roundedUp % 2n === 0n) return sum;
    // At a half-even tie rounded down, the half-up result is odd. The quotient changes
    // only if that odd result plus the shift was divisible by the modulus.
    const tieOffset = 2n * offset + 2n * modulus * unit - (2n * roundedUp - 1n) * unit;
    return (
      sum -
      (sumFloors(count, 2n * modulus * unit, 2n * rate, tieOffset) -
        sumFloors(count, 2n * modulus * unit, 2n * rate, tieOffset - 1n))
    );
  }
  const shift = modulus - residue;
  return sumQuotients(shift) - sumQuotients(shift - 1n);
}

const amountLimit = 10n ** BigInt(persistedDecimalDigits);

function precisionRanges(rate: Decimal, minimumDrop: number, maximum: bigint) {
  const ranges: { multiple: bigint; maximum: bigint }[] = [];
  for (let drop = minimumDrop; drop <= rate.scale; drop++) {
    const divisor = 10n ** BigInt(drop);
    const limit = rate.coefficient ? (amountLimit * divisor - 1n) / rate.coefficient : maximum;
    ranges.push({
      multiple: divisor / greatestCommonDivisor(rate.coefficient, divisor),
      maximum: limit < maximum ? limit : maximum,
    });
    if (limit >= maximum) break;
  }
  return ranges;
}

/** Continue past an overflowing result, using the same minor units as monthly postings. */
export function nextBookableRoundedBreakEven(
  price: Decimal,
  cost: Decimal,
  roundedFixed: Decimal,
  minorScale: number,
  rounding: Rounding,
  minimum: bigint,
  maximum: bigint,
): bigint {
  const minorUnits = 10n ** BigInt(minorScale);
  const priceUnit = 10n ** BigInt(price.scale);
  const costUnit = 10n ** BigInt(cost.scale);
  const priceRate = price.coefficient * minorUnits;
  const costRate = cost.coefficient * minorUnits;
  const fixed = (roundedFixed.coefficient * minorUnits) / 10n ** BigInt(roundedFixed.scale);
  const costRanges = precisionRanges(cost, 0, maximum);
  let best = maximum + 1n;

  // A profitable count with an overflowing total or profit has revenue at least amountLimit
  // in minor units. Persistable revenue at that magnitude is exact and has at least one trailing zero.
  // For a profit needing more trailing zeros, the larger revenue needs at least that many.
  for (let profitZeros = 0; profitZeros <= minorScale; profitZeros++) {
    const profitModulus = 10n ** BigInt(profitZeros);
    const priceRanges = precisionRanges(
      price,
      Math.max(0, price.scale - minorScale + Math.max(1, profitZeros)),
      maximum,
    );
    for (const priceRange of priceRanges) {
      for (const costRange of costRanges) {
        const limit =
          priceRange.maximum < costRange.maximum ? priceRange.maximum : costRange.maximum;
        if (limit < minimum) continue;
        const stride =
          (priceRange.multiple / greatestCommonDivisor(priceRange.multiple, costRange.multiple)) *
          costRange.multiple;
        // The revenue increment is a multiple of ten minor units, so even half-even
        // ties preserve the monotonicity of profit along this progression.
        const first = (minimum + stride - 1n) / stride;
        const upper = limit < best ? limit : best - 1n;
        const end = upper / stride + 1n;
        if (first >= end) continue;
        const quantity = (index: bigint) => index * stride;
        const totalCost = (index: bigint) =>
          sumRounded(1n, quantity(index), costRate, costUnit, rounding) + fixed;
        const profit = (index: bigint) =>
          (priceRate * quantity(index)) / priceUnit - totalCost(index);
        const start = lowerBound(first, end, (index) => profit(index) >= 0n);
        const profitEnd = lowerBound(
          start,
          end,
          (index) => profit(index) >= amountLimit * profitModulus,
        );
        for (let costZeros = 0; costZeros <= minorScale; costZeros++) {
          const costModulus = 10n ** BigInt(costZeros);
          const last = lowerBound(
            start,
            profitEnd,
            (index) => totalCost(index) >= amountLimit * costModulus,
          );
          if (start >= last) continue;
          const modulus = costModulus > profitModulus ? costModulus : profitModulus;
          const residue = (modulus - (fixed % modulus)) % modulus;
          // Revenue is divisible by the profit modulus. The appropriate cost residue
          // makes both the total cost and the resulting profit persistable.
          const costOffset = costRate * quantity(start);
          const hasMatch = (index: bigint) =>
            countCostResidue(
              index - start + 1n,
              costRate * stride,
              costOffset,
              costUnit,
              modulus,
              residue,
              rounding,
            ) > 0n;
          const match = lowerBound(start, last, hasMatch);
          if (match < last && quantity(match) < best) best = quantity(match);
        }
      }
    }
  }
  if (best > maximum) throw new CalculationError('numeric-overflow');
  return best;
}
