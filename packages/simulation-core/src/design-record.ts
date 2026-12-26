import { canonicalJson } from '@editor-platform/artifact-core';
import type { CadTopologyRef } from '@editor-platform/cad-core';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import type { SimulationRunRecord } from './model';
import { runCheckNames } from './status';

/**
 * The design record of the autonomous design demo (docs/autonomous-design/execution-design.md §2):
 * one confirmed requirement, the generations tried against it, every evaluation of each and the
 * decisions taken. Plain JSON data; it is kept as an immutable `cad-design-record` version.
 */
export type DesignVersion = { artifactId: string; versionId: string; contentHash: string };
export type MeasureName = 'mass' | 'max-displacement' | 'max-von-mises' | 'yield-safety-factor';
export type MeasureUnit = 'kg' | 'mm' | 'MPa' | '1';
export const measureUnits: Readonly<Record<MeasureName, MeasureUnit>> = Object.freeze({
  mass: 'kg',
  'max-displacement': 'mm',
  'max-von-mises': 'MPa',
  'yield-safety-factor': '1',
});
export const measureNames = Object.freeze(Object.keys(measureUnits) as MeasureName[]);

export interface DesignConstraint {
  id: string;
  metric: 'max-displacement' | 'yield-safety-factor';
  /** Displacement is an upper bound and the safety factor a lower bound; nothing else is read. */
  bound: 'max' | 'min';
  value: number;
  unit: 'mm' | '1';
  /** Where the user's text says it, in code points. Display only. */
  span?: [number, number];
}
export interface DesignRequirement {
  id: string;
  /** +1 whenever a judging item changes (`judgingItems`). */
  revision: number;
  sourceText: string;
  objective: { metric: 'mass'; sense: 'minimize' };
  constraints: DesignConstraint[];
  loadCase: {
    id: string;
    loads: { role: string; forceN: [number, number, number]; span?: [number, number] }[];
    fixtures: { role: string; kind: 'fixed' }[];
  };
  material: {
    name: string;
    youngsModulusMPa: number;
    poissonsRatio: number;
    densityKgM3: number;
    yieldMPa: number;
    /** Where the strength comes from. Never empty. */
    strengthSource: string;
    conditions: string;
  };
  limits: { generations: number; evaluations: number; secondsPerEvaluation: number };
  open: { field: string; kind: 'missing' | 'conflict' | 'ambiguous'; detail: string }[];
  confirmation: { actor: string | null; at: string; requirementHash: string } | null;
}
export interface DesignVariable {
  parameterId: string;
  name: string;
  unit: 'mm';
  min: number;
  max: number;
  initial: number;
}
export interface ProtectedRef {
  role: string;
  kind: 'face';
  ref: CadTopologyRef;
  /**
   * What must stay true of the face on every candidate: a through hole's diameter and a point on
   * its axis, or a flat face's area. Without it the face only has to be found again.
   */
  expect?: { holeDiameterMm?: number; centreMm?: [number, number, number]; areaMm2?: number };
}
export type DesignEvaluationStatus =
  | 'evaluated'
  | 'held'
  | 'solve-failed'
  | 'geometry-rejected'
  | 'cancelled'
  | 'budget-exceeded'
  | 'host-failed'
  | 'started';
