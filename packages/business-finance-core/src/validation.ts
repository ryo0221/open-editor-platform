import {
  assertJson,
  CalculationError,
  decimal,
  decimalType,
  expressionType,
  identifier,
  record,
  sameDimension,
  textValue,
  unitInfo,
  type ScalarEnvironment,
} from '@editor-platform/calculation-core';
import {
  financeCurrency,
  financeLimits,
  financeSchemaVersion,
  shiftMonth,
  type FinanceContent,
  financeBindingLimits,
  processBindingMeanings,
  type Formula,
  type ProcessBinding,
} from './model';

function fail(code: string, path = ''): never {
  throw new CalculationError(code, path);
}
function list(value: unknown, max: number): unknown[] {
  if (!Array.isArray(value) || value.length > max) fail('collection-limit');
  return value;
}
function int(value: unknown, min: number, max: number): asserts value is number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max)
    fail('invalid-integer');
}
function oneOf(value: unknown, choices: string[]) {
  if (typeof value !== 'string' || !choices.includes(value)) fail('invalid-choice');
}
function month(x: unknown): asserts x is string {
  if (typeof x !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(x) || x.startsWith('0000'))
    fail('invalid-period');
}

const hash = /^[a-f0-9]{64}$/;

/** Sorted, unique economic event IDs. The canonical order keeps saved bytes deterministic. */
function economicEvents(raw: unknown, path: string) {
  if (!Array.isArray(raw) || !raw.length || raw.length > financeBindingLimits.economicEvents)
    fail('invalid-economic-events', path);
  const ids: unknown[] = raw;
  ids.forEach((id, index) => {
    identifier(id);
    if (index && !((ids[index - 1] as string) < id)) fail('invalid-economic-events', path);
  });
  return ids as string[];
}

function assertProcessBinding(raw: unknown) {
  const source = record(
    raw,
    ['schemaVersion', 'pin', 'selector', 'unit', 'basis'],
    ['economicEventIds'],
  );
  if (source.schemaVersion !== 1 || typeof source.unit !== 'string')
    fail('invalid-process-binding');
  const pin = record(source.pin, ['artifactId', 'versionId', 'revision', 'contentHash']);
  identifier(pin.artifactId);
  identifier(pin.versionId);
  int(pin.revision, 1, Number.MAX_SAFE_INTEGER);
  const selector = record(source.selector, ['comparisonId', 'metricId', 'periodKey']);
  identifier(selector.comparisonId);
  month(selector.periodKey);
  if (
    typeof selector.metricId !== 'string' ||
    !Object.hasOwn(processBindingMeanings, selector.metricId)
  )
    fail('invalid-process-binding');
  const basis = record(source.basis, ['engineVersion', 'basisHash', 'resultHash']);
  identifier(basis.engineVersion);
  for (const value of [pin.contentHash, basis.basisHash, basis.resultHash])
    if (typeof value !== 'string' || !hash.test(value)) fail('invalid-process-binding');
  // Operating cost totals name their components so another driver cannot count them again.
  if (selector.metricId === 'incremental-operating-cost')
    economicEvents(source.economicEventIds, 'processBinding');
  else if (source.economicEventIds !== undefined) fail('invalid-process-binding');
}

/** `allowBinding` admits adopted process values. Only base driver inputs can hold them. */
export function assertFinanceInput(raw: unknown, allowBinding = false) {
  const row = record(raw, ['state'], ['decimal', 'evidence', 'processBinding']);
  if (row.state === 'unknown') record(raw, ['state']);
  else {
    oneOf(row.state, ['estimated', 'observed', 'confirmed']);
    if (typeof row.decimal !== 'string') fail('invalid-decimal');
    decimal(row.decimal);
    if (row.evidence !== undefined) textValue(row.evidence);
    if (row.processBinding !== undefined) {
      if (
        !allowBinding ||
        row.state === 'observed' ||
        row.evidence !== undefined ||
        decimal(row.decimal).coefficient < 0n
      )
        fail('invalid-process-binding');
      assertProcessBinding(row.processBinding);
    }
  }
  return row;
}

