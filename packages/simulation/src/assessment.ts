import {
  isUnrefinedPeakReason,
  simulationInputHash,
  type SimulationDocument,
} from '@editor-platform/simulation-core';
import { principalOf, type FemMesh } from '@editor-platform/geometry-fem';
import type { RunLevel, StudyRun } from './run';

// The number of completed refinements may differ across boundary trials.
// Retain the actual level settings in each result, and reset on any physical input change.
export function boundaryStudyKey(doc: SimulationDocument, studyId: string) {
  const copy = structuredClone(doc);
  copy.mesh.facetToleranceMm = 0;
  const study = copy.studies.find((s) => s.id === studyId);
  if (study) study.convergence.levels = 2;
  return studyId + simulationInputHash(copy);
}

// Flat, bounded trace for the versioned result. Coordinates in mm, stress in MPa.
export function stressPeaks(
  mesh: FemMesh,
  vm: Float64Array,
  stress: Float64Array,
  u: Float64Array,
) {
  let peak = 0,
    principal = 0,
    tension = -Infinity,
    compression = Infinity;
  for (let i = 0; i < vm.length; i++) {
    if (vm[i] > vm[peak]) peak = i;
    const [hi, , lo] = principalOf(stress, 6 * i);
    if (hi > tension) principal = i;
    tension = Math.max(tension, hi);
    compression = Math.min(compression, lo);
  }
  const xyz = (i: number) => Array.from(mesh.nodes.subarray(i * 3, i * 3 + 3));
  const p = xyz(peak),
    near = new Set<number>();
  for (let j = 0; j < mesh.elements.length; j += 10) {
    const cell = mesh.elements.subarray(j, j + 10);
    if (cell.includes(peak)) cell.forEach((i) => near.add(i));
  }
  near.delete(peak);
  const dist = (i: number) => Math.hypot(...xyz(i).map((x, k) => x - p[k]));
  const neighbors = [...near].sort((a, b) => dist(a) - dist(b));
  const h = neighbors.reduce((r, i) => Math.max(r, dist(i)), 0);
  const trace = [
    ...p,
    h,
    tension,
    compression,
    Math.hypot(...u.subarray(peak * 3, peak * 3 + 3)),
    ...neighbors.slice(0, 8).flatMap((i) => [...xyz(i), vm[i]]),
  ];
  return { trace, principalPoint: xyz(principal) };
}
export function trend(levels: RunLevel[]) {
  const samples = levels.filter((l) => l.trace);
  const drift = samples
    .slice(1)
    .map((l, i) => Math.hypot(...l.trace!.slice(0, 3).map((x, k) => x - samples[i].trace![k])));
  const tail = samples.slice(-3);
  const suspect =
    tail.length === 3 &&
    tail
      .slice(1)
      .every(
        (l, i) =>
          l.trace![3] < tail[i].trace![3] &&
          l.metrics['max-von-mises']! > 1.02 * tail[i].metrics['max-von-mises']! &&
          Math.hypot(...l.trace!.slice(0, 3).map((x, k) => x - tail[i].trace![k])) <=
            tail[i].trace![3],
      );
  const steps = drift.map((d, i) => {
    const a = samples[i].trace!,
      b = samples[i + 1].trace!;
    if (d > a[3]) return 'moved';
    if (!(b[3] < a[3] * (1 - 1e-8))) return 'stalled';
    return 'refined';
  });
  // A plateau at a re-entrant edge is not evidence of resolution when the
  // local mesh has stopped changing, even for a global refinement study.
  const nearCorner = tail.some((l) => {
    const audit = l.boundaryAudit;
    return audit?.misesEdge && audit.misesEdge.distanceMm <= l.trace![3];
  });
  // A second agreeing increment is required before reporting finite
  // stresses at a sharp feature. A migrating peak is not a local limit.
  const principalNearCorner = tail.some((l) => {
    const edge = l.boundaryAudit?.principalEdge;
    return edge && edge.distanceMm <= l.trace![3];
  });
  const cornerConfirmed =
    tail.length === 3 &&
    tail.slice(1).every((b, i) => {
      const a = tail[i]!;
      const within = (x: number | undefined, y: number | undefined) =>
        x != null &&
        y != null &&
        Number.isFinite(x) &&
        Number.isFinite(y) &&
        Math.abs(x - y) <= 0.02 * Math.max(Math.abs(x), Math.abs(y));
      if (
        !within(a.metrics['max-von-mises'], b.metrics['max-von-mises']) ||
        !within(a.trace![4], b.trace![4])
      )
        return false;
      if (!principalNearCorner) return true;
      const x = a.boundaryAudit?.principalPoint,
        y = b.boundaryAudit?.principalPoint;
      return (
        x?.length === 3 &&
        y?.length === 3 &&
        Math.hypot(...x.map((p, k) => p - y[k]!)) <= a.trace![3]
      );
    });
  const unresolved =
    ((nearCorner || principalNearCorner) && !cornerConfirmed) ||
    ((nearCorner || principalNearCorner || !!levels.at(-1)?.settings.refinePeak) &&
      (steps.length < 2 || steps.slice(-2).some((s) => s !== 'refined')));
  return { drift, suspect, steps, unresolved, nearCorner, principalNearCorner, cornerConfirmed };
}
export function stable(run: StudyRun, tolerance: number) {
  const [a, b] = run.levels.slice(-2);
  return (
    run.status.status === 'verified' &&
    !!b?.trace &&
    !trend(run.levels).suspect &&
    !trend(run.levels).unresolved &&
    (['max-von-mises', 'max-displacement'] as const).every(
      (k) =>
        Math.abs(b.metrics[k]! - a.metrics[k]!) <=
        tolerance * Math.max(Math.abs(a.metrics[k]!), Math.abs(b.metrics[k]!)),
    )
  );
}
function principalStable(run: StudyRun, tol: number) {
  const a = run.levels.at(-2)?.trace?.[4];
  const b = run.levels.at(-1)?.trace?.[4];
  return (
    a != null &&
    b != null &&
    Number.isFinite(a) &&
    Number.isFinite(b) &&
    Math.abs(a - b) <= tol * Math.max(Math.abs(a), Math.abs(b))
  );
}