export type DesignVerdict = 'pass' | 'fail' | 'hold' | 'error' | null;
export interface DesignCheck {
  constraintId: string;
  metric: MeasureName;
  bound: 'max' | 'min';
  measured: number | null;
  limit: number;
  verdict: 'pass' | 'fail' | 'hold';
}
export type DesignMeasures = Record<MeasureName, { value: number | null; unit: MeasureUnit }>;
export interface DesignEvaluation {
  id: string;
  /** The Host's run request. Tells a re-sent request apart; never used to match conditions. */
  requestId: string;
  at: string;
  provenance: 'solved' | 'synthetic';
  inputHash: string;
  /** What it was judged against. Later requirement edits do not change it. */
  judged: { judgingHash: string; revision: number; yieldMPa: number; densityKgM3: number };
  conditionsHash: string;
  environment: { kernelBuild: string; mesherBuild: string; solverBuild: string } | null;
  status: DesignEvaluationStatus;
  reasons: string[];
  run?: SimulationRunRecord;
  /** A missing value is `null`, never 0. */
  measures: DesignMeasures;
  convergence: { metric: MeasureName; change: number | null; tolerance: number }[];
  checks: DesignCheck[];
  verdict: DesignVerdict;
}
export interface DesignGeneration {
  id: string;
  parent: string | null;
  origin: 'initial' | 'ai-proposal' | 'rule-proposal' | 'manual';
  /** In the order of `variables` (mm). */
  values: number[];
  changes: { parameterId: string; from: number; to: number; unit: 'mm'; reason: string }[];
  proposal?: {
    unmet: string[];
    rationale: string;
    /** A prediction. Measured values are in `evaluations` only. */
    predicted: Partial<Record<MeasureName, number>>;
    proposer: string;
  };
  /** '' when no shape could be made. */
  cadContentHash: string;
  geometry: {
    status: 'ok' | 'rejected';
    reasons: string[];
    volumeMm3: number | null;
    kernelBuild: string | null;
    faces: { role: string; resolved: boolean }[];
  };
  /** Append only; a re-evaluation is added at the end. */
  evaluations: DesignEvaluation[];
}
export type DesignDecision = {
  generationId: string;
  actor: string | null;
  at: string;
  evaluationId: string;
} & ({ action: 'adopted'; cadAfter: DesignVersion } | { action: 'rejected' });
export interface RejectedProposal {
  at: string;
  after: string | null;
  parent: string | null;
  proposer: string;
  reasons: string[];
}
export type StopReason =
  | 'generation-limit'
  | 'evaluation-limit'
  | 'duplicate'
  | 'no-improvement'
  | 'not-verified'
  /** #447: the analysis method cannot be verified by its judgement, whatever the dimensions. */
  | 'analysis-unsupported'
  | 'cancelled'
  | 'proposer-unavailable';
export interface DesignRecord {
  format: 'cad-design-record';
  schemaVersion: 1;
  units: 'mm-N-MPa-t-s';
  requirement: DesignRequirement;
  base: { cad: DesignVersion; analysis: DesignVersion; studyId: string };
  variables: DesignVariable[];
  protectedRefs: ProtectedRef[];
  generations: DesignGeneration[];
  decisions: DesignDecision[];
  rejectedProposals: RejectedProposal[];
  stop?: { reason: StopReason; at: string };
}
export interface DesignRecordIssue {
  path: string;
  code: string;
}

const hash = (value: unknown) => bytesToHex(sha256(new TextEncoder().encode(canonicalJson(value))));
const finished: readonly DesignEvaluationStatus[] = [
  'evaluated',
  'held',
  'solve-failed',
  'geometry-rejected',
];
/** A finished evaluation is a result; anything else is an attempt that did not end (§2.6). */
export const isFinishedEvaluation = (e: Pick<DesignEvaluation, 'status'>) =>
  finished.includes(e.status);

/** Everything that decides a result or a verdict, listed explicitly. Nothing else does (§2.3). */
export function judgingItems(record: DesignRecord) {
  const r = record.requirement;
  return {
    objective: { metric: r.objective.metric, sense: r.objective.sense },
    constraints: r.constraints.map(({ id, metric, bound, value, unit }) => ({
      id,
      metric,
      bound,
      value,
      unit,
    })),
    loadCase: {
      id: r.loadCase.id,
      loads: r.loadCase.loads.map(({ role, forceN }) => ({ role, forceN })),
      fixtures: r.loadCase.fixtures.map(({ role, kind }) => ({ role, kind })),
    },
    material: {
      youngsModulusMPa: r.material.youngsModulusMPa,
      poissonsRatio: r.material.poissonsRatio,
      densityKgM3: r.material.densityKgM3,
      yieldMPa: r.material.yieldMPa,
    },
    variables: record.variables.map(({ parameterId, unit, min, max }) => ({
      parameterId,
      unit,
      min,
      max,
    })),
    protectedRefs: record.protectedRefs.map(({ role, kind, ref, expect }) => ({
      role,
      kind,
      ref,
      expect,
    })),
  };
}
/** The judging items and the revision. An evaluation is stale when this differs from its own. */
export const judgingHash = (record: DesignRecord) =>
  hash({ items: judgingItems(record), revision: record.requirement.revision });
/** What the user confirms: the whole requirement but the confirmation, variables and refs. */
export const requirementHash = (record: DesignRecord) =>
  hash({
    requirement: { ...record.requirement, confirmation: undefined },
    variables: record.variables,
    protectedRefs: record.protectedRefs,
  });
