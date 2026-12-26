/**
 * Load cases of one loaded face (docs/cad-step-series.md). Tension, bending, transverse shear and
 * torsion are one definition: a resultant force and a resultant moment about the centroid of the
 * face, in world axes. scripts/fem-mesher/load_cases.py turns the same numbers into a traction.
 */
type Vector = readonly [number, number, number];

export interface LoadCase {
  id: string;
  label: string;
  /** N */
  force: Vector;
  /** N·mm, about the centroid of the loaded face */
  moment: Vector;
}

const none: Vector = [0, 0, 0];
/**
 * What the STEP series is solved for. Trial magnitudes, not service loads: every force is the 620 N
 * of the base study and the bending moment is that force 10 mm off the axis. Both transverse
 * directions are there because the section has no symmetry that would make them equal.
 */
export const stepLoadCases = [
  { id: 'tension', label: '引張', force: [620, 0, 0], moment: none },
  { id: 'bend-y', label: '曲げ Y', force: none, moment: [0, 6200, 0] },
  { id: 'bend-z', label: '曲げ Z', force: none, moment: [0, 0, 6200] },
  { id: 'shear-y', label: 'せん断 Y', force: [0, 620, 0], moment: none },
  { id: 'shear-z', label: 'せん断 Z', force: [0, 0, 620], moment: none },
] as const satisfies readonly LoadCase[];

/** The load in words: its name and what of it is not zero. */
export const loadText = ({ label, force, moment }: LoadCase) =>
  [
    label,
    ...[[force, 'N'] as const, [moment, 'N·mm'] as const].flatMap(([v, unit]) =>
      v.some((x) => x) ? [Math.hypot(...v).toFixed(0) + ' ' + unit] : [],
    ),
  ].join(' ');

/** The action the STEP solver is asked for: every case on the same face, on one stiffness matrix. */
export const casesAction = (id: string, face: readonly number[], cases: readonly LoadCase[]) =>
  casesOnFaces(id, [face], cases);
export const casesOnFaces = (
  id: string,
  faces: readonly (readonly number[])[],
  cases: readonly LoadCase[],
) => ({
  id,
  kind: 'cases' as const,
  faces,
  cases: cases.map(({ id, force, moment }) => ({ id, force, moment })),
});

/** What the solver answers for one case; the mesh and the STEP are common to all of them. */
interface CaseAnswer {
  id: string;
  applied: readonly number[];
  appliedMoment: readonly number[];
}

const cross = (a: readonly number[], b: readonly number[]) =>
  [0, 1, 2].map((i) => a[(i + 1) % 3]! * b[(i + 2) % 3]! - a[(i + 2) % 3]! * b[(i + 1) % 3]!);

/**
 * Whether the solver really applied this case: its force, and its moment moved from the world
 * origin back to the centroid. Each within 1e-6 of its own size, wherever the model stands. Where
 * one of them is none, the other one is its size, at an arm of 1 mm.
 */
export function appliedAsAsked(
  load: LoadCase,
  answer: Pick<CaseAnswer, 'applied' | 'appliedMoment'>,
  centroid: readonly number[],
) {
  const { applied, appliedMoment } = answer;
  if (![applied, appliedMoment, centroid].every((v) => v.length >= 3 && v.every(Number.isFinite)))
    return false;
  const arm = cross(centroid, load.force);
  const force = Math.hypot(...load.force);
  const moment = Math.hypot(...load.moment);
  // Far from the origin the arm is a difference of large numbers: allow what rounding leaves.
  const rounding = 1e-12 * force * Math.hypot(...centroid);
  return (
    Math.hypot(...load.force.map((v, i) => applied[i]! - v)) <= 1e-6 * (force || moment) &&
    Math.hypot(...load.moment.map((v, i) => appliedMoment[i]! - arm[i]! - v)) <=
      1e-6 * (moment || force) + rounding
  );
}

/** One row per case, in the order asked. An answer to other cases is refused, never matched up. */
export function caseRows<C extends CaseAnswer, R extends { cases: readonly C[] }>(
  row: R,
  cases: readonly LoadCase[],
): (Omit<R, 'cases'> & C)[] {
  const { cases: answers, ...common } = row;
  if (answers.length !== cases.length || cases.some((c, i) => answers[i]!.id !== c.id))
    throw Error('荷重条件ごとの解析応答が不正です');
  return answers.map((answer) => ({ ...common, ...answer }));
}