// A failed stress convergence check does not invalidate a separately
// converged displacement. Never use a failed quality or equilibrium check.
function displacementReady(run: StudyRun, tol: number) {
  const [a, b] = run.levels.slice(-2);
  if (!a || !b || run.failure || !b.trace) return false;
  const ok =
    run.status.status === 'verified' ||
    (run.status.status === 'reference' &&
      run.status.reasons.length > 0 &&
      // #395: nor does a stress peak that was not refined in place.
      run.status.reasons.every(
        (reason) => reason.startsWith('convergence:') || isUnrefinedPeakReason(reason),
      ));
  const x = a.metrics['max-displacement'],
    y = b.metrics['max-displacement'];
  return (
    ok &&
    [a, b].every((l) => l.checks?.every((c) => c.pass) ?? run.status.status === 'verified') &&
    x != null &&
    y != null &&
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    Math.abs(x - y) <= tol * Math.max(Math.abs(x), Math.abs(y))
  );
}

export function compareBoundaries(runs: StudyRun[], tol: number) {
  const exact = runs.filter(
    (r) =>
      r.levels.length >= 2 &&
      r.levels.every((l) => l.settings.facetToleranceMm === 0 && !l.boundaryAudit?.deviation),
  );
  const ref = exact.find((r) => stable(r, tol));
  const displacementRef = exact.find((r) => displacementReady(r, tol))?.levels.at(-1);

  return runs.map((r) => {
    const level = r.levels.at(-1);
    const principalConverged = stable(r, tol) && principalStable(r, tol);
    const principalDeltaMPa =
      ref && principalConverged && principalStable(ref, tol)
        ? level!.trace![4] - ref.levels.at(-1)!.trace![4]
        : null;
    const principalReady =
      principalConverged &&
      (!level?.boundaryAudit?.deviation ||
        (principalDeltaMPa !== null &&
          Math.abs(principalDeltaMPa) <= tol * Math.abs(ref!.levels.at(-1)!.trace![4])));
    const displacementDeltaMm =
      displacementRef && displacementReady(r, tol)
        ? level!.metrics['max-displacement']! - displacementRef.metrics['max-displacement']!
        : null;
    const stressDeltaMPa =
      ref && stable(r, tol)
        ? level!.metrics['max-von-mises']! - ref.levels.at(-1)!.metrics['max-von-mises']!
        : null;
    const reference = ref?.levels.at(-1);
    const relative = (difference: number | null, value?: number) => {
      if (
        difference === null ||
        value === undefined ||
        !Number.isFinite(difference) ||
        !Number.isFinite(value)
      )
        return null;
      return value === 0 ? (difference === 0 ? 0 : null) : Math.abs(difference / value);
    };
    const relativeToReference = {
      vonMises: relative(stressDeltaMPa, reference?.metrics['max-von-mises']),
      displacement: relative(displacementDeltaMm, displacementRef?.metrics['max-displacement']),
      principal: relative(principalDeltaMPa, reference?.trace?.[4]),
    };
    const peakShiftMm =
      reference?.trace && level?.trace && stable(r, tol)
        ? Math.hypot(...level.trace.slice(0, 3).map((x, i) => x - reference.trace![i]))
        : null;
    return {
      relativeToReference,
      withinTolerance: Object.fromEntries(
        Object.entries(relativeToReference).map(([metric, value]) => [
          metric,
          value === null ? null : value <= tol,
        ]),
      ),
      peakShiftMm,
      limit: level?.settings.facetToleranceMm,
      status: r.status,
      reason: r.failure,
      levels: r.levels,
      principalDeltaMPa,
      principalReady,
      stressDeltaMPa,
      displacementDeltaMm,
    };
  });
}
export interface Strength {
  mode: 'yield' | 'brittle' | 'crack';
  strength: number;
  unit: 'MPa' | 'GPa' | 'MPa√m';
  required: number;
  source: string;
  conditions: string;
  applicable: boolean;
  halfCrackMm: number;
  widthMm: number;
  forceN: number;
  depthMm: number;
}
export function assess(s: Strength, vm: number, max: number, min: number, ready: boolean) {
  const positive = (v: number) => Number.isFinite(v) && v > 0;
  if (
    !ready ||
    !s.applicable ||
    !s.source.trim() ||
    !s.conditions.trim() ||
    !positive(s.strength) ||
    !positive(s.required) ||
    ![vm, max, min].every(Number.isFinite) ||
    vm < 0 ||
    min > max
  )
    return { result: '判定保留' };
  if (!['yield', 'brittle', 'crack'].includes(s.mode) || !['MPa', 'GPa', 'MPa√m'].includes(s.unit))
    return { result: '適用外' };
  const resistance = s.strength * (s.unit === 'GPa' ? 1000 : 1);
  let demand = vm;
  if (s.mode === 'crack') {
    // Central through crack 2a, full strip width W, remote uniform tension.
    const { halfCrackMm: a, widthMm: w, depthMm: t, forceN: f } = s;
    if (s.unit !== 'MPa√m' || ![a, w, t, f].every(positive) || (2 * a) / w > 0.5)
      return { result: '適用外' };
    const Y = 1 / Math.sqrt(Math.cos((Math.PI * a) / w));
    demand = ((Y * f) / (w * t)) * Math.sqrt((Math.PI * a) / 1000);
  } else {
    if (s.unit === 'MPa√m') return { result: '単位不一致' };
    if (s.mode === 'brittle') {
      if (max <= 0 || -min > max) return { result: '引張スクリーニング適用外' };
      demand = max;
    }
  }
  if (!positive(demand) || !positive(resistance / demand))
    return { result: '評価不能（ゼロ応力または範囲外）' };
  const factor = resistance / demand;
  return {
    result: factor >= s.required ? '指定基準内' : '指定基準未達',
    demand,
    resistance,
    factor,
    margin: factor / s.required - 1,
  };
}