/** Loads, fixtures and material only: evaluations that differ here are not compared (§2.6). */
export function conditionsHash(record: DesignRecord) {
  const { loadCase, material } = judgingItems(record);
  return hash({ loadCase, material });
}
/** Confirmed: nothing open, and the confirmation names the content as it is now. */
export const isDesignRequirementConfirmed = (record: DesignRecord) =>
  !record.requirement.open.length &&
  record.requirement.confirmation?.requirementHash === requirementHash(record);

/**
 * The one way to change the requirement, variables or protected references. The revision goes up
 * only when a judging item changed; the confirmation is always removed. Once a generation exists
 * the variables keep their parameters and order (generation values are positional): only names,
 * ranges and initial values may change.
 */
export function updateDesignRequirement(
  record: DesignRecord,
  next: {
    requirement?: Omit<DesignRequirement, 'revision' | 'confirmation'>;
    variables?: DesignVariable[];
    protectedRefs?: ProtectedRef[];
  },
): DesignRecord {
  const result = structuredClone(record);
  if (next.requirement)
    result.requirement = {
      ...structuredClone(next.requirement),
      revision: record.requirement.revision,
      confirmation: null,
    };
  if (next.variables) {
    const ids = (variables: DesignVariable[]) => variables.map((v) => v.parameterId).join('\n');
    if (record.generations.length && ids(next.variables) !== ids(record.variables))
      throw Error('design-variables-fixed');
    result.variables = structuredClone(next.variables);
  }
  if (next.protectedRefs) result.protectedRefs = structuredClone(next.protectedRefs);
  if (canonicalJson(judgingItems(result)) !== canonicalJson(judgingItems(record)))
    result.requirement.revision = record.requirement.revision + 1;
  result.requirement.confirmation = null;
  return result;
}
export function confirmDesignRequirement(
  record: DesignRecord,
  actor: string | null,
  at: string,
): DesignRecord {
  if (record.requirement.open.length) throw Error('design-requirement-open');
  const result = structuredClone(record);
  result.requirement.confirmation = { actor, at, requirementHash: requirementHash(record) };
  return result;
}

type Limit = Pick<DesignCheck, 'constraintId' | 'metric' | 'bound' | 'limit'>;
/** The constraints of the requirement as an evaluation carries them. */
export const designLimits = (record: DesignRecord): Limit[] =>
  record.requirement.constraints.map((c) => ({
    constraintId: c.id,
    metric: c.metric,
    bound: c.bound,
    limit: c.value,
  }));
/** The verdict of each constraint and of the whole evaluation, from its own data only (§2.6). */
export function judgeDesignMeasures(
  status: DesignEvaluationStatus,
  measures: DesignMeasures,
  limits: Limit[],
): { checks: DesignCheck[]; verdict: DesignVerdict } {
  if (!finished.includes(status)) return { checks: [], verdict: null };
  const checks = limits.map(({ constraintId, metric, bound, limit }): DesignCheck => {
    const measured = measures[metric].value;
    const verdict =
      measured === null
        ? 'hold'
        : (bound === 'max' ? measured <= limit : measured >= limit)
          ? 'pass'
          : 'fail';
    return { constraintId, metric, bound, measured, limit, verdict };
  });
  const verdict =
    status === 'held'
      ? 'hold'
      : status !== 'evaluated'
        ? 'error'
        : checks.some((c) => c.verdict === 'hold')
          ? 'hold'
          : checks.some((c) => c.verdict === 'fail')
            ? 'fail'
            : 'pass';
  return { checks, verdict };
}
export const emptyDesignMeasures = (): DesignMeasures => ({
  mass: { value: null, unit: 'kg' },
  'max-displacement': { value: null, unit: 'mm' },
  'max-von-mises': { value: null, unit: 'MPa' },
  'yield-safety-factor': { value: null, unit: '1' },
});
/** kg from mm³ and kg/m³, as `bodyMass` of cad-core. */
export const designMassKg = (volumeMm3: number, densityKgM3: number) =>
  volumeMm3 * densityKgM3 * 1e-9;
/**
 * One evaluation row judged against the requirement as it is now. `displacement` and `vonMises`
 * are the finest level's; the safety factor is left out (`null`) unless the stress is given as
 * converged. Unfinished attempts carry no values.
 */
