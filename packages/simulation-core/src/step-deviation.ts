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
  intervalExactMm: [string, string];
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
type Ratio = { n: bigint; d: bigint };
function exact(value: string): Ratio {
  requireValue(typeof value === 'string' && /^\d+(?:\/[1-9]\d*)?$/.test(value));
  const [n, d = '1'] = value.split('/');
  return { n: BigInt(n), d: BigInt(d) };
}
function decimal(value: string): Ratio {
  requireValue(typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value));
  const [a, b = ''] = value.split('.');
  return { n: BigInt(a + b), d: 10n ** BigInt(b.length) };
}
function compare(a: Ratio, b: Ratio) {
  return a.n * b.d - b.n * a.d;
}

// Check Python outward() against the adjacent binary64 values using exact
// integer arithmetic. Nonnegative finite doubles are ordered by their bits.
function checkOutward(q: Ratio, value: number, up: boolean) {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, Math.abs(value));
  const bits = view.getBigUint64(0);
  function delta(code: bigint) {
    const exponent = code >> 52n;
    const mantissa = (code & ((1n << 52n) - 1n)) + (exponent ? 1n << 52n : 0n);
    const shift = (exponent || 1n) - 1075n;
    return compare(
      shift >= 0n ? { n: mantissa << shift, d: 1n } : { n: mantissa, d: 1n << -shift },
      q,
    );
  }
  const diff = delta(bits);
  if (diff === 0n) return;
  requireValue(
    up ? diff > 0n && bits > 0n && delta(bits - 1n) < 0n : diff < 0n && delta(bits + 1n) > 0n,
  );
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
  const tol = exact(r.toleranceMm),
    eps = exact(r.accuracyMm);
  requireValue(
    eps.n > 0n &&
      compare(eps, decimal(expected.accuracyMm)) === 0n &&
      compare(tol, decimal(expected.toleranceMm)) === 0n &&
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
  let within = true,
    exceeds = false;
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
    requireValue(Array.isArray(v.intervalExactMm) && v.intervalExactMm.length === 2);
    const [lo, hi] = v.intervalExactMm.map(exact);
    requireValue(compare(lo, hi) <= 0n);
    checkOutward(lo, v.lowerMm, false);
    checkOutward(hi, v.upperMm, true);
    within &&= compare(hi, tol) <= 0n;
    exceeds ||= compare(lo, tol) > 0n;
    const accurate = compare(hi, lo) * eps.d <= eps.n * hi.d * lo.d;
    requireValue(accurate === (v.unresolved.length === 0));
    requireValue(
      v.unresolved.length
        ? v.reason === 'split budget' && v.splits === r.budgetPerDirection
        : v.reason === null,
    );
  }
  const held = r.forward.unresolved.length + r.reverse.unresolved.length > 0;
  const geom = held ? 'held' : within ? 'within' : exceeds ? 'exceeds' : 'held';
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
              intervalExactMm: v.intervalExactMm,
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
