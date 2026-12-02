import { clone } from '@editor-platform/artifact-core';
import {
  add,
  assertJson,
  CalculationError,
  convert,
  decimal,
  divide,
  evaluateScalar,
  formatDecimal,
  identifier,
  multiply,
  record,
  type Decimal,
  type ScalarValue,
} from '@editor-platform/calculation-core';
import { kpiLimits, kpiSlotKey, type KpiDatum, type KpiQuality, type KpiSlot } from './model';
import { indexKpiContent, kpiDefinitionPair, kpiMonth, kpiPeriod } from './validation';

export type KpiReading =
  | {
      state: 'known';
      decimal: string;
      quality: KpiQuality;
      evidenceIds: string[];
    }
  | { state: 'missing' | 'error'; reason: string };

type Known = Extract<KpiReading, { state: 'known' }>;

export interface KpiRange extends Omit<KpiSlot, 'periodKey'> {
  firstMonth: string;
  endExclusive: string;
  /** Explicit, non-overlapping parts that cover the requested scope exactly. */
  parts?: string[];
  /** An explicit definition for a month that was recorded under an equivalent revision. */
  definitionsByMonth?: Record<string, string>;
}

const zero = decimal('0');

function propagate(
  values: KpiReading[],
  defaultQuality: KpiQuality,
  compute: (values: Known[]) => Decimal,
): KpiReading {
  const invalid =
    values.find((entry) => entry.state === 'error') ??
    values.find((entry) => entry.state === 'missing');
  if (invalid) return invalid;
  const known = values as Known[];
  const quality = known.some((entry) => entry.quality === 'estimated')
    ? 'estimated'
    : known.some((entry) => entry.quality === 'planned')
      ? 'planned'
      : known.length
        ? 'observed'
        : defaultQuality;
  try {
    return {
      state: 'known',
      decimal: formatDecimal(compute(known)),
      quality,
      evidenceIds: [...new Set(known.flatMap((entry) => entry.evidenceIds))].sort(),
    };
  } catch (error) {
    if (!(error instanceof CalculationError)) throw error;
    return { state: 'error', reason: error.code };
  }
}

function requireActualEvidence(series: KpiSlot['series'], reading: KpiReading): KpiReading {
  if (
    series === 'actual' &&
    reading.state === 'known' &&
    (reading.quality !== 'observed' || reading.evidenceIds.length === 0)
  )
    return { state: 'missing', reason: 'observation-required' };
  return reading;
}

function fallbackQuality(series: KpiSlot['series']): KpiQuality {
  return series === 'actual' ? 'observed' : series === 'target' ? 'planned' : 'estimated';
}

function readDatum(datum: KpiDatum | undefined): KpiReading {
  return datum?.state === 'known'
    ? {
        state: 'known',
        decimal: datum.decimal,
        quality: datum.quality,
        evidenceIds: [datum.evidenceId],
      }
    : { state: 'missing', reason: datum?.reason ?? 'unobserved-slot' };
}

function sum(readings: Known[]) {
  return readings.reduce((total, reading) => add(total, decimal(reading.decimal, false)), zero);
}