export function designEvaluation(
  record: DesignRecord,
  generation: Pick<DesignGeneration, 'geometry'>,
  row: Pick<DesignEvaluation, 'id' | 'requestId' | 'at' | 'provenance' | 'inputHash' | 'status'> &
    Partial<Pick<DesignEvaluation, 'reasons' | 'run' | 'environment' | 'convergence'>> & {
      displacement?: number | null;
      vonMises?: number | null;
      stressConverged?: boolean;
    },
): DesignEvaluation {
  const { material } = record.requirement;
  const measures = emptyDesignMeasures();
  const valued = row.status === 'evaluated' || row.status === 'held';
  if (valued) {
    const volume = generation.geometry.volumeMm3;
    if (volume !== null) measures.mass.value = designMassKg(volume, material.densityKgM3);
    measures['max-displacement'].value = row.displacement ?? null;
    measures['max-von-mises'].value = row.vonMises ?? null;
    if (row.vonMises != null && (row.stressConverged ?? row.status === 'evaluated'))
      measures['yield-safety-factor'].value = material.yieldMPa / row.vonMises;
  }
  const evaluation: DesignEvaluation = {
    id: row.id,
    requestId: row.requestId,
    at: row.at,
    provenance: row.provenance,
    inputHash: row.inputHash,
    judged: {
      judgingHash: judgingHash(record),
      revision: record.requirement.revision,
      yieldMPa: material.yieldMPa,
      densityKgM3: material.densityKgM3,
    },
    conditionsHash: conditionsHash(record),
    environment: row.environment ?? null,
    status: row.status,
    reasons: [...(row.reasons ?? [])],
    measures,
    convergence: structuredClone(row.convergence ?? []),
    ...judgeDesignMeasures(row.status, measures, designLimits(record)),
  };
  if (row.run) evaluation.run = structuredClone(row.run);
  return evaluation;
}
/**
 * Evaluations that used the budget under the current judging items: every reserved row, finished
 * or not. A row refused because the count was already at its limit was never sent and is not
 * counted (§2.6).
 */
export function evaluationsUsed(record: DesignRecord) {
  const current = judgingHash(record);
  let used = 0;
  for (const g of record.generations)
    for (const e of g.evaluations)
      if (
        e.judged.judgingHash === current &&
        !(e.status === 'budget-exceeded' && e.reasons.includes('evaluation-limit'))
      )
        used++;
  return used;
}

// —— reading ————————————————————————————————————————————————————————————————————————————————

type Spec = (value: unknown, path: string, issues: DesignRecordIssue[]) => void;
const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const type =
  (code: string, test: (v: unknown) => boolean): Spec =>
  (v, path, issues) => {
    if (!test(v)) issues.push({ path, code });
  };
const str = type('string', (v) => typeof v === 'string');
const text = type('empty', (v) => typeof v === 'string' && v.length > 0);
const finite = type('number', (v) => typeof v === 'number' && Number.isFinite(v));
const positive = type('positive', (v) => typeof v === 'number' && Number.isFinite(v) && v > 0);
const whole = type('integer', (v) => Number.isInteger(v) && (v as number) >= 0);
const bool = type('boolean', (v) => typeof v === 'boolean');
const time = type('time', (v) => typeof v === 'string' && !Number.isNaN(Date.parse(v)));
const oneOf = (...values: unknown[]) => type('value', (v) => values.includes(v));
const nullable =
  (spec: Spec): Spec =>
  (v, path, issues) => {
    if (v !== null) spec(v, path, issues);
  };
const list =
  (spec: Spec, min = 0, max = Infinity): Spec =>
  (v, path, issues) => {
    if (!Array.isArray(v) || v.length < min || v.length > max)
      return void issues.push({ path, code: 'list' });
    v.forEach((item, i) => spec(item, `${path}[${i}]`, issues));
  };
const object =
  (fields: Record<string, Spec>, optional: string[] = []): Spec =>
  (v, path, issues) => {
    if (!isObject(v)) return void issues.push({ path, code: 'object' });
    for (const key of Object.keys(v))
      if (!(key in fields)) issues.push({ path: `${path}.${key}`, code: 'unknown-key' });
    for (const [key, spec] of Object.entries(fields)) {
      if (v[key] === undefined) {
        if (!optional.includes(key)) issues.push({ path: `${path}.${key}`, code: 'missing' });
      } else spec(v[key], `${path}.${key}`, issues);
    }
  };
