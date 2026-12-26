import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';

export const stepShapeHash = (bytes: Uint8Array) => 'sha256:' + bytesToHex(sha256(bytes));
export type StepDirection = 'forward' | 'reverse';
type Side = 'before' | 'after';
type Decision = 'within' | 'exceeds' | 'held';
export interface DeviationRequest {
  inputs: Record<Side, string>;
  requestedProtection: number[];
  toleranceMm: string;
  accuracyMm: string;
  budgetPerDirection: number;
}
interface Cell {
  face: number;
  boxExactMm: string[][];
  uvExact?: string[];
  upperMm: number;
}
export interface DirectedDeviation {
  direction: StepDirection;
  source: Side;
  target: Side;
  lowerMm: number;
  upperMm: number;
  lowerWitness: { face: number; pointExactMm: string[]; uvExact?: string[] };
  coveredCells: number;
  splits: number;
  resolved: Cell[];
  unresolved: Cell[];
  reason: string | null;
}
type Match = {
  before: number[];
  after: number[];
  kind: 'same' | 'split' | 'merge' | 'ambiguous' | 'missing';
  reason: string | null;
};
export interface StepDeviation extends DeviationRequest {
  schema: 'step-face-deviation/2';
  status: Decision;
  reason: string;
  geometryStatus?: Decision;
  regions?: {
    faceCounts: [number, number];
    verified: boolean;
    protectedBefore: number[];
    allowedBefore: number[];
    allowedAfter: number[] | null;
    matches: Match[];
  };
  forward?: DirectedDeviation;
  reverse?: DirectedDeviation;
}

export function deviationNumber(value: string) {
  if (typeof value !== 'string' || !/^[-]?\d+(?:\/[1-9]\d*)?$/.test(value))
    throw Error('invalid rational');
  const [n, d = '1'] = value.split('/');
  const v = Number(n) / Number(d);
  if (!Number.isFinite(v) || !Number.isFinite(Number(d))) throw Error('out of display range');
  return v;
}
function requireValue(ok: unknown): asserts ok {
  if (!ok) throw Error('invalid STEP deviation evidence');
}
const id = (n: number) => Number.isSafeInteger(n) && n > 0;
function ids(a: number[], b: number[]) {
  requireValue(
    Array.isArray(a) &&
      a.every(id) &&
      new Set(a).size === a.length &&
      a.length === b.length &&
      new Set(b).size === b.length,
  );
  const known = new Set(b);
  requireValue(a.every((i) => known.has(i)));
}
function partition(n: number, parts: number[]) {
  requireValue(
    id(n) && parts.length === n && parts.every((i) => id(i) && i <= n) && new Set(parts).size === n,
  );
}

/** Validate a live solver response against the original request. This checks
 * consistency, not authenticity of an arbitrary downloaded JSON file. */
