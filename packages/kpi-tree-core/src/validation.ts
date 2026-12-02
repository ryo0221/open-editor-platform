import { canonicalJson } from '@editor-platform/artifact-core';
import {
  assertJson,
  CalculationError,
  compare,
  decimal,
  formatDecimal,
  identifier,
  record,
  sameDimension,
  textValue,
  unitInfo,
} from '@editor-platform/calculation-core';
import { compileKpiExpression } from './formula';
import {
  kpiLimits,
  kpiSchemaVersion,
  kpiSlotKey,
  type KpiContent,
  type KpiDatum,
  type KpiDefinition,
  type KpiExpression,
  type KpiSlot,
} from './model';

const collections = {
  metrics: kpiLimits.metrics,
  definitions: kpiLimits.definitions,
  populations: kpiLimits.scopes,
  coverages: kpiLimits.scopes,
  equivalentDefinitions: kpiLimits.definitions,
  observations: kpiLimits.slots,
  evidence: kpiLimits.slots,
  displayLinks: kpiLimits.edges,
  hypotheses: kpiLimits.edges,
  initiativeLinks: kpiLimits.edges,
  scenarios: kpiLimits.scenarios,
} as const;

function choices(value: unknown, allowed: readonly string[]) {
  if (typeof value !== 'string' || !allowed.includes(value))
    throw new CalculationError('invalid-choice', allowed.join('/'));
}

function boundedInteger(value: unknown, minimum: number, maximum: number) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < minimum || value > maximum)
    throw new CalculationError('invalid-integer');
}

export function kpiMonth(month: unknown): number {
  if (
    typeof month !== 'string' ||
    !/^\d{4}-(0[1-9]|1[0-2])$/.test(month) ||
    month.startsWith('0000')
  )
    throw new CalculationError('invalid-period');
  return Number(month.slice(0, 4)) * 12 + Number(month.slice(5)) - 1;
}

export function kpiPeriod(month: number): string {
  return (
    String(Math.floor(month / 12)).padStart(4, '0') +
    '-' +
    String(1 + (month % 12)).padStart(2, '0')
  );
}

function idList(value: unknown, limit: number, nonEmpty = false): Set<string> {
  if (!Array.isArray(value) || value.length > limit || (nonEmpty && !value.length))
    throw new CalculationError('collection-limit');
  const items = new Set<string>();
  for (const id of value) {
    identifier(id);
    if (items.has(id)) throw new CalculationError('duplicate-id', id);
    items.add(id);
  }
  return items;
}

function addUnique(set: Set<string>, key: string, error: string) {
  if (set.has(key)) throw new CalculationError(error, key);
  set.add(key);
}

function indexById<T>(entries: T[], keyOf: (entry: T) => string) {
  const result = new Map<string, T>();
  for (const entry of entries) {
    const key = keyOf(entry);
    identifier(key);
    if (result.has(key)) throw new CalculationError('duplicate-id', key);
    result.set(key, entry);
  }
  return result;
}

function requireIds(value: object, keys: string[]) {
  const row = value as Record<string, unknown>;
  for (const key of keys) identifier(row[key]);
}

function lookup<T>(entries: ReadonlyMap<string, T>, key: string, error: string): T {
  if (!entries.has(key)) throw new CalculationError(error, key);
  return entries.get(key)!;
}

function assertDag(edges: ReadonlyMap<string, readonly string[]>, error: string) {
  const active = new Set<string>();
  const done = new Set<string>();
  function visit(id: string) {
    if (active.has(id)) throw new CalculationError(error, id);
    if (done.has(id)) return;
    active.add(id);
    for (const next of edges.get(id) ?? []) visit(next);
    active.delete(id);
    done.add(id);
  }
  for (const id of edges.keys()) visit(id);
}

function requireCanonicalDecimal(value: unknown) {
  if (typeof value !== 'string' || formatDecimal(decimal(value)) !== value)
    throw new CalculationError('invalid-decimal');
}

function validateDatum(
  datum: KpiDatum,
  series: KpiSlot['series'],
  evidenceIds: ReadonlySet<string>,
) {
  if (datum?.state === 'missing') {
    record(datum, ['state', 'reason']);
    textValue(datum.reason);
    return;
  }
  record(datum, ['state', 'decimal', 'quality', 'evidenceId']);
  if (datum.state !== 'known') throw new CalculationError('invalid-datum');
  requireCanonicalDecimal(datum.decimal);
  choices(datum.quality, series === 'actual' ? ['observed'] : ['estimated', 'planned']);
  identifier(datum.evidenceId);
  if (!evidenceIds.has(datum.evidenceId)) throw new CalculationError('missing-evidence');
}