const record =
  (keys: readonly string[], spec: Spec): Spec =>
  (v, path, issues) => {
    if (!isObject(v)) return void issues.push({ path, code: 'object' });
    for (const [key, item] of Object.entries(v)) {
      if (!keys.includes(key)) issues.push({ path: `${path}.${key}`, code: 'unknown-key' });
      else spec(item, `${path}.${key}`, issues);
    }
  };
const span = list(whole, 2, 2);
const vector = list(finite, 3, 3);
const faceName = list(text, 1, 64);
const topoName = list(faceName, 1, 3);
// A `CadTopologyRef` of a face: one face name, and nothing the type does not have.
const faceRefSpec = object(
  {
    kind: oneOf('face'),
    featureId: text,
    name: list(faceName, 1, 1),
    select: object({ adjacent: list(topoName) }),
    hint: object({ centroid: vector, normal: vector, size: finite }, ['normal']),
  },
  ['select'],
);
const version = object({ artifactId: text, versionId: text, contentHash: text });
const measure = (unit: MeasureUnit) => object({ value: nullable(finite), unit: oneOf(unit) });
const names = oneOf(...measureNames);
const runSpec = object({
  id: text,
  studyId: text,
  inputs: object({
    simulationHash: text,
    cadContentHash: text,
    kernelBuild: text,
    mesherBuild: text,
    solverBuild: text,
  }),
  levels: list(
    object(
      {
        trace: list(finite),
        size: positive,
        nodes: whole,
        elements: whole,
        metrics: (v, path, issues) => {
          if (!isObject(v)) return void issues.push({ path, code: 'object' });
          for (const [key, item] of Object.entries(v)) finite(item, `${path}.${key}`, issues);
        },
      },
      ['trace'],
    ),
    1,
  ),
  checks: list(object({ name: text, pass: bool, detail: str })),
  status: oneOf('verified', 'reference'),
  reasons: list(str),
});
const evaluationSpec = object(
  {
    id: text,
    requestId: text,
    at: time,
    provenance: oneOf('solved', 'synthetic'),
    inputHash: text,
    judged: object({
      judgingHash: text,
      revision: whole,
      yieldMPa: positive,
      densityKgM3: positive,
    }),
    conditionsHash: text,
    environment: nullable(object({ kernelBuild: text, mesherBuild: text, solverBuild: text })),
    status: oneOf(...finished, 'cancelled', 'budget-exceeded', 'host-failed', 'started'),
    reasons: list(text),
    run: runSpec,
    measures: object({
      mass: measure('kg'),
      'max-displacement': measure('mm'),
      'max-von-mises': measure('MPa'),
      'yield-safety-factor': measure('1'),
    }),
    convergence: list(object({ metric: names, change: nullable(finite), tolerance: positive })),
    checks: list(
      object({
        constraintId: text,
        metric: names,
        bound: oneOf('max', 'min'),
        measured: nullable(finite),
        limit: finite,
        verdict: oneOf('pass', 'fail', 'hold'),
      }),
    ),
    verdict: oneOf('pass', 'fail', 'hold', 'error', null),
  },
  ['run'],
);
const recordSpec = object(
  {
    format: oneOf('cad-design-record'),
    schemaVersion: oneOf(1),
    units: oneOf('mm-N-MPa-t-s'),
    requirement: object({
      id: text,
      revision: positive,
      sourceText: str,
      objective: object({ metric: oneOf('mass'), sense: oneOf('minimize') }),
      constraints: list(
        object(
          {
            id: text,
            metric: oneOf('max-displacement', 'yield-safety-factor'),
            bound: oneOf('max', 'min'),
            value: positive,
            unit: oneOf('mm', '1'),
            span,
          },
          ['span'],
        ),
        1,
        16,
      ),
      loadCase: object({
        id: text,
        loads: list(object({ role: text, forceN: vector, span }, ['span']), 1),
        fixtures: list(object({ role: text, kind: oneOf('fixed') }), 1),
      }),
      material: object({
        name: text,
        youngsModulusMPa: positive,
        poissonsRatio: finite,
        densityKgM3: positive,
        yieldMPa: positive,
        strengthSource: text,
        conditions: str,
      }),
      limits: object({
        generations: positive,
        evaluations: positive,
        secondsPerEvaluation: positive,
      }),
      open: list(
        object({ field: text, kind: oneOf('missing', 'conflict', 'ambiguous'), detail: str }),
      ),
      confirmation: nullable(object({ actor: nullable(str), at: time, requirementHash: text })),
    }),
    base: object({ cad: version, analysis: version, studyId: text }),
    variables: list(
      object({
        parameterId: text,
        name: str,
        unit: oneOf('mm'),
        min: positive,
        max: positive,
        initial: positive,
      }),
      1,
      8,
    ),
    protectedRefs: list(
      object(
        {
          role: text,
          kind: oneOf('face'),
          ref: faceRefSpec,
          expect: object({ holeDiameterMm: positive, centreMm: vector, areaMm2: positive }, [
            'holeDiameterMm',
            'centreMm',
            'areaMm2',
          ]),
        },
        ['expect'],
      ),
    ),
    generations: list(
      object(
        {
          id: text,
          parent: nullable(text),
          origin: oneOf('initial', 'ai-proposal', 'rule-proposal', 'manual'),
          values: list(positive, 1, 8),
          changes: list(
            object({
              parameterId: text,
              from: positive,
              to: positive,
              unit: oneOf('mm'),
              reason: str,
            }),
          ),
          proposal: object({
            unmet: list(text),
            rationale: str,
            predicted: record(measureNames, finite),
            proposer: text,
          }),
          cadContentHash: str,
          geometry: object({
            status: oneOf('ok', 'rejected'),
            reasons: list(text),
            volumeMm3: nullable(positive),
            kernelBuild: nullable(text),
            faces: list(object({ role: text, resolved: bool })),
          }),
          evaluations: list(evaluationSpec),
        },
        ['proposal'],
      ),
    ),
    decisions: list(
      object(
        {
          generationId: text,
          actor: nullable(str),
          at: time,
          evaluationId: text,
          action: oneOf('adopted', 'rejected'),
          cadAfter: version,
        },
        ['cadAfter'],
      ),
    ),
    rejectedProposals: list(
      object({
        at: time,
        after: nullable(text),
        parent: nullable(text),
        proposer: text,
        reasons: list(text, 1),
      }),
    ),
    stop: object({
      reason: oneOf(
        'generation-limit',
        'evaluation-limit',
        'duplicate',
        'no-improvement',
        'not-verified',
        'analysis-unsupported',
        'cancelled',
        'proposer-unavailable',
      ),
      at: time,
    }),
  },
  ['stop'],
);

