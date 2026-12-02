import {
  assertJson,
  CalculationError,
  compare,
  decimal,
  identifier,
  record,
  textValue,
} from '@editor-platform/calculation-core';
import { processLimits, processSchemaVersion, type ProcessContent, type RouteStep } from './model';

function fail(code: string, path = ''): never {
  throw new CalculationError(code, path);
}

function oneOf(value: unknown, choices: readonly string[]): void {
  if (typeof value !== 'string' || !choices.includes(value)) fail('invalid-choice');
}

function list(value: unknown, max: number): unknown[] {
  if (!Array.isArray(value) || value.length > max) fail('collection-limit');
  return value;
}

function integer(value: unknown, min: number, max: number): asserts value is number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max)
    fail('invalid-integer');
}

function nonempty(value: unknown): asserts value is string {
  textValue(value);
  if (!value.trim()) fail('missing-text');
}

function nonnegative(value: unknown) {
  if (typeof value !== 'string') fail('invalid-decimal');
  const d = decimal(value);
  if (d.coefficient < 0n) fail('negative-value');
  return d;
}

function amount(value: unknown) {
  const header = record(value, ['state'], ['decimal', 'evidence']);
  oneOf(header.state, ['unknown', 'estimated', 'observed']);
  if (header.state === 'unknown') record(value, ['state']);
  else {
    nonnegative(header.decimal);
    if (header.evidence !== undefined) nonempty(header.evidence);
  }
}

function month(value: unknown): asserts value is string {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-(0[1-9]|1[0-2])$/.test(value) ||
    value.startsWith('0000')
  )
    fail('invalid-period');
}

function routeSteps(raw: unknown, budget: { remaining: number }, depth = 1): RouteStep[] {
  if (depth > processLimits.routeDepth) fail('route-depth');
  const steps = list(raw, processLimits.routeSteps);
  if (!steps.length || (budget.remaining -= steps.length) < 0) fail('route-step-limit');
  for (const step of steps) {
    const item = record(step, [], ['edgeId', 'joinId', 'branches']);
    if (Object.hasOwn(item, 'edgeId')) {
      record(item, ['edgeId']);
      identifier(item.edgeId);
    } else {
      record(item, ['joinId', 'branches']);
      identifier(item.joinId);
      const branches = list(item.branches, processLimits.edges);
      if (branches.length < 2) fail('parallel-branches');
      branches.forEach((branch) => routeSteps(branch, budget, depth + 1));
    }
  }
  return steps as RouteStep[];
}