function metricReference(definition: KpiDefinition) {
  return {
    metricId: definition.metricId,
    meaning: definition.meaning,
    populationId: definition.populationId,
    unit: definition.unit,
    valueKind: definition.valueKind,
    aggregation: definition.rollup.kind,
  };
}

/** Stable business operands. Names, definition revisions and literal coefficients can change. */
export function kpiMeaning(
  definition: KpiDefinition,
  definitions: ReadonlyMap<string, KpiDefinition>,
) {
  const reference = (id: string) => metricReference(lookup(definitions, id, 'missing-definition'));
  function signature(expression: KpiExpression): unknown {
    if (expression.op === 'literal') {
      const { op, unit, meaning } = expression;
      return { op, unit, meaning };
    }
    if (expression.op === 'ref')
      return { op: expression.op, target: reference(expression.definitionId) };
    return {
      op: expression.op,
      meaning: expression.meaning,
      operands: [signature(expression.left), signature(expression.right)],
    };
  }
  const rollup = definition.rollup;
  const components =
    rollup.kind === 'ratio'
      ? { numerator: reference(rollup.numeratorId), denominator: reference(rollup.denominatorId) }
      : rollup.kind === 'weighted-mean'
        ? { value: reference(rollup.valueId), weight: reference(rollup.weightId) }
        : null;
  return canonicalJson({
    ...metricReference(definition),
    components,
    expression: definition.expression ? signature(definition.expression) : null,
  });
}

/** Cross-revision rollup needs the same evaluator and a direct correspondence. */
function equivalentBasis(definition: KpiDefinition) {
  return canonicalJson({
    ...metricReference(definition),
    rollup: definition.rollup,
    expression: definition.expression ?? null,
  });
}

function hasDivision(expression: KpiExpression): boolean {
  if (expression.op === 'divide') return true;
  return 'left' in expression && (hasDivision(expression.left) || hasDivision(expression.right));
}

export function kpiDefinitionPair(a: string, b: string) {
  return JSON.stringify([a, b].sort());
}

