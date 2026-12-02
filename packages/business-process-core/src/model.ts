import { type Rounding } from '@editor-platform/calculation-core';

export const processSchemaVersion = 1;
export const processEngineVersion = 'business-process/1';
export const processLimits = {
  variants: 8,
  lanes: 20,
  nodes: 200,
  edges: 400,
  routes: 20,
  routeDepth: 8,
  routeSteps: 400,
  comparisons: 64,
} as const;

export type Amount =
  | { state: 'unknown' }
  | { state: 'estimated' | 'observed'; decimal: string; evidence?: string };

export interface Activity {
  elapsedMinutes: Amount;
  waitMinutes: Amount;
  resources: {
    kind: 'human' | 'ai' | 'equipment';
    resourceId: string;
    activeMinutes: Amount;
    count: number;
    hourlyRate: Amount;
  }[];
  variableCost: Amount;
}

export interface ProcessNode {
  id: string;
  lineageId: string;
  title: string;
  laneId?: string;
  kind: 'start' | 'end' | 'task' | 'xorSplit' | 'xorJoin' | 'andSplit' | 'andJoin';
  activity?: Activity;
}

export interface ProcessEdge {
  id: string;
  from: string;
  to: string;
  kind: 'normal' | 'exception' | 'rework';
}

export type RouteStep = { edgeId: string } | { joinId: string; branches: RouteStep[][] };

export interface ProcessVariant {
  id: string;
  title: string;
  derivedFrom?: string;
  lanes: { id: string; title: string }[];
  nodes: ProcessNode[];
  edges: ProcessEdge[];
  routes: { id: string; steps: RouteStep[] }[];
}

export interface Workload {
  periodKey: string;
  cohortId: string;
  totalCases: number;
  counts: { routeId: string; cases: number }[];
}
export type Avoidance =
  | { state: 'unconfirmed' }
  | {
      state: 'confirmed';
      hourlyRate: string;
      share: string;
      condition: string;
      effectiveMonth: string;
      evidence: string;
    };

export interface EvaluationInputs {
  baseline: Workload;
  candidate: Workload;
  avoidance: Avoidance;
  additionalOperatingCost: Amount;
  initialInvestment: Amount;
}

export interface Comparison {
  id: string;
  baselineVariantId: string;
  candidateVariantId: string;
  mode: 'normalized' | 'observed-delta';
  cohortId: string;
  inputs: EvaluationInputs;
}

export interface ProcessContent {
  schemaVersion: typeof processSchemaVersion;
  id: string;
  money: { currency: string; minorScale: number; rounding: Rounding };
  variants: ProcessVariant[];
  comparisons: Comparison[];
  retiredIds: string[];
}

export const processMetricIds = [
  'saved-labor-hours',
  'avoidable-labor-cost',
  'incremental-operating-cost',
  'one-off-investment',
] as const;

export type ProcessMetricId = (typeof processMetricIds)[number];

export interface ProcessMetricSelector {
  comparisonId: string;
  metricId: ProcessMetricId;
  periodKey: string;
}
