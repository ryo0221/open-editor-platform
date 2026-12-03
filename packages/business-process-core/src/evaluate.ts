import { canonicalJson } from '@editor-platform/artifact-core';
import {
  add,
  assertPersistable,
  CalculationError,
  compare,
  decimal,
  divide,
  formatDecimal,
  multiply,
  quantize,
  subtract,
  type Decimal,
} from '@editor-platform/calculation-core';
import {
  type Activity,
  type Amount,
  type Comparison,
  type ProcessContent,
  type ProcessMetricId,
  type ProcessVariant,
  type RouteStep,
  type Workload,
  processMetricIds,
} from './model';
import { assertProcessContent } from './validation';

const zero = decimal('0');
const sixty = decimal('60');
const precision = { scale: 12, rounding: 'half-even' } as const;

type Measure = { value: Decimal | null; estimated: boolean };
const empty: Measure = { value: zero, estimated: false };
const unknown: Measure = { value: null, estimated: false };

export type Metric =
  | { state: 'unknown'; unit: string }
  | { state: 'estimated' | 'observed'; unit: string; decimal: string };

function measured(amount: Amount): Measure {
  return amount.state === 'unknown'
    ? unknown
    : { value: decimal(amount.decimal), estimated: amount.state === 'estimated' };
}
function combine(a: Measure, b: Measure, f: (a: Decimal, b: Decimal) => Decimal): Measure {
  return a.value === null || b.value === null
    ? unknown
    : { value: f(a.value, b.value), estimated: a.estimated || b.estimated };
}
function scaled(a: Measure, count: number): Measure {
  return combine(a, { value: decimal(String(count)), estimated: false }, multiply);
}
function output(a: Measure, unit: string, scale = 12): Metric {
  if (a.value === null) return { state: 'unknown', unit };
  const rounded = quantize(a.value, scale, precision.rounding);
  assertPersistable(rounded);
  return { state: a.estimated ? 'estimated' : 'observed', unit, decimal: formatDecimal(rounded) };
}

const measureNames = ['human', 'ai', 'equipment', 'elapsed', 'costTimesSixty'] as const;
type Measures = Record<(typeof measureNames)[number], Measure>;

function emptyMeasures(value: Measure = empty): Measures {
  return { human: value, ai: value, equipment: value, elapsed: value, costTimesSixty: value };
}
function updateMeasures(target: Measures, added: Measures, parallel = false) {
  for (const name of measureNames) {
    const op =
      parallel && name === 'elapsed'
        ? (a: Decimal, b: Decimal) => (compare(a, b) >= 0 ? a : b)
        : add;
    target[name] = combine(target[name], added[name], op);
  }
}

function taskMeasures(activity?: Activity): Measures {
  if (!activity) return emptyMeasures(unknown);
  const result = emptyMeasures();
  result.elapsed = combine(measured(activity.elapsedMinutes), measured(activity.waitMinutes), add);
  result.costTimesSixty = scaled(measured(activity.variableCost), 60);
  for (const resource of activity.resources) {
    const minutes = scaled(measured(resource.activeMinutes), resource.count);
    result[resource.kind] = combine(result[resource.kind], minutes, add);
    const cost =
      minutes.value?.coefficient === 0n
        ? minutes
        : combine(minutes, measured(resource.hourlyRate), multiply);
    result.costTimesSixty = combine(result.costTimesSixty, cost, add);
  }
  return result;
}

function describeRoute(steps: RouteStep[]): unknown[] {
  return steps.map((step) =>
    'edgeId' in step
      ? step.edgeId
      : [step.joinId, step.branches.map((branch) => canonicalJson(describeRoute(branch))).sort()],
  );
}