/** Validate untrusted content and build calculation indexes once per read. */
export function indexKpiContent(input: unknown) {
  assertJson(input);
  const raw = record(input, ['schemaVersion', 'calendar', ...Object.keys(collections)]);
  if (raw.schemaVersion !== kpiSchemaVersion) throw new CalculationError('unsupported-schema');
  for (const [key, limit] of Object.entries(collections)) {
    const list = raw[key];
    if (!Array.isArray(list) || list.length > limit)
      throw new CalculationError('collection-limit', key);
  }
  const doc = input as KpiContent;
  record(doc.calendar, ['id', 'timezone', 'firstMonth', 'monthCount']);
  const { id, timezone, firstMonth, monthCount } = doc.calendar;
  identifier(id);
  identifier(timezone);
  try {
    new Intl.DateTimeFormat('en', { timeZone: timezone });
  } catch {
    throw new CalculationError('invalid-timezone');
  }
  boundedInteger(monthCount, 1, kpiLimits.months);
  const start = kpiMonth(firstMonth);
  const end = start + monthCount;
  if (end > 120000) throw new CalculationError('invalid-period');

  for (const item of doc.evidence) {
    record(item, ['id', 'kind', 'note'], ['locator', 'capturedAt']);
    choices(item.kind, ['manual', 'csv', 'saved']);
    textValue(item.note);
    for (const text of [item.locator, item.capturedAt]) if (text !== undefined) textValue(text);
    if (
      item.capturedAt !== undefined &&
      (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(item.capturedAt) ||
        Number.isNaN(Date.parse(item.capturedAt)) ||
        new Date(item.capturedAt).toISOString() !== item.capturedAt)
    )
      throw new CalculationError('invalid-capture-time');
  }
  const evidence = new Set(indexById(doc.evidence, (item) => item.id).keys());
  const populationLeaves = new Map<string, Set<string>>();
  for (const population of doc.populations) {
    record(population, ['id', 'definitionVersion', 'filterEvidenceId', 'leafIds']);
    requireIds(population, ['id', 'definitionVersion', 'filterEvidenceId']);
    if (!evidence.has(population.filterEvidenceId)) throw new CalculationError('missing-evidence');
    if (populationLeaves.has(population.id))
      throw new CalculationError('duplicate-id', population.id);
    populationLeaves.set(population.id, idList(population.leafIds, kpiLimits.scopes, true));
  }
  for (const coverage of doc.coverages) {
    record(coverage, ['key', 'populationId', 'leafIds', 'partitionEvidenceId']);
    requireIds(coverage, ['populationId', 'partitionEvidenceId']);
    if (!evidence.has(coverage.partitionEvidenceId)) throw new CalculationError('missing-evidence');
    const leaves = lookup(populationLeaves, coverage.populationId, 'missing-population');
    for (const leaf of idList(coverage.leafIds, kpiLimits.scopes, true))
      if (!leaves.has(leaf)) throw new CalculationError('coverage-outside-population', leaf);
  }
  const coverages = indexById(doc.coverages, (item) => item.key);

  for (const metric of doc.metrics) {
    record(
      metric,
      ['id', 'role', 'name', 'description', 'activeDefinitionId'],
      ['ownerRef', 'replacesMetricId'],
    );
    choices(metric.role, ['kgi', 'kpi', 'activity']);
    requireIds(metric, ['activeDefinitionId']);
    for (const text of [metric.name, metric.description, metric.ownerRef ?? ''])
      if (text !== undefined) textValue(text);
  }
  const metrics = indexById(doc.metrics, (item) => item.id);
  const replacementEdges = new Map<string, string[]>();
  for (const metric of doc.metrics) {
    if (metric.replacesMetricId === undefined) continue;
    identifier(metric.replacesMetricId);
    lookup(metrics, metric.replacesMetricId, 'missing-replaced-metric');
    replacementEdges.set(metric.id, [metric.replacesMetricId]);
  }
  assertDag(replacementEdges, 'metric-replacement-cycle');
  const currencyUnits = new Set<string>();
  function inspectUnit(unit: string) {
    unitInfo(unit);
    for (const token of unit.split(/[*/]/))
      if (token.startsWith('currency:')) currencyUnits.add(token);
    if (currencyUnits.size > 1) throw new CalculationError('multiple-currencies');
  }
  for (const definition of doc.definitions) {
    record(
      definition,
      ['id', 'metricId', 'unit', 'meaning', 'populationId', 'valueKind', 'rollup', 'direction'],
      ['expression', 'supersedesDefinitionId', 'thresholds'],
    );
    requireIds(definition, ['metricId', 'unit', 'meaning', 'populationId']);
    lookup(metrics, definition.metricId, 'missing-metric');
    lookup(populationLeaves, definition.populationId, 'missing-population');
    inspectUnit(definition.unit);
    choices(definition.valueKind, ['flow', 'stock', 'ratio']);
    choices(definition.direction, ['higher', 'lower', 'range']);
    if (definition.thresholds !== undefined) {
      const { lower, upper, includeLower, includeUpper } = record(
        definition.thresholds,
        ['includeLower', 'includeUpper'],
        ['lower', 'upper'],
      );
      if (typeof includeLower !== 'boolean' || typeof includeUpper !== 'boolean')
        throw new CalculationError('invalid-threshold');
      for (const bound of [lower, upper]) if (bound !== undefined) requireCanonicalDecimal(bound);
      const wrongDirection =
        (definition.direction === 'higher' && (lower === undefined || upper !== undefined)) ||
        (definition.direction === 'lower' && (upper === undefined || lower !== undefined)) ||
        (definition.direction === 'range' && (lower === undefined || upper === undefined));
      if (
        wrongDirection ||
        (typeof lower === 'string' &&
          typeof upper === 'string' &&
          compare(decimal(lower), decimal(upper)) > 0)
      )
        throw new CalculationError('invalid-threshold');
    }
  }
  const definitions = indexById(doc.definitions, (item) => item.id);
  for (const metric of doc.metrics)
    if (lookup(definitions, metric.activeDefinitionId, 'missing-definition').metricId !== metric.id)
      throw new CalculationError('definition-metric-mismatch');

  const formulas = new Map<string, ReturnType<typeof compileKpiExpression>>();
  const formulaEdges = new Map<string, string[]>();
  const evaluationEdges = new Map<string, string[]>();
  const revisionEdges = new Map<string, string[]>();
  for (const definition of doc.definitions) {
    if (definition.supersedesDefinitionId !== undefined) {
      identifier(definition.supersedesDefinitionId);
      const prior = lookup(definitions, definition.supersedesDefinitionId, 'missing-definition');
      if (prior.metricId !== definition.metricId)
        throw new CalculationError('definition-metric-mismatch');
      revisionEdges.set(definition.id, [prior.id]);
    }
    const rollup = definition.rollup;
    const kind = rollup?.kind;
    let aggregateDeps: string[] = [];
    if (kind === 'ratio' || kind === 'weighted-mean') {
      record(
        rollup,
        kind === 'ratio'
          ? ['kind', 'numeratorId', 'denominatorId']
          : ['kind', 'valueId', 'weightId'],
      );
      const left = kind === 'ratio' ? rollup.numeratorId : rollup.valueId;
      const right = kind === 'ratio' ? rollup.denominatorId : rollup.weightId;
      identifier(left);
      identifier(right);
      const a = lookup(definitions, left, 'missing-definition');
      const b = lookup(definitions, right, 'missing-definition');
      if (
        (kind === 'ratio' &&
          (a.rollup?.kind !== 'sum' ||
            !sameDimension(a.unit, b.unit) ||
            !sameDimension(definition.unit, 'dimensionless'))) ||
        (kind === 'weighted-mean' && !sameDimension(a.unit, definition.unit)) ||
        b.rollup?.kind !== 'sum'
      )
        throw new CalculationError('invalid-rollup-unit');
      aggregateDeps = [left, right];
    } else {
      record(rollup, ['kind']);
      choices(kind, ['sum', 'last', 'none']);
    }
    const allowedKinds =
      definition.valueKind === 'flow'
        ? ['sum', 'none']
        : definition.valueKind === 'stock'
          ? ['last', 'none']
          : ['ratio', 'weighted-mean', 'none'];
    if (!allowedKinds.includes(kind)) throw new CalculationError('non-additive-rollup');
    const dimensions = Object.values(unitInfo(definition.unit).dimensions);
    if (kind === 'sum' && dimensions.some((exponent) => exponent < 0))
      throw new CalculationError('non-additive-rollup');
    if (aggregateDeps.length && definition.expression !== undefined)
      throw new CalculationError('rollup-defines-formula');
    const deps: string[] = [];
    if (definition.expression !== undefined) {
      const formula = compileKpiExpression(definition.expression, definitions);
      for (const unit of formula.units) inspectUnit(unit);
      if (formula.meaning !== definition.meaning)
        throw new CalculationError('formula-meaning-mismatch');
      if (!sameDimension(formula.unit, definition.unit))
        throw new CalculationError('unit-mismatch');
      if (kind === 'sum' && dimensions.length === 0 && hasDivision(definition.expression))
        throw new CalculationError('non-additive-rollup');
      formulas.set(definition.id, formula);
      deps.push(...formula.dependencies);
    }
    formulaEdges.set(definition.id, deps);
    evaluationEdges.set(definition.id, [...deps, ...aggregateDeps]);
    for (const dependency of [...deps, ...aggregateDeps])
      if (definitions.get(dependency)!.populationId !== definition.populationId)
        throw new CalculationError('formula-population-mismatch', dependency);
  }
  assertDag(revisionEdges, 'definition-revision-cycle');
  assertDag(formulaEdges, 'formula-cycle');
  assertDag(evaluationEdges, 'aggregate-cycle');

  const signatures = new Map(
    doc.definitions.map((definition) => [definition.id, kpiMeaning(definition, definitions)]),
  );
  for (const definition of doc.definitions) {
    const active = metrics.get(definition.metricId)!.activeDefinitionId;
    if (signatures.get(active) !== signatures.get(definition.id))
      throw new CalculationError('definition-meaning-change', definition.id);
  }

  const equivalences = new Set<string>();
  const mappings = new Set<string>();
  for (const mapping of doc.equivalentDefinitions) {
    record(mapping, ['id', 'fromId', 'toId', 'evidenceId', 'acceptedVersion']);
    requireIds(mapping, ['id', 'fromId', 'toId', 'evidenceId', 'acceptedVersion']);
    addUnique(mappings, mapping.id, 'duplicate-id');
    const from = lookup(definitions, mapping.fromId, 'missing-definition');
    const to = lookup(definitions, mapping.toId, 'missing-definition');
    if (
      from.id === to.id ||
      from.metricId !== to.metricId ||
      equivalentBasis(from) !== equivalentBasis(to) ||
      !evidence.has(mapping.evidenceId)
    )
      throw new CalculationError('incompatible-definition');
    addUnique(equivalences, kpiDefinitionPair(from.id, to.id), 'duplicate-definition-mapping');
  }

  function validateInputSlot(slot: KpiSlot, datum: KpiDatum) {
    requireIds(slot, ['definitionId', 'coverageKey']);
    const month = kpiMonth(slot.periodKey);
    if (month < start || month >= end) throw new CalculationError('period-out-of-bounds');
    const definition = lookup(definitions, slot.definitionId, 'missing-definition');
    const coverage = lookup(coverages, slot.coverageKey, 'missing-coverage');
    if (definition.populationId !== coverage.populationId)
      throw new CalculationError('coverage-population-mismatch');
    if (
      slot.series !== 'target' &&
      (definition.expression !== undefined ||
        definition.rollup.kind === 'ratio' ||
        definition.rollup.kind === 'weighted-mean')
    )
      throw new CalculationError('computed-slot');
    validateDatum(datum, slot.series, evidence);
  }
  const inputs = new Map<string, KpiDatum>();
  function addInput(slot: KpiSlot, datum: KpiDatum) {
    validateInputSlot(slot, datum);
    const key = kpiSlotKey(slot);
    if (inputs.has(key)) throw new CalculationError('duplicate-slot');
    if (inputs.size >= kpiLimits.slots) throw new CalculationError('slot-limit');
    inputs.set(key, datum);
  }
  const observationIds = new Set<string>();
  for (const entry of doc.observations) {
    record(entry, ['id', 'definitionId', 'periodKey', 'series', 'coverageKey', 'datum']);
    identifier(entry.id);
    addUnique(observationIds, entry.id, 'duplicate-id');
    choices(entry.series, ['target', 'actual', 'forecast']);
    addInput(entry, entry.datum);
  }
  for (const scenario of doc.scenarios) {
    record(scenario, ['id', 'label', 'purpose', 'overrides']);
    identifier(scenario.id);
    textValue(scenario.label);
    identifier(scenario.purpose);
    if (!Array.isArray(scenario.overrides) || scenario.overrides.length > kpiLimits.slots)
      throw new CalculationError('collection-limit');
    for (const override of scenario.overrides) {
      record(override, ['definitionId', 'periodKey', 'coverageKey', 'datum']);
      addInput({ ...override, series: 'forecast', scenarioId: scenario.id }, override.datum);
    }
  }
  const scenarios = indexById(doc.scenarios, (item) => item.id);

  const linkIds = new Set<string>();
  const linkPairs = new Set<string>();
  const display = new Map<string, string[]>();
  for (const link of doc.displayLinks) {
    record(link, ['id', 'parentId', 'childId', 'order']);
    requireIds(link, ['id', 'parentId', 'childId']);
    addUnique(linkIds, link.id, 'duplicate-id');
    addUnique(linkPairs, JSON.stringify([link.parentId, link.childId]), 'duplicate-display-link');
    lookup(metrics, link.parentId, 'missing-metric');
    lookup(metrics, link.childId, 'missing-metric');
    boundedInteger(link.order, 0, Number.MAX_SAFE_INTEGER);
    const children = display.get(link.parentId) ?? [];
    children.push(link.childId);
    display.set(link.parentId, children);
  }
  assertDag(display, 'display-cycle');
  for (const hypothesis of doc.hypotheses) {
    record(hypothesis, ['id', 'fromId', 'toId', 'statement', 'status', 'evidenceIds']);
    requireIds(hypothesis, ['id', 'fromId', 'toId']);
    addUnique(linkIds, hypothesis.id, 'duplicate-id');
    lookup(metrics, hypothesis.fromId, 'missing-metric');
    lookup(metrics, hypothesis.toId, 'missing-metric');
    textValue(hypothesis.statement);
    choices(hypothesis.status, ['hypothesis', 'testing', 'refuted', 'supported']);
    for (const id of idList(hypothesis.evidenceIds, kpiLimits.scopes))
      if (!evidence.has(id)) throw new CalculationError('missing-evidence');
  }
  for (const link of doc.initiativeLinks) {
    record(link, ['id', 'metricId', 'initiativeRef', 'role']);
    requireIds(link, ['id', 'metricId', 'initiativeRef']);
    addUnique(linkIds, link.id, 'duplicate-id');
    lookup(metrics, link.metricId, 'missing-metric');
    choices(link.role, ['driver', 'outcome', 'guardrail']);
  }

  return {
    doc,
    definitions,
    metrics,
    coverages,
    inputs,
    formulas,
    scenarios,
    equivalences,
    start,
    end,
  };
}

export function assertKpiContent(input: unknown): asserts input is KpiContent {
  indexKpiContent(input);
}
