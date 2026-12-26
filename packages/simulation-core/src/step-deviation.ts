import {
  binary64,
  parseRatio,
  decimalRatio,
  compareRatios,
  displayRatio,
  outwardSpan,
} from './rational';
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
  /** Oriented geometric matches only. May be many-to-many, never proof of identity. */
  /** Both directions on reconstructed trims only. No mechanical or identity claim. */
  sectionBound?: {
    axis: number;
    knots: [string, string][];
    pairs: [number, number][];
    upperExactMm: string;
    upperMm: number;
  };
  /** Geometric cover only; never substitutes for the directed transfer contract. */
  trimCover?: Record<
    StepDirection,
    DirectedDeviation['lowerWitness'] & { lowerExactMm: string }
  > & {
    upperMm: number;
    upperExactMm: string;
    pairs: [number, number, string][];
  };
  localPairs?: [number, number][];
  boundaries?: Record<
    Side,
    Record<number, { signature: number[]; normal: number[]; edges: number[][][] }> | null
  >;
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
  const tol = parseRatio(r.toleranceMm),
    eps = parseRatio(r.accuracyMm);
  requireValue(
    eps.n > 0n &&
      tol.n >= 0n &&
      compareRatios(eps, decimalRatio(expected.accuracyMm)) === 0n &&
      compareRatios(tol, decimalRatio(expected.toleranceMm)) === 0n &&
      Number.isSafeInteger(r.budgetPerDirection) &&
      r.budgetPerDirection >= 0 &&
      r.budgetPerDirection === expected.budgetPerDirection,
  );
  if (r.sectionBound !== undefined) {
    const { axis, knots, pairs, upperExactMm, upperMm } = r.sectionBound;
    requireValue(
      r.status === 'held' &&
        !r.forward &&
        !r.reverse &&
        !r.regions &&
        [0, 1, 2].includes(axis) &&
        Array.isArray(knots) &&
        knots.length >= 2 &&
        knots.length <= 128 &&
        Array.isArray(pairs) &&
        pairs.length > 0 &&
        pairs.length <= 32 &&
        pairs.every((p) => Array.isArray(p) && p.length === 2),
    );
    for (const side of [0, 1] as const)
      partition(
        pairs.length,
        pairs.map((p) => p[side]),
      );
    const limit = parseRatio(upperExactMm);
    requireValue(limit.n > 0n && Number.isFinite(upperMm) && binary64(limit, 'upper') === upperMm);
    let tight = false;
    for (const [i, knot] of knots.entries()) {
      requireValue(Array.isArray(knot) && knot.length === 2);
      const [a, b] = knot.map(parseRatio);
      if (i)
        for (const side of [0, 1] as const)
          requireValue(compareRatios(parseRatio(knots[i - 1]![side]), parseRatio(knot[side])) < 0n);
      const delta = compareRatios(a, b);
      const cmp = compareRatios({ n: delta < 0n ? -delta : delta, d: a.d * b.d }, limit);
      requireValue(cmp <= 0n);
      tight ||= cmp === 0n;
    }
    requireValue(tight);
  }
  if (r.trimCover !== undefined) {
    const cover = r.trimCover;
    const { pairs, upperMm, upperExactMm } = cover;
    const upper = parseRatio(upperExactMm);
    requireValue(
      !r.sectionBound &&
        !r.forward &&
        !r.reverse &&
        !r.regions &&
        r.status === 'held' &&
        Array.isArray(pairs) &&
        pairs.length > 0 &&
        pairs.length <= 32 &&
        pairs.every((p) => Array.isArray(p) && p.length === 3) &&
        Number.isFinite(upperMm) &&
        binary64(upper, 'upper') === upperMm,
    );
    for (const side of [0, 1] as const)
      partition(
        pairs.length,
        pairs.map((p) => p[side]),
      );
    let tight = false;
    for (const [, , bound] of pairs) {
      const u = parseRatio(bound);
      requireValue(u.n >= 0n && compareRatios(u, upper) <= 0n);
      tight ||= compareRatios(u, upper) === 0n;
    }
    requireValue(tight);
    for (const k of ['forward', 'reverse'] as const) {
      const w = cover[k],
        lo = parseRatio(w.lowerExactMm);
      requireValue(
        lo.n >= 0n &&
          compareRatios(lo, upper) <= 0n &&
          id(w.face) &&
          w.face <= pairs.length &&
          w.pointExactMm.length === 3,
      );
      w.pointExactMm.forEach(displayRatio);
    }
  }
  if (r.localPairs !== undefined)
    requireValue(
      !r.forward &&
        !r.reverse &&
        !r.regions &&
        Array.isArray(r.localPairs) &&
        r.localPairs.length <= 1024 &&
        r.localPairs.every((p) => Array.isArray(p) && p.length === 2 && p.every(id)),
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
    w.pointExactMm.forEach(displayRatio);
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
      for (const span of c.boxExactMm) outwardSpan(span);
      faces.add(c.face);
      upper = Math.max(upper, c.upperMm);
    }
    requireValue(faces.size === count && upper === v.upperMm);
    requireValue(Array.isArray(v.intervalExactMm) && v.intervalExactMm.length === 2);
    const [lo, hi] = v.intervalExactMm.map(parseRatio);
    requireValue(lo.n >= 0n && compareRatios(lo, hi) <= 0n);
    requireValue(binary64(lo, 'lower') === v.lowerMm);
    requireValue(binary64(hi, 'upper') === v.upperMm);
    within &&= compareRatios(hi, tol) <= 0n;
    exceeds ||= compareRatios(lo, tol) > 0n;
    const accurate = compareRatios(hi, lo) * eps.d <= eps.n * hi.d * lo.d;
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
    sectionBound: r.sectionBound,
    trimCover: r.trimCover,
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

/** Explicit whole-face edit grants bound to a pair of STEP revisions.
 * These are design intent, never evidence of geometric correspondence. */
export interface ChangePolicy extends DeviationRequest {
  edits: readonly { id: string; before: number[]; after: number[] }[];
}

export function reviewStepChange(data: unknown, request: ChangePolicy) {
  const evidence = readStepDeviation(data, request);
  const { regions } = evidence;
  const edits = request.edits;
  function decision() {
    if (!regions?.verified || !regions.allowedAfter) return 'unverified-protection';
    const seen = new Set<string>();
    if (!Array.isArray(edits)) return 'missing-grants';
    for (const edit of edits) {
      if (
        !edit ||
        typeof edit.id !== 'string' ||
        !edit.id.trim() ||
        seen.has(edit.id) ||
        !Array.isArray(edit.before) ||
        !Array.isArray(edit.after) ||
        !(edit.before.length || edit.after.length)
      )
        return 'invalid-grant';
      seen.add(edit.id);
    }
    for (const side of ['before', 'after'] as const) {
      const expected = new Set(side === 'before' ? regions.allowedBefore : regions.allowedAfter);
      for (const edit of edits)
        for (const face of edit[side])
          if (!expected.delete(face)) return 'overlap-or-unknown-' + side;
      if (expected.size) return 'unspecified-' + side;
    }
    return null;
  }
  const reason = decision();
  return {
    evidence,
    edits,
    status: reason ? ('held' as const) : evidence.status,
    reason: reason ?? evidence.reason,
  };
}