export function assertProcessContent(raw: unknown): asserts raw is ProcessContent {
  assertJson(raw);
  const doc = record(raw, [
    'schemaVersion',
    'id',
    'money',
    'variants',
    'comparisons',
    'retiredIds',
  ]);
  if (doc.schemaVersion !== processSchemaVersion) fail('unsupported-schema');
  identifier(doc.id);
  const used = new Set<string>([doc.id]);
  const retired = new Set<string>();
  const addId = (id: unknown) => {
    identifier(id);
    if (used.has(id) || retired.has(id)) fail('duplicate-or-retired-id', id);
    used.add(id);
    return id;
  };
  for (const id of list(doc.retiredIds, 12000)) {
    identifier(id);
    if (retired.has(id) || id === doc.id) fail('duplicate-or-retired-id', id);
    retired.add(id);
  }
  const money = record(doc.money, ['currency', 'minorScale', 'rounding']);
  if (typeof money.currency !== 'string' || !/^[A-Z]{3}$/.test(money.currency))
    fail('invalid-currency');
  integer(money.minorScale, 0, 4);
  oneOf(money.rounding, ['half-even', 'half-up', 'floor', 'ceil']);
  const variantRoutes = new Map<string, Set<string>>();
  const parents: [string, unknown][] = [];
  for (const data of list(doc.variants, processLimits.variants)) {
    const variant = record(
      data,
      ['id', 'title', 'lanes', 'nodes', 'edges', 'routes'],
      ['derivedFrom'],
    );
    const variantId = addId(variant.id);
    if (variant.derivedFrom !== undefined) parents.push([variantId, variant.derivedFrom]);
    nonempty(variant.title);
    const lanes = new Set<string>();
    for (const rawLane of list(variant.lanes, processLimits.lanes)) {
      const lane = record(rawLane, ['id', 'title']);
      lanes.add(addId(lane.id));
      nonempty(lane.title);
    }
    const nodes = new Map<string, unknown>();
    const lineage = new Set<string>();
    for (const rawNode of list(variant.nodes, processLimits.nodes)) {
      const node = record(rawNode, ['id', 'lineageId', 'title', 'kind'], ['laneId', 'activity']);
      nodes.set(addId(node.id), node.kind);
      identifier(node.lineageId);
      if (lineage.has(node.lineageId)) fail('duplicate-lineage', node.lineageId);
      lineage.add(node.lineageId);
      nonempty(node.title);
      oneOf(node.kind, ['start', 'end', 'task', 'xorSplit', 'xorJoin', 'andSplit', 'andJoin']);
      if (node.laneId !== undefined && !lanes.has(node.laneId as string)) fail('missing-lane');
      if (node.activity !== undefined) {
        if (node.kind !== 'task') fail('activity-on-gateway');
        const a = record(node.activity, [
          'elapsedMinutes',
          'waitMinutes',
          'resources',
          'variableCost',
        ]);
        amount(a.elapsedMinutes);
        amount(a.waitMinutes);
        amount(a.variableCost);
        const resources = new Set<string>();
        for (const data of list(a.resources, 20)) {
          const res = record(data, ['kind', 'resourceId', 'activeMinutes', 'count', 'hourlyRate']);
          identifier(res.resourceId);
          if (resources.has(res.resourceId)) fail('duplicate-resource', res.resourceId);
          resources.add(res.resourceId);
          oneOf(res.kind, ['human', 'ai', 'equipment']);
          integer(res.count, 1, 10000);
          amount(res.activeMinutes);
          amount(res.hourlyRate);
        }
      }
    }
    const edges = new Set<string>();
    for (const rawEdge of list(variant.edges, processLimits.edges)) {
      const edge = record(rawEdge, ['id', 'from', 'to', 'kind']);
      edges.add(addId(edge.id));
      identifier(edge.from);
      identifier(edge.to);
      if (!nodes.has(edge.from) || !nodes.has(edge.to)) fail('missing-endpoint');
      if (nodes.get(edge.from) === 'end' || nodes.get(edge.to) === 'start')
        fail('invalid-endpoint');
      oneOf(edge.kind, ['normal', 'exception', 'rework']);
    }
    const routes = new Set<string>();
    for (const rawRoute of list(variant.routes, processLimits.routes)) {
      const route = record(rawRoute, ['id', 'steps']);
      routes.add(addId(route.id));
      function checkEdges(steps: RouteStep[]) {
        for (const step of steps)
          if ('edgeId' in step) {
            if (!edges.has(step.edgeId)) fail('missing-route-edge', step.edgeId);
          } else {
            if (nodes.get(step.joinId) !== 'andJoin') fail('missing-parallel-join', step.joinId);
            step.branches.forEach(checkEdges);
          }
      }
      checkEdges(routeSteps(route.steps, { remaining: processLimits.routeSteps }));
    }
    variantRoutes.set(variantId, routes);
  }
  const parentsById = new Map<string, string>();
  for (const [id, parent] of parents) {
    identifier(parent);
    if (!variantRoutes.has(parent) && !retired.has(parent)) fail('missing-ancestor', parent);
    parentsById.set(id, parent);
  }
  for (const [id] of parentsById) {
    const ancestors = new Set<string>();
    let cursor: string | undefined = id;
    while (cursor !== undefined) {
      if (ancestors.has(cursor)) fail('cyclic-ancestry', id);
      ancestors.add(cursor);
      cursor = parentsById.get(cursor);
    }
  }

  for (const rawComparison of list(doc.comparisons, processLimits.comparisons)) {
    const c = record(rawComparison, [
      'id',
      'baselineVariantId',
      'candidateVariantId',
      'mode',
      'cohortId',
      'inputs',
    ]);
    addId(c.id);
    identifier(c.baselineVariantId);
    identifier(c.candidateVariantId);
    identifier(c.cohortId);
    const baseline = variantRoutes.get(c.baselineVariantId);
    const candidate = variantRoutes.get(c.candidateVariantId);
    if (!baseline || !candidate || c.baselineVariantId === c.candidateVariantId)
      fail('invalid-comparison-variants');
    oneOf(c.mode, ['normalized', 'observed-delta']);
    const i = record(c.inputs, [
      'baseline',
      'candidate',
      'avoidance',
      'additionalOperatingCost',
      'initialInvestment',
    ]);
    workload(i.baseline, baseline);
    workload(i.candidate, candidate);
    amount(i.additionalOperatingCost);
    amount(i.initialInvestment);
    const a = record(
      i.avoidance,
      ['state'],
      ['hourlyRate', 'share', 'condition', 'effectiveMonth', 'evidence'],
    );
    oneOf(a.state, ['unconfirmed', 'confirmed']);
    if (a.state === 'unconfirmed') record(a, ['state']);
    else {
      record(a, ['state', 'hourlyRate', 'share', 'condition', 'effectiveMonth', 'evidence']);
      nonnegative(a.hourlyRate);
      if (compare(nonnegative(a.share), decimal('1')) > 0) fail('invalid-avoidance-share');
      nonempty(a.condition);
      month(a.effectiveMonth);
      nonempty(a.evidence);
    }
  }
}

function workload(raw: unknown, routes: ReadonlySet<string>) {
  const work = record(raw, ['periodKey', 'cohortId', 'totalCases', 'counts']);
  month(work.periodKey);
  identifier(work.cohortId);
  integer(work.totalCases, 0, 100000000);
  const used = new Set<string>();
  for (const rawCount of list(work.counts, processLimits.routes)) {
    const count = record(rawCount, ['routeId', 'cases']);
    identifier(count.routeId);
    if (!routes.has(count.routeId) || used.has(count.routeId))
      fail('invalid-workload-route', count.routeId);
    used.add(count.routeId);
    integer(count.cases, 0, 100000000);
  }
}