function evaluateVariant(variant: ProcessVariant, workload: Workload): Measures {
  let counted = 0;
  const total = emptyMeasures();
  const routeKeys = new Set<string>();
  const nodes = new Map(variant.nodes.map((node) => [node.id, node]));
  const edges = new Map(variant.edges.map((edge) => [edge.id, edge]));
  const outgoing = new Map<string, number>();
  for (const edge of variant.edges) outgoing.set(edge.from, (outgoing.get(edge.from) ?? 0) + 1);
  const routes = new Map(variant.routes.map((route) => [route.id, route]));
  const joinsBySplit = new Map<string, string>();
  const splitsByJoin = new Map<string, string>();

  function walk(
    steps: RouteStep[],
    start: string,
    targetJoin: string | undefined,
    branch: boolean,
    measure: boolean,
  ) {
    const result = emptyMeasures();
    const visited = new Set<string>();
    let current = start;
    for (const [index, step] of steps.entries()) {
      if (current === targetJoin) throw new CalculationError('premature-join', current);
      if ('edgeId' in step) {
        const edge = edges.get(step.edgeId);
        if (
          !edge ||
          edge.from !== current ||
          (nodes.get(current)?.kind === 'andSplit' && !(branch && index === 0))
        )
          throw new CalculationError('disconnected-route', step.edgeId);
        current = edge.to;
        visited.add(current);
        const node = nodes.get(current)!;
        if (node.kind === 'andJoin' && (current !== targetJoin || index !== steps.length - 1))
          throw new CalculationError('unexpected-join', current);
        if (measure && node.kind === 'task') updateMeasures(result, taskMeasures(node.activity));
      } else {
        if (
          nodes.get(current)?.kind !== 'andSplit' ||
          step.branches.length !== outgoing.get(current)
        )
          throw new CalculationError('unpaired-parallel', current);
        if (
          step.joinId === targetJoin ||
          (joinsBySplit.has(current) && joinsBySplit.get(current) !== step.joinId) ||
          (splitsByJoin.has(step.joinId) && splitsByJoin.get(step.joinId) !== current)
        )
          throw new CalculationError('conflicting-parallel-pair', current);
        joinsBySplit.set(current, step.joinId);
        splitsByJoin.set(step.joinId, current);
        const firstEdges = new Set<string>();
        const branchNodes = new Set<string>();
        const group = emptyMeasures();
        for (const path of step.branches) {
          const first = path[0];
          if (!('edgeId' in first) || firstEdges.has(first.edgeId))
            throw new CalculationError('duplicate-parallel-edge', current);
          firstEdges.add(first.edgeId);
          const run = walk(path, current, step.joinId, true, measure);
          if (run.current !== step.joinId)
            throw new CalculationError('missing-parallel-join', step.joinId);
          for (const id of run.visited) {
            if (id === step.joinId) continue;
            if (id === current || branchNodes.has(id))
              throw new CalculationError('overlapping-parallel-branches', id);
            branchNodes.add(id);
          }
          updateMeasures(group, run.result, true);
        }
        updateMeasures(result, group);
        branchNodes.forEach((id) => visited.add(id));
        visited.add(step.joinId);
        current = step.joinId;
      }
    }
    return { current, result, visited };
  }

  for (const entry of workload.counts) {
    counted += entry.cases;
    const path = routes.get(entry.routeId)!.steps;
    const first = path[0];
    const start = 'edgeId' in first ? edges.get(first.edgeId)?.from : undefined;
    if (start === undefined || nodes.get(start)?.kind !== 'start')
      throw new CalculationError('route-start', entry.routeId);
    const shape = canonicalJson(describeRoute(path));
    if (routeKeys.has(shape)) throw new CalculationError('duplicate-route', entry.routeId);
    routeKeys.add(shape);
    const run = walk(path, start, undefined, false, entry.cases > 0);
    if (nodes.get(run.current)?.kind !== 'end')
      throw new CalculationError('route-end', entry.routeId);
    if (!entry.cases) continue;
    for (const name of measureNames)
      total[name] = combine(total[name], scaled(run.result[name], entry.cases), add);
  }
  if (counted !== workload.totalCases)
    throw new CalculationError('case-count-mismatch', variant.id);
  return total;
}

function perHour(minutes: Decimal): Decimal {
  return divide(minutes, sixty, precision.scale, precision.rounding);
}