export function readStepDeviation(data: unknown, expected: DeviationRequest): StepDeviation {
  const r = data as StepDeviation;
  requireValue(
    r?.schema === 'step-face-deviation/2' && typeof r.reason === 'string' && r.reason.length > 0,
  );
  for (const k of ['before', 'after'] as const)
    requireValue(/^sha256:[a-f0-9]{64}$/.test(r.inputs[k]) && r.inputs[k] === expected.inputs[k]);
  ids(r.requestedProtection, expected.requestedProtection);
  const tol = deviationNumber(r.toleranceMm),
    eps = deviationNumber(r.accuracyMm);
  requireValue(
    eps > 0 &&
      tol >= 0 &&
      eps === Number(expected.accuracyMm) &&
      tol === Number(expected.toleranceMm) &&
      Number.isSafeInteger(r.budgetPerDirection) &&
      r.budgetPerDirection >= 0 &&
      r.budgetPerDirection === expected.budgetPerDirection,
  );
  if (!r.forward || !r.reverse) {
    requireValue(!r.forward && !r.reverse && r.status === 'held' && !r.geometryStatus);
    return r;
  }
  const regions = r.regions;
  requireValue(regions);
  const [n, m] = regions.faceCounts;
  ids(regions.protectedBefore, r.requestedProtection);
  ids(
    regions.matches.flatMap((x) => x.before),
    r.requestedProtection,
  );
  partition(n, [...r.requestedProtection.filter((i) => i <= n), ...regions.allowedBefore]);
  let verified = true;
  for (const match of regions.matches) {
    const a = match.before.length,
      b = match.after.length;
    requireValue(a > 0 && match.after.every((i) => id(i) && i <= m));
    if (match.kind === 'missing' || match.kind === 'ambiguous') {
      requireValue(typeof match.reason === 'string' && match.reason.length);
      verified = false;
    } else {
      requireValue(
        match.reason === null &&
          match.before.every((i) => i <= n) &&
          ((match.kind === 'same' && a === 1 && b === 1) ||
            (match.kind === 'split' && a === 1 && b > 1) ||
            (match.kind === 'merge' && a > 1 && b === 1)),
      );
    }
  }
  requireValue(verified === regions.verified);
  if (verified) {
    requireValue(regions.allowedAfter);
    partition(m, [...regions.allowedAfter, ...regions.matches.flatMap((x) => x.after)]);
  } else requireValue(regions.allowedAfter === null);
  for (const k of ['forward', 'reverse'] as const) {
    const v = r[k]!;
    const count = k === 'forward' ? n : m;
    requireValue(
      v.direction === k &&
        v.source === (k === 'forward' ? 'before' : 'after') &&
        v.target === (k === 'forward' ? 'after' : 'before'),
    );
    requireValue(
      Number.isFinite(v.lowerMm) &&
        Number.isFinite(v.upperMm) &&
        v.lowerMm >= 0 &&
        v.upperMm >= v.lowerMm,
    );
    const w = v.lowerWitness;
    requireValue(id(w.face) && w.face <= count && w.pointExactMm.length === 3);
    w.pointExactMm.forEach(deviationNumber);
    requireValue(
      Number.isSafeInteger(v.splits) && v.splits >= 0 && v.splits <= r.budgetPerDirection,
    );
    const cells = [...v.resolved, ...v.unresolved];
    requireValue(cells.length === v.coveredCells && cells.length > 0);
    const faces = new Set<number>();
    let upper = 0;
    for (const c of cells) {
      requireValue(
        id(c.face) &&
          c.face <= count &&
          c.boxExactMm.length === 3 &&
          Number.isFinite(c.upperMm) &&
          c.upperMm >= 0,
      );
      for (const span of c.boxExactMm)
        requireValue(span.length === 2 && deviationNumber(span[0]) <= deviationNumber(span[1]));
      faces.add(c.face);
      upper = Math.max(upper, c.upperMm);
    }
    requireValue(faces.size === count && upper === v.upperMm);
    requireValue(
      v.unresolved.length
        ? v.reason === 'split budget' && v.splits === r.budgetPerDirection
        : v.reason === null &&
            v.upperMm - v.lowerMm <= eps + Number.EPSILON * Math.max(1, v.upperMm) * 2,
    );
  }
  const held = r.forward.unresolved.length + r.reverse.unresolved.length > 0;
  const geom = held
    ? 'held'
    : Math.max(r.forward.upperMm, r.reverse.upperMm) <= tol
      ? 'within'
      : Math.max(r.forward.lowerMm, r.reverse.lowerMm) > tol
        ? 'exceeds'
        : 'held';
  requireValue(r.geometryStatus === geom && r.status === (verified ? geom : 'held'));
  requireValue(
    r.reason ===
      (!verified
        ? 'unverified protection'
        : held
          ? 'split budget'
          : geom === 'held'
            ? 'tolerance inside interval'
            : geom === 'within'
              ? 'within tolerance'
              : 'tolerance exceeded'),
  );
  return r;
}

/** Structured evidence for the design assistant. No automatic change or safety decision. */
export function designDeviationEvidence(r: StepDeviation) {
  return {
    inputs: r.inputs,
    status: r.status,
    reason: r.reason,
    regions: r.regions,
    toleranceMm: r.toleranceMm,
    accuracyMm: r.accuracyMm,
    changes: [r.forward, r.reverse].flatMap((v) =>
      v
        ? [
            {
              direction: v.direction,
              source: v.source,
              lowerMm: v.lowerMm,
              upperMm: v.upperMm,
              witness: v.lowerWitness,
              possibleChangeFaces: [
                ...new Set(v.resolved.filter((c) => c.upperMm > 0).map((c) => c.face)),
              ],
              unresolved: v.unresolved,
              reason: v.reason,
            },
          ]
        : [],
    ),
  };
}