/** The period graph uses same-month edges only. A positive lag always points to an earlier month. */
export function orderFinanceFormulas(formulas: Formula[]) {
  const byId = new Map(formulas.map((f) => [f.id, f]));
  const result: Formula[] = [];
  const complete = new Set<string>();
  const visiting = new Set<string>();
  function visit(formula: Formula) {
    if (complete.has(formula.id)) return;
    if (visiting.has(formula.id)) fail('formula-cycle', formula.id);
    visiting.add(formula.id);
    const parents = formula.reads
      .filter((r) => r.lag === 0)
      .map((r) => r.seriesId)
      .sort();
    for (const parent of parents) {
      const value = byId.get(parent);
      if (value) visit(value);
    }
    visiting.delete(formula.id);
    complete.add(formula.id);
    result.push(formula);
  }
  for (const id of [...byId.keys()].sort()) visit(byId.get(id)!);
  return result;
}

function assertUnit(raw: unknown, moneyUnit: string): asserts raw is string {
  if (
    typeof raw !== 'string' ||
    !/^[A-Za-z0-9:*/]+$/.test(raw) ||
    raw.split(/[*/]/).some((s) => ['constructor', 'prototype', '__proto__'].includes(s))
  )
    fail('invalid-unit');
  for (const part of raw.split(/[*/]/))
    if (part.startsWith('currency:') && part !== moneyUnit) fail('currency-mismatch');
  unitInfo(raw);
}