const near = (a: number, b: number, relative = 1e-9) =>
  Math.abs(a - b) <= relative * Math.max(Math.abs(a), Math.abs(b));
const same = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);
const constraintUnits = { 'max-displacement': ['max', 'mm'], 'yield-safety-factor': ['min', '1'] };

function checkEvaluation(
  design: DesignRecord,
  g: DesignGeneration,
  e: DesignEvaluation,
  path: string,
  issue: (path: string, code: string) => void,
) {
  const done = isFinishedEvaluation(e);
  const m = e.measures;
  const value = (name: MeasureName) => m[name].value;
  // (1) The row agrees with itself: its verdicts follow from its own values and limits.
  const judged = judgeDesignMeasures(e.status, m, e.checks);
  if (!same(judged, { checks: e.checks, verdict: e.verdict })) issue(path, 'verdict');
  if (new Set(e.checks.map((c) => c.constraintId)).size !== e.checks.length)
    issue(`${path}.checks`, 'duplicate-id');
  for (const [i, c] of e.checks.entries())
    if (
      !(c.metric in constraintUnits) ||
      constraintUnits[c.metric as 'max-displacement'][0] !== c.bound
    )
      issue(`${path}.checks[${i}]`, 'constraint');
  const valued = e.status === 'evaluated' || e.status === 'held';
  if (!valued && measureNames.some((name) => value(name) !== null)) issue(path, 'measures');
  if (!done && (e.checks.length || e.convergence.length || e.run)) issue(path, 'unfinished');
  const [mass, displacement, stress, factor] = measureNames.map(value);
  if (displacement !== null && displacement < 0) issue(path, 'measures');
  if (stress !== null && stress <= 0) issue(path, 'measures');
  if (factor !== null && (stress === null || !near(factor, e.judged.yieldMPa / stress)))
    issue(path, 'safety-factor');
  if (
    mass !== null &&
    (g.geometry.volumeMm3 === null ||
      !near(mass, designMassKg(g.geometry.volumeMm3, e.judged.densityKgM3)))
  )
    issue(path, 'mass');
  if (
    e.status === 'evaluated' &&
    e.provenance === 'solved' &&
    measureNames.some((n) => value(n) === null)
  )
    issue(path, 'measures');
  // The geometry and the evaluation tell one story.
  if ((e.status === 'geometry-rejected') !== (g.geometry.status === 'rejected') && done)
    issue(path, 'geometry');
  // The run record. A verified run is required for a solved result and is never synthetic.
  const run = e.run;
  if (e.provenance === 'synthetic' ? run || e.environment : done && !e.environment && run)
    issue(path, 'provenance');
  if (e.provenance === 'solved' && e.status === 'evaluated' && (!run || !e.environment))
    issue(path, 'run');
  if (run) {
    const final = run.levels.at(-1)!.metrics;
    if (
      run.status !== (e.status === 'evaluated' ? 'verified' : 'reference') ||
      // A verified run has no failure reason and every check of a static run, all passing.
      (run.status === 'verified' &&
        (run.reasons.length ||
          run.checks.some((c) => !c.pass) ||
          runCheckNames.some((name) => !run.checks.some((c) => c.name === name)))) ||
      !valued ||
      run.studyId !== design.base.studyId ||
      run.inputs.cadContentHash !== g.cadContentHash ||
      !same(e.environment, {
        kernelBuild: run.inputs.kernelBuild,
        mesherBuild: run.inputs.mesherBuild,
        solverBuild: run.inputs.solverBuild,
      }) ||
      (e.status === 'evaluated' &&
        (final['max-displacement'] !== displacement ||
          final['max-von-mises'] !== stress ||
          g.geometry.kernelBuild !== run.inputs.kernelBuild))
    )
      issue(path, 'run');
  }
  // (2) A row under the current judging items is compared with the requirement itself, so
  // rewriting `judged` together with the values it produced is refused.
  const current = judgingHash(design);
  const r = design.requirement;
  if (e.judged.revision > r.revision) issue(path, 'revision');
  if ((e.judged.judgingHash === current) !== (e.judged.revision === r.revision))
    issue(path, 'judging-hash');
  else if (e.judged.judgingHash === current) {
    if (
      e.judged.yieldMPa !== r.material.yieldMPa ||
      e.judged.densityKgM3 !== r.material.densityKgM3
    )
      issue(path, 'judged');
    if (e.conditionsHash !== conditionsHash(design)) issue(path, 'conditions');
    if (
      done &&
      !same(
        e.checks.map(({ constraintId, metric, bound, limit }) => ({
          constraintId,
          metric,
          bound,
          limit,
        })),
        designLimits(design),
      )
    )
      issue(path, 'constraints');
  }
}

