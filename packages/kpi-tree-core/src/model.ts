export const kpiSchemaVersion = 1;
export const kpiEngineVersion = 'kpi-tree/1';
export const kpiLimits = {
  metrics: 200,
  definitions: 800,
  months: 36,
  scenarios: 8,
  edges: 800,
  scopes: 256,
  slots: 100000,
  expressionDepth: 16,
  expressionNodes: 256,
} as const;

export type KpiSeries = 'target' | 'actual' | 'forecast';
export type KpiQuality = 'observed' | 'estimated' | 'planned';
export type KpiDatum =
  | { state: 'known'; decimal: string; quality: KpiQuality; evidenceId: string }
  | { state: 'missing'; reason: string };

export interface KpiSlot {
  definitionId: string;
  periodKey: string;
  series: KpiSeries;
  coverageKey: string;
  scenarioId?: string;
}

export interface KpiObservation extends Omit<KpiSlot, 'scenarioId'> {
  id: string;
  datum: KpiDatum;
}

export type KpiExpression =
  | { op: 'literal'; decimal: string; unit: string; meaning: string }
  | { op: 'ref'; definitionId: string }
  | {
      op: 'add' | 'subtract' | 'multiply' | 'divide';
      left: KpiExpression;
      right: KpiExpression;
      operandMeanings: [string, string];
      meaning: string;
    };

export type KpiRollup =
  | { kind: 'sum' | 'last' | 'none' }
  | { kind: 'ratio'; numeratorId: string; denominatorId: string }
  | { kind: 'weighted-mean'; valueId: string; weightId: string };

export interface KpiDefinition {
  id: string;
  metricId: string;
  unit: string;
  meaning: string;
  populationId: string;
  valueKind: 'flow' | 'stock' | 'ratio';
  rollup: KpiRollup;
  expression?: KpiExpression;
  supersedesDefinitionId?: string;
  direction: 'higher' | 'lower' | 'range';
  thresholds?: {
    lower?: string;
    upper?: string;
    includeLower: boolean;
    includeUpper: boolean;
  };
}

export interface KpiMetric {
  id: string;
  role: 'kgi' | 'kpi' | 'activity';
  name: string;
  description: string;
  ownerRef?: string;
  activeDefinitionId: string;
  replacesMetricId?: string;
}

export interface KpiPopulation {
  id: string;
  definitionVersion: string;
  filterEvidenceId: string;
  leafIds: string[];
}

export interface KpiCoverage {
  key: string;
  populationId: string;
  leafIds: string[];
  partitionEvidenceId: string;
}

export interface KpiDefinitionMapping {
  id: string;
  fromId: string;
  toId: string;
  evidenceId: string;
  acceptedVersion: string;
}

export interface KpiScenario {
  id: string;
  label: string;
  purpose: string;
  overrides: Array<Pick<KpiObservation, 'definitionId' | 'periodKey' | 'coverageKey' | 'datum'>>;
}

export interface KpiContent {
  schemaVersion: typeof kpiSchemaVersion;
  calendar: {
    id: string;
    timezone: string;
    firstMonth: string;
    monthCount: number;
  };
  metrics: KpiMetric[];
  definitions: KpiDefinition[];
  populations: KpiPopulation[];
  coverages: KpiCoverage[];
  equivalentDefinitions: KpiDefinitionMapping[];
  observations: KpiObservation[];
  evidence: Array<{
    id: string;
    kind: 'manual' | 'csv' | 'saved';
    note: string;
    locator?: string;
    capturedAt?: string;
  }>;
  displayLinks: Array<{
    id: string;
    parentId: string;
    childId: string;
    order: number;
  }>;
  hypotheses: Array<{
    id: string;
    fromId: string;
    toId: string;
    statement: string;
    status: 'hypothesis' | 'testing' | 'refuted' | 'supported';
    evidenceIds: string[];
  }>;
  initiativeLinks: Array<{
    id: string;
    metricId: string;
    initiativeRef: string;
    role: 'driver' | 'outcome' | 'guardrail';
  }>;
  scenarios: KpiScenario[];
}

export function emptyKpiContent(calendar: KpiContent['calendar']): KpiContent {
  return {
    schemaVersion: kpiSchemaVersion,
    calendar: { ...calendar },
    metrics: [],
    definitions: [],
    populations: [],
    coverages: [],
    equivalentDefinitions: [],
    observations: [],
    evidence: [],
    displayLinks: [],
    hypotheses: [],
    initiativeLinks: [],
    scenarios: [],
  };
}

export function kpiSlotKey(slot: KpiSlot): string {
  return JSON.stringify([
    slot.definitionId,
    slot.periodKey,
    slot.series,
    slot.coverageKey,
    slot.scenarioId ?? null,
  ]);
}