export function assertFinanceContent(raw: unknown): asserts raw is FinanceContent {
  assertJson(raw);
  const doc = record(raw, [
    'schemaVersion',
    'id',
    'calendar',
    'money',
    'openingCashDriverId',
    'drivers',
    'formulas',
    'accounts',
    'timing',
    'openingSettlements',
    'capitalEvents',
    'scenarios',
    'retiredIds',
  ]);
  if (doc.schemaVersion !== financeSchemaVersion) fail('unsupported-schema');
  identifier(doc.id);
  const ids = new Set<string>([doc.id]);
  const useId = (id: unknown) => {
    identifier(id);
    if (ids.has(id)) fail('duplicate-or-retired-id', id);
    ids.add(id);
    return id;
  };
  list(doc.retiredIds, 10000).forEach(useId);
  const calendar = record(doc.calendar, ['startMonth', 'months', 'fiscalStartMonth']);
  month(calendar.startMonth);
  int(calendar.months, 1, financeLimits.months);
  int(calendar.fiscalStartMonth, 1, 12);
  month(shiftMonth(calendar.startMonth, calendar.months + financeLimits.lag));
  const validPeriods = new Set(
    Array.from({ length: calendar.months }, (_, i) => shiftMonth(calendar.startMonth as string, i)),
  );

  const money = record(doc.money, ['currency', 'minorScale', 'rounding']);
  if (typeof money.currency !== 'string' || !/^[A-Z]{3}$/.test(money.currency))
    fail('invalid-currency');
  int(money.minorScale, 0, 4);
  oneOf(money.rounding, ['half-even', 'half-up', 'floor', 'ceil']);
  const moneyUnit = financeCurrency(money as unknown as FinanceContent['money']);
  const units = new Map<string, string>();
  const driverKinds = new Map<string, unknown>();
  const drivers = list(doc.drivers, financeLimits.series);
  const formulas = list(doc.formulas, financeLimits.series - drivers.length);
  function period(value: unknown, kind: unknown): asserts value is string {
    if (
      typeof value !== 'string' ||
      (kind === 'constant' ? value !== '*' : !validPeriods.has(value))
    )
      fail('invalid-input-period');
  }
  const meanings = new Map<unknown, string>();
  const boundCells = new Set<string>();
  /**
   * Base counting claims: driver → period key → economic events. A calculation (the base plan or
   * one scenario) counts each event at most once per month; scenarios are checked separately.
   */
  const claims = new Map<string, Map<string, string[]>>();
  const claim = (driverId: string, periodKey: string, ids: string[]) => {
    const cells = claims.get(driverId) ?? new Map<string, string[]>();
    claims.set(driverId, cells);
    cells.set(periodKey, ids);
  };
  function assertCountedOnce(
    calculation: Map<string, Map<string, string[]>>,
    path: string,
    capitalIds: readonly string[],
  ) {
    const counted = new Map<string, Map<string, string>>();
    for (const [driverId, cells] of calculation)
      for (const [periodKey, ids] of cells)
        for (const key of periodKey === '*' ? [...validPeriods] : [periodKey]) {
          const events = counted.get(key) ?? new Map<string, string>();
          counted.set(key, events);
          for (const eventId of ids) {
            // One-off investments are capital events. A recurring driver must not count one again.
            if (capitalIds.includes(eventId)) fail('duplicate-cost-event', `${path}${eventId}`);
            const previous = events.get(eventId);
            if (previous !== undefined && previous !== driverId)
              fail('duplicate-cost-event', `${path}${key}/${eventId}`);
            events.set(eventId, driverId);
          }
        }
  }
  const manualEvents = new Map<string, string[]>();
  for (const data of drivers) {
    const d = record(data, ['id', 'unit', 'kind', 'inputs'], ['meaning', 'economicEventIds']);
    const id = useId(d.id);
    assertUnit(d.unit, moneyUnit);
    units.set(id, d.unit);
    driverKinds.set(id, d.kind);
    oneOf(d.kind, ['constant', 'monthly']);
    if (d.meaning !== undefined) {
      if (
        !Object.values(processBindingMeanings).includes(d.meaning as never) ||
        d.kind !== 'monthly' ||
        d.unit !== moneyUnit ||
        d.economicEventIds !== undefined
      )
        fail('invalid-process-binding-driver', id);
      if ([...meanings.values()].includes(d.meaning as string))
        fail('duplicate-process-binding-driver', id);
      meanings.set(id, d.meaning as string);
    }
    let events: string[] | undefined;
    if (d.economicEventIds !== undefined) {
      if (d.unit !== moneyUnit) fail('invalid-economic-events', id);
      events = economicEvents(d.economicEventIds, id);
      manualEvents.set(id, events);
    }
    const periods = new Set<string>();
    for (const slot of list(d.inputs, financeLimits.months)) {
      const cell = record(slot, ['periodKey', 'value']);
      period(cell.periodKey, d.kind);
      if (periods.has(cell.periodKey)) fail('duplicate-input-period', id);
      periods.add(cell.periodKey);
      const value = assertFinanceInput(cell.value, true);
      if (value.processBinding !== undefined) {
        const source = value.processBinding as ProcessBinding;
        if (
          d.meaning !== processBindingMeanings[source.selector.metricId] ||
          source.unit !== d.unit ||
          source.selector.periodKey !== cell.periodKey
        )
          fail('process-binding-destination-mismatch', id);
        boundCells.add(JSON.stringify([id, cell.periodKey]));
        if (source.economicEventIds) claim(id, cell.periodKey, source.economicEventIds);
      } else if (d.meaning === 'incremental-operating-cash' && value.state !== 'unknown')
        // A manual total has no declared components, so overlaps could not be detected.
        fail('unbound-operating-cost', id);
      if (events && value.state !== 'unknown') claim(id, cell.periodKey, events);
    }
  }
  identifier(doc.openingCashDriverId);
  if (
    driverKinds.get(doc.openingCashDriverId) !== 'constant' ||
    units.get(doc.openingCashDriverId) !== moneyUnit
  )
    fail('invalid-opening-cash');
  for (const data of formulas) {
    const f = record(data, ['id', 'unit', 'expression', 'reads']);
    const id = useId(f.id);
    assertUnit(f.unit, moneyUnit);
    units.set(id, f.unit);
  }
  for (const data of formulas) {
    const f = data as Formula;
    const fields: ScalarEnvironment['fields'] = Object.create(null);
    for (const item of list(f.reads, 256)) {
      const r = record(item, ['id', 'seriesId', 'lag'], ['opening']);
      identifier(r.id);
      identifier(r.seriesId);
      int(r.lag, 0, financeLimits.lag);
      const unit = units.get(r.seriesId);
      if (!unit || Object.hasOwn(fields, r.id)) fail('invalid-formula-read', f.id);
      if (r.opening !== undefined) {
        if (!r.lag) fail('opening-without-lag', f.id);
        assertFinanceInput(r.opening);
      }
      fields[r.id] = decimalType(unit);
    }
    const used = new Set<string>();
    function checkExpression(value: unknown, depth = 0) {
      if (depth > 16) fail('expression-limit', f.id);
      if (!value || typeof value !== 'object' || Array.isArray(value)) return;
      const node = value as Record<string, unknown>;
      if (node.op === 'field' && typeof node.id === 'string') used.add(node.id);
      if (
        (node.op === 'literal' || node.op === 'cast') &&
        node.type &&
        typeof node.type === 'object'
      ) {
        const type = node.type as Record<string, unknown>;
        if (type.kind === 'decimal') assertUnit(type.unit, moneyUnit);
      }
      for (const key of ['left', 'right', 'condition', 'then', 'else', 'value'])
        if (Object.hasOwn(node, key)) checkExpression(node[key], depth + 1);
    }
    checkExpression(f.expression);
    const type = expressionType(f.expression, { fields, parameters: Object.create(null) });
    if (type.kind !== 'decimal' || !sameDimension(type.unit, f.unit))
      fail('formula-unit-mismatch', f.id);
    if (Object.keys(fields).some((id) => !used.has(id))) fail('unused-formula-read', f.id);
  }
  orderFinanceFormulas(formulas as Formula[]);

  const recognized = new Map<string, unknown>();
  const accountedSeries = new Set<string>();
  for (const data of list(doc.accounts, financeLimits.series)) {
    const a = record(data, ['id', 'kind', 'seriesId']);
    const id = useId(a.id);
    oneOf(a.kind, ['revenue', 'variableCost', 'fixedCost', 'depreciation']);
    identifier(a.seriesId);
    if (units.get(a.seriesId) !== moneyUnit || accountedSeries.has(a.seriesId))
      fail('invalid-or-duplicate-account-series', id);
    accountedSeries.add(a.seriesId);
    recognized.set(id, a.kind);
  }
  const settled = new Set<string>();
  for (const data of list(doc.timing, financeLimits.series)) {
    const t = record(data, ['accountId', 'offset']);
    identifier(t.accountId);
    if (
      !recognized.has(t.accountId) ||
      recognized.get(t.accountId) === 'depreciation' ||
      settled.has(t.accountId)
    )
      fail('invalid-or-duplicate-settlement', t.accountId);
    settled.add(t.accountId);
    int(t.offset, 0, financeLimits.lag);
  }
  for (const [id, kind] of recognized)
    if (kind !== 'depreciation' && !settled.has(id)) fail('missing-settlement', id);
  const depreciation = new Set<string>();
  function event(item: Record<string, unknown>) {
    useId(item.id);
    month(item.month);
    if (!validPeriods.has(item.month)) fail('invalid-event-period');
    const value = assertFinanceInput(item.amount);
    if (typeof value.decimal === 'string' && decimal(value.decimal).coefficient < 0n)
      fail('negative-event-amount');
  }
  for (const data of list(doc.openingSettlements, 1000)) {
    const item = record(data, ['id', 'month', 'amount', 'direction']);
    event(item);
    oneOf(item.direction, ['in', 'out']);
  }
  const capitalIds: string[] = [];
  for (const data of list(doc.capitalEvents, 1000)) {
    const item = record(data, ['id', 'month', 'amount'], ['depreciationAccountId']);
    event(item);
    capitalIds.push(item.id as string);
    if (item.depreciationAccountId !== undefined) {
      identifier(item.depreciationAccountId);
      if (
        recognized.get(item.depreciationAccountId) !== 'depreciation' ||
        depreciation.has(item.depreciationAccountId)
      )
        fail('invalid-depreciation-account');
      depreciation.add(item.depreciationAccountId);
    }
  }
  for (const [id, kind] of recognized)
    if (kind === 'depreciation' && !depreciation.has(id)) fail('unlinked-depreciation', id);

  assertCountedOnce(claims, '', capitalIds);
  for (const rawScenario of list(doc.scenarios, financeLimits.scenarios)) {
    const s = record(rawScenario, ['id', 'overrides']);
    const id = useId(s.id);
    const cells = new Set<string>();
    // Overrides replace the base value of their cell in this scenario only.
    const scenarioClaims = new Map([...claims].map(([driverId, row]) => [driverId, new Map(row)]));
    for (const item of list(s.overrides, financeLimits.series * financeLimits.months)) {
      const cell = record(item, ['driverId', 'periodKey', 'value']);
      identifier(cell.driverId);
      const kind = driverKinds.get(cell.driverId);
      if (!kind) fail('missing-override-driver', id);
      period(cell.periodKey, kind);
      const key = JSON.stringify([cell.driverId, cell.periodKey]);
      if (cells.has(key)) fail('duplicate-override', id);
      cells.add(key);
      // Adopted values and operating totals change only through a new explicit adoption.
      if (boundCells.has(key) || meanings.get(cell.driverId) === 'incremental-operating-cash')
        fail('process-binding-override', id);
      const value = assertFinanceInput(cell.value);
      const events = manualEvents.get(cell.driverId);
      if (events) {
        const row = scenarioClaims.get(cell.driverId) ?? new Map<string, string[]>();
        scenarioClaims.set(cell.driverId, row);
        if (value.state === 'unknown') row.delete(cell.periodKey);
        else row.set(cell.periodKey, events);
      }
    }
    assertCountedOnce(scenarioClaims, `${id}/`, capitalIds);
  }
}
