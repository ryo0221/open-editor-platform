import type { RunLevel, StudyRun } from './run';

/** A changed STEP and how far its faces lie from the reference STEP (docs/cad-step-series.md). */
export interface StepBoundary {
  hash: string;
  referenceHash: string;
  /** Upper bound of the distance between corresponding points, over the whole faces. */
  upperMm: number;
  lowerMm: number;
  limitMm: number;
  within: boolean;
}

export const errorMeasures = ['vonMises', 'principal', 'displacement'] as const;
export type ErrorMeasure = (typeof errorMeasures)[number];
export const errorLabels: Record<ErrorMeasure, string> = {
  vonMises: 'ミーゼス応力',
  principal: '最大主応力',
  displacement: '最大変位',
};
export function measureOf(level: RunLevel | undefined, measure: ErrorMeasure): number | null {
  const value =
    measure === 'principal'
      ? level?.trace?.[4]
      : level?.metrics[measure === 'vonMises' ? 'max-von-mises' : 'max-displacement'];
  return value !== undefined && Number.isFinite(value) ? value : null;
}

/**
 * How far the last three meshes lie from the finest one, relative to it. This is an observed
 * range, not a bound of the exact error: peaks of independent meshes do not converge
 * monotonically, so no order of convergence is assumed and nothing is extrapolated.
 */
export function discretisationRange(levels: readonly RunLevel[], measure: ErrorMeasure) {
  const tail = levels.slice(-3).map((l) => measureOf(l, measure));
  const fine = tail.at(-1);
  if (tail.length < 3 || !fine || tail.some((v) => v === null)) return null;
  return Math.max(...tail.map((v) => Math.abs(v! / fine - 1)));
}

export interface SeparatedError {
  /** The changed STEP against the reference STEP, each on its finest mesh. Signed. */
  independent: number | null;
  /** The same change made by moving the nodes of the reference mesh. Signed. */
  shape: number | null;
  /** What is left: the new mesh, and moving nodes against rebuilding the faces of the CAD. */
  remesh: number | null;
  reference: number | null;
  changed: number | null;
  /** |independent| with both discretisation ranges added. */
  upper: number | null;
  /** Whether the change of shape is larger than the mesh can explain. */
  distinguishable: boolean | null;
  verdict: 'within' | 'exceeded' | 'unresolved';
}

/**
 * Tells the error of changing the boundary from the error of the mesh. The tolerance is the
 * study's own. A difference counts as within it only with both discretisation ranges added, so
 * this can hold a result that the plain difference would pass, and never the reverse.
 */
export function separateErrors(
  reference: StudyRun,
  changed: StudyRun,
  moved: StudyRun | undefined,
  tolerance: number,
): Record<ErrorMeasure, SeparatedError> {
  const row = (measure: ErrorMeasure): SeparatedError => {
    const base = measureOf(reference.levels.at(-1), measure);
    const against = (value: number | null) => (!base || value === null ? null : value / base - 1);
    const independent = against(measureOf(changed.levels.at(-1), measure));
    const last = moved?.levels.at(-1);
    const sameMesh =
      !!last?.boundaryAudit?.originalMesh &&
      last.boundaryAudit.originalMesh === reference.levels.at(-1)?.boundaryAudit?.referenceHash;
    const shape = sameMesh ? against(measureOf(last, measure)) : null;
    const ranges = [reference, changed].map((r) => discretisationRange(r.levels, measure));
    const spread = ranges.includes(null) ? null : ranges[0]! + ranges[1]!;
    const size = independent === null ? null : Math.abs(independent);
    const known = size !== null && spread !== null;
    return {
      independent,
      shape,
      remesh: independent === null || shape === null ? null : independent - shape,
      reference: ranges[0]!,
      changed: ranges[1]!,
      upper: known ? size + spread : null,
      distinguishable: known ? size > spread : null,
      verdict: !known
        ? 'unresolved'
        : size + spread <= tolerance
          ? 'within'
          : size - spread > tolerance
            ? 'exceeded'
            : 'unresolved',
    };
  };
  return Object.fromEntries(errorMeasures.map((m) => [m, row(m)])) as Record<
    ErrorMeasure,
    SeparatedError
  >;
}

export function errorHolds(errors: Record<ErrorMeasure, SeparatedError>) {
  return errorMeasures.flatMap((m) =>
    errors[m].verdict === 'unresolved'
      ? [errorLabels[m] + 'はメッシュ離散化の幅を含めると許容差以内か判断できません']
      : [],
  );
}