/** Check stored paths even when no comparison allocates cases to them yet. */
export function assertProcessRoutes(variant: ProcessVariant): void {
  evaluateVariant(variant, {
    periodKey: '2000-01',
    cohortId: 'route-validation',
    totalCases: 0,
    counts: variant.routes.map(({ id }) => ({ routeId: id, cases: 0 })),
  });
}

export function evaluateComparison(raw: unknown, comparisonId: string) {
  assertProcessContent(raw);
  const comparison = raw.comparisons.find((item) => item.id === comparisonId);
  if (!comparison) throw new CalculationError('missing-comparison', comparisonId);
  return evaluateValidated(raw, comparison);
}

function evaluateValidated(doc: ProcessContent, comparison: Comparison) {
  const { mode, inputs } = comparison;
  const { baseline, candidate, avoidance } = inputs;
  if (mode === 'normalized') {
    if (baseline.periodKey !== candidate.periodKey)
      throw new CalculationError('comparison-period-mismatch');
    if (
      baseline.cohortId !== comparison.cohortId ||
      baseline.cohortId !== candidate.cohortId ||
      baseline.totalCases !== candidate.totalCases
    )
      throw new CalculationError('comparison-denominator-mismatch');
  }

  const before = evaluateVariant(
    doc.variants.find((v) => v.id === comparison.baselineVariantId)!,
    baseline,
  );
  const after = evaluateVariant(
    doc.variants.find((v) => v.id === comparison.candidateVariantId)!,
    candidate,
  );
  const savedTime = combine(before.human, after.human, subtract);
  const savedHours = combine(savedTime, empty, (a) => perHour(a));
  const moneyUnit = `currency:${doc.money.currency}:${doc.money.minorScale}`;
  function money(value: Measure): Metric {
    if (value.value === null) return { state: 'unknown', unit: moneyUnit };
    const rounded = quantize(value.value, doc.money.minorScale, doc.money.rounding);
    return output({ ...value, value: rounded }, moneyUnit, doc.money.minorScale);
  }
  function caseTotals(result: Measures, workload: Workload) {
    return {
      periodKey: workload.periodKey,
      cohortId: workload.cohortId,
      cases: workload.totalCases,
      aggregation: 'case-weighted-total' as const,
      humanMinutes: output(result.human, 'person-minute'),
      aiMinutes: output(result.ai, 'ai-minute'),
      equipmentMinutes: output(result.equipment, 'equipment-minute'),
      elapsedMinutes: output(result.elapsed, 'minute'),
      cost: money(
        combine(result.costTimesSixty, empty, (a) =>
          divide(a, sixty, doc.money.minorScale, doc.money.rounding),
        ),
      ),
    };
  }
  let avoidable = unknown;
  if (avoidance.state === 'confirmed' && savedTime.value !== null) {
    if (avoidance.effectiveMonth > baseline.periodKey || savedTime.value.coefficient <= 0n) {
      avoidable = { ...empty, estimated: savedTime.estimated };
    } else {
      const amount = multiply(
        multiply(savedTime.value, decimal(avoidance.hourlyRate)),
        decimal(avoidance.share),
      );
      avoidable = {
        value: divide(amount, sixty, doc.money.minorScale, doc.money.rounding),
        estimated: true,
      };
    }
  }
  const metrics: Record<ProcessMetricId, Metric> = {
    'saved-labor-hours': output(savedHours, 'person-hour'),
    'avoidable-labor-cost': money(avoidable),
    'incremental-operating-cost': money(measured(inputs.additionalOperatingCost)),
    'one-off-investment': money(measured(inputs.initialInvestment)),
  };
  return {
    mode,
    baseline: caseTotals(before, baseline),
    candidate: caseTotals(after, candidate),
    ...(mode === 'normalized' ? { periodKey: baseline.periodKey } : {}),
    metrics:
      mode === 'normalized'
        ? processMetricIds.map((metricId) => ({ metricId, ...metrics[metricId] }))
        : [],
  };
}