/** Build the evaluator from a private validated snapshot. Forecast overrides only read forecast slots. */
export function createKpiEvaluator(input: unknown) {
  assertJson(input);
  const index = indexKpiContent(clone(input));
  const resultCache = new Map<string, KpiReading>();

  function requireMonth(periodKey: string) {
    const month = kpiMonth(periodKey);
    if (month < index.start || month >= index.end)
      throw new CalculationError('period-out-of-bounds');
    return month;
  }

  function requireQuery(slot: Omit<KpiSlot, 'periodKey'>) {
    const definition = index.definitions.get(slot.definitionId);
    if (!definition) throw new CalculationError('missing-definition', slot.definitionId);
    const coverage = index.coverages.get(slot.coverageKey);
    if (!coverage) throw new CalculationError('missing-coverage', slot.coverageKey);
    if (coverage.populationId !== definition.populationId)
      throw new CalculationError('coverage-population-mismatch');
    if (slot.series !== 'actual' && slot.series !== 'target' && slot.series !== 'forecast')
      throw new CalculationError('invalid-series');
    if (
      slot.scenarioId !== undefined &&
      (slot.series !== 'forecast' || !index.scenarios.has(slot.scenarioId))
    )
      throw new CalculationError('invalid-scenario-slot');
    return { definition, coverage };
  }

  function evaluate(slot: KpiSlot): KpiReading {
    const key = kpiSlotKey(slot);
    const cached = resultCache.get(key);
    if (cached) return cached;
    if (resultCache.size >= kpiLimits.slots) throw new CalculationError('slot-limit');
    const definition = index.definitions.get(slot.definitionId)!;
    const rollup = definition.rollup;
    const formula = index.formulas.get(slot.definitionId);
    const policy = fallbackQuality(slot.series);
    let result: KpiReading;
    const target = slot.series === 'target' ? index.inputs.get(key) : undefined;
    if (target) {
      result = readDatum(target);
    } else if (rollup.kind === 'ratio') {
      result = ratio(
        [evaluate({ ...slot, definitionId: rollup.numeratorId })],
        [evaluate({ ...slot, definitionId: rollup.denominatorId })],
        rollup,
        definition.unit,
        policy,
      );
    } else if (rollup.kind === 'weighted-mean') {
      result = weightedMean(
        [evaluate({ ...slot, definitionId: rollup.valueId })],
        [evaluate({ ...slot, definitionId: rollup.weightId })],
        rollup.valueId,
        definition.unit,
        policy,
      );
    } else if (!formula) {
      const datum =
        index.inputs.get(key) ??
        (slot.scenarioId === undefined
          ? undefined
          : index.inputs.get(kpiSlotKey({ ...slot, scenarioId: undefined })));
      result = readDatum(datum);
    } else {
      const ids = [...formula.dependencies];
      const values = ids.map((definitionId) => evaluate({ ...slot, definitionId }));
      result = propagate(values, policy, (known) => {
        const fields: Record<string, ScalarValue> = Object.create(null);
        ids.forEach((id, i) => {
          fields[id] = known[i].decimal;
        });
        const value = evaluateScalar(formula.scalar, formula.environment, fields, {});
        return convert(decimal(value as string, false), formula.unit, definition.unit);
      });
    }
    if (resultCache.size >= kpiLimits.slots) throw new CalculationError('slot-limit');
    resultCache.set(key, result);
    return result;
  }

  function month(slot: KpiSlot): KpiReading {
    assertJson(slot);
    record(slot, ['definitionId', 'periodKey', 'series', 'coverageKey'], ['scenarioId']);
    requireQuery(slot);
    requireMonth(slot.periodKey);
    return clone(requireActualEvidence(slot.series, evaluate(slot)));
  }

  function range(request: KpiRange): KpiReading {
    assertJson(request);
    record(
      request,
      ['definitionId', 'series', 'coverageKey', 'firstMonth', 'endExclusive'],
      ['scenarioId', 'parts', 'definitionsByMonth'],
    );
    const { definition, coverage } = requireQuery(request);
    const start = requireMonth(request.firstMonth);
    const end = kpiMonth(request.endExclusive);
    if (end <= start || end > index.end) throw new CalculationError('invalid-period-range');
    const months = Array.from({ length: end - start }, (_, i) => kpiPeriod(start + i));

    const overrides = request.definitionsByMonth === undefined ? {} : request.definitionsByMonth;
    record(overrides, [], months);
    for (const id of Object.values(overrides)) identifier(id);
    const selected = months.map((periodKey) => overrides[periodKey] ?? definition.id);
    const ids = [...new Set([definition.id, ...selected])];
    for (const [i, a] of ids.entries())
      for (const b of ids.slice(i + 1))
        if (!index.equivalences.has(kpiDefinitionPair(a, b)))
          throw new CalculationError('incompatible-definition');

    let scopes = [coverage.key];
    if (request.parts !== undefined) {
      if (
        !Array.isArray(request.parts) ||
        request.parts.length === 0 ||
        request.parts.length > kpiLimits.scopes
      )
        throw new CalculationError('invalid-coverage-parts');
      const allowed = new Set(coverage.leafIds);
      const seen = new Set<string>();
      for (const key of request.parts) {
        const part = index.coverages.get(key);
        if (!part || part.populationId !== coverage.populationId)
          throw new CalculationError('coverage-population-mismatch');
        for (const leaf of part.leafIds) {
          if (!allowed.has(leaf)) throw new CalculationError('coverage-outside-total', leaf);
          if (seen.has(leaf)) throw new CalculationError('overlapping-coverage', leaf);
          seen.add(leaf);
        }
      }
      if (seen.size !== allowed.size) throw new CalculationError('incomplete-coverage');
      scopes = [...request.parts];
    }

    function valuesAt(periodKey: string, definitionId: string) {
      return scopes.map((coverageKey) =>
        evaluate({
          definitionId,
          periodKey,
          coverageKey,
          series: request.series,
          scenarioId: request.scenarioId,
        }),
      );
    }
    const policy = fallbackQuality(request.series);
    const rollup = definition.rollup;
    const finish = (reading: KpiReading) => requireActualEvidence(request.series, reading);
    if (rollup.kind === 'none') throw new CalculationError('rollup-not-supported');
    if (rollup.kind === 'last')
      return finish(propagate(valuesAt(months.at(-1)!, selected.at(-1)!), policy, sum));
    if (rollup.kind === 'sum')
      return finish(
        propagate(
          months.flatMap((periodKey, i) => valuesAt(periodKey, selected[i])),
          policy,
          sum,
        ),
      );
    if (
      request.series === 'target' &&
      months.some((periodKey, i) =>
        [coverage.key, ...scopes].some((coverageKey) =>
          index.inputs.has(
            kpiSlotKey({
              definitionId: selected[i],
              periodKey,
              coverageKey,
              series: 'target',
            }),
          ),
        ),
      )
    )
      return { state: 'missing', reason: 'target-rollup-basis-required' };
    if (rollup.kind === 'ratio') {
      const numerators = months.flatMap((periodKey) => valuesAt(periodKey, rollup.numeratorId));
      const denominators = months.flatMap((periodKey) => valuesAt(periodKey, rollup.denominatorId));
      return finish(ratio(numerators, denominators, rollup, definition.unit, policy));
    }
    if (rollup.kind !== 'weighted-mean') throw new CalculationError('invalid-rollup');
    const values = months.flatMap((periodKey) => valuesAt(periodKey, rollup.valueId));
    const weights = months.flatMap((periodKey) => valuesAt(periodKey, rollup.weightId));
    return finish(weightedMean(values, weights, rollup.valueId, definition.unit, policy));
  }

  function ratio(
    numerators: KpiReading[],
    denominators: KpiReading[],
    rollup: { numeratorId: string; denominatorId: string },
    outputUnit: string,
    policy: KpiQuality,
  ) {
    const numeratorUnit = index.definitions.get(rollup.numeratorId)!.unit;
    const denominatorUnit = index.definitions.get(rollup.denominatorId)!.unit;
    return propagate([...numerators, ...denominators], policy, (known) =>
      convert(
        divide(
          sum(known.slice(0, numerators.length)),
          convert(sum(known.slice(numerators.length)), denominatorUnit, numeratorUnit),
          8,
          'half-even',
        ),
        'dimensionless',
        outputUnit,
      ),
    );
  }

  function weightedMean(
    values: KpiReading[],
    weights: KpiReading[],
    valueId: string,
    outputUnit: string,
    policy: KpiQuality,
  ) {
    const unit = index.definitions.get(valueId)!.unit;
    return propagate([...values, ...weights], policy, (known) => {
      const weightValues = known.slice(values.length);
      const weighted = known.slice(0, values.length).reduce((total, value, i) => {
        const weight = decimal(weightValues[i].decimal, false);
        if (weight.coefficient < 0n) throw new CalculationError('negative-weight');
        return add(total, multiply(decimal(value.decimal, false), weight));
      }, zero);
      return divide(convert(weighted, unit, outputUnit), sum(weightValues), 8, 'half-even');
    });
  }

  return { month, range };
}