function checkRecord(design: DesignRecord, issue: (path: string, code: string) => void) {
  const r = design.requirement;
  const unique = (ids: string[], path: string) => {
    if (new Set(ids).size !== ids.length) issue(path, 'duplicate-id');
  };
  const points = [...r.sourceText].length;
  const checkSpan = (s: [number, number] | undefined, path: string) => {
    if (s && !(s[0] < s[1] && s[1] <= points)) issue(path, 'span');
  };
  if (!Number.isInteger(r.revision)) issue('requirement.revision', 'integer');
  unique(
    r.constraints.map((c) => c.id),
    'requirement.constraints',
  );
  r.constraints.forEach((c, i) => {
    const [bound, unit] = constraintUnits[c.metric];
    if (c.bound !== bound) issue(`requirement.constraints[${i}].bound`, 'bound');
    if (c.unit !== unit) issue(`requirement.constraints[${i}].unit`, 'unit');
    checkSpan(c.span, `requirement.constraints[${i}].span`);
  });
  const roles = design.protectedRefs.map((p) => p.role);
  unique(roles, 'protectedRefs');
  r.loadCase.loads.forEach((l, i) => {
    if (!roles.includes(l.role)) issue(`requirement.loadCase.loads[${i}].role`, 'unknown-role');
    checkSpan(l.span, `requirement.loadCase.loads[${i}].span`);
  });
  r.loadCase.fixtures.forEach((f, i) => {
    if (!roles.includes(f.role)) issue(`requirement.loadCase.fixtures[${i}].role`, 'unknown-role');
  });
  if (!(r.material.poissonsRatio > -1 && r.material.poissonsRatio < 0.5))
    issue('requirement.material.poissonsRatio', 'range');
  for (const key of ['generations', 'evaluations'] as const)
    if (!Number.isInteger(r.limits[key])) issue(`requirement.limits.${key}`, 'integer');
  unique(
    design.variables.map((v) => v.parameterId),
    'variables',
  );
  design.variables.forEach((v, i) => {
    if (!(v.min < v.max && v.initial >= v.min && v.initial <= v.max))
      issue(`variables[${i}]`, 'range');
  });

  const generations = new Map<string, DesignGeneration>();
  const evaluations = new Set<string>();
  const ids = design.generations.map((g) => g.id);
  unique(ids, 'generations');
  design.generations.forEach((g, i) => {
    const path = `generations[${i}]`;
    const parent = g.parent === null ? undefined : generations.get(g.parent);
    // A parent is an earlier generation, so the tree has no cycle.
    if (g.parent !== null && !parent)
      issue(`${path}.parent`, ids.includes(g.parent) ? 'parent-cycle' : 'unknown-parent');
    if ((g.origin === 'initial') !== (g.parent === null)) issue(`${path}.origin`, 'origin');
    if (g.values.length !== design.variables.length) issue(`${path}.values`, 'values');
    else if (parent && parent.values.length === g.values.length) {
      // `changes` is exactly the difference from the parent.
      const expected = design.variables.flatMap((v, k) =>
        parent.values[k] === g.values[k]
          ? []
          : [{ parameterId: v.parameterId, from: parent.values[k], to: g.values[k], unit: 'mm' }],
      );
      const actual = g.changes.map(({ parameterId, from, to, unit }) => ({
        parameterId,
        from,
        to,
        unit,
      }));
      if (!same(actual, expected)) issue(`${path}.changes`, 'changes');
    } else if (g.changes.length) issue(`${path}.changes`, 'changes');
    if (!!g.proposal !== (g.origin === 'ai-proposal' || g.origin === 'rule-proposal'))
      issue(`${path}.proposal`, 'proposal');
    const shaped = g.geometry.status === 'ok';
    if (
      shaped !== !g.geometry.reasons.length ||
      (shaped &&
        (g.geometry.volumeMm3 === null ||
          !g.cadContentHash ||
          // A shape that lost a protected face is not a successful shape.
          g.geometry.faces.some((f) => !f.resolved))) ||
      (!shaped && g.geometry.volumeMm3 !== null)
    )
      issue(`${path}.geometry`, 'geometry');
    g.evaluations.forEach((e, k) => {
      if (evaluations.has(e.id)) issue(`${path}.evaluations[${k}].id`, 'duplicate-id');
      evaluations.add(e.id);
      checkEvaluation(design, g, e, `${path}.evaluations[${k}]`, issue);
    });
    generations.set(g.id, g);
  });

  design.decisions.forEach((d, i) => {
    const path = `decisions[${i}]`;
    const g = generations.get(d.generationId);
    const e = g?.evaluations.find((x) => x.id === d.evaluationId);
    if (!g || !e) return issue(path, 'unknown-evaluation');
    if ((d.action === 'adopted') !== 'cadAfter' in d) return issue(path, 'cad-after');
    if (d.action !== 'adopted') return;
    // Adopted: a saved version of the same CAD artifact holding exactly this generation.
    if (
      d.cadAfter.artifactId !== design.base.cad.artifactId ||
      d.cadAfter.contentHash !== g.cadContentHash
    )
      issue(path, 'cad-after');
    if (e.provenance !== 'solved' || e.verdict !== 'pass') issue(path, 'not-adoptable');
  });
  design.rejectedProposals.forEach((p, i) => {
    for (const key of ['after', 'parent'] as const)
      if (p[key] !== null && !generations.has(p[key]))
        issue(`rejectedProposals[${i}].${key}`, 'unknown-generation');
  });
}

/**
 * Reads a design record from JSON data. Unknown formats, versions, keys and units are refused, not
 * skipped: with any issue no record is returned. The kernel is not run here, so a volume is
 * checked against the kernel only by `verifiedDesignEvaluation`.
 */
export function parseDesignRecord(json: unknown): {
  record?: DesignRecord;
  issues: DesignRecordIssue[];
} {
  const issues: DesignRecordIssue[] = [];
  recordSpec(json, 'record', issues);
  if (issues.length) return { issues };
  const design = structuredClone(json) as DesignRecord;
  checkRecord(design, (path, code) => issues.push({ path: `record.${path}`, code }));
  return issues.length ? { issues } : { record: design, issues };
}
