import {
  convergenceJudgement,
  simulationLimits,
  type SimulationDocument,
  type SimulationMeshSettings,
  type SimulationMetric,
  type SimulationRunCheckName,
  type SimulationStudy,
  type SimulationStudyKind,
} from './model';

/**
 * R3d-2b: the mesh settings of each convergence level (docs/cad/r3-analysis.md, 既知解のfixture):
 * level 0 is the document's, and each next level multiplies every size by 1/√2. The count is a
 * whole number from 1 to `simulationLimits.convergenceLevels`; anything else is a RangeError.
 */
export function convergenceLevelSettings(
  mesh: SimulationMeshSettings,
  levels: number,
): SimulationMeshSettings[] {
  if (!Number.isInteger(levels) || levels < 1 || levels > simulationLimits.convergenceLevels)
    throw new RangeError(`convergence levels must be 1–${simulationLimits.convergenceLevels}`);
  return Array.from({ length: levels }, (_, k) => {
    const f = Math.SQRT1_2 ** k;
    return {
      ...mesh,
      size: mesh.size * f,
      minSize: mesh.minSize * f,
      local: mesh.local.map((l) => ({ ...l, size: l.size * f })),
    };
  });
}

/** One check of a run, by name, with what it measured. */
export interface RunCheck {
  name: SimulationRunCheckName;
  pass: boolean;
  detail: string;
}

/** Every one of these must be present and pass for `verified` (状態の決め方). */
export const runCheckNames: readonly RunCheck['name'][] = Object.freeze([
  'mapping',
  'load',
  'quality',
  'solver',
  'equilibrium',
]);
/** R3g: the checks each kind of study needs for `verified`. */
export const studyCheckNames: Readonly<Record<SimulationStudyKind, readonly RunCheck['name'][]>> =
  Object.freeze({
    'linear-static': runCheckNames,
    modal: Object.freeze(['mapping', 'mass', 'quality', 'solver', 'orthogonality'] as const),
    thermal: runCheckNames,
    aero: Object.freeze(['surface', 'solver'] as const),
    crash: Object.freeze([
      'mapping',
      'quality',
      'energy-balance',
      'hourglass-energy',
      'mass-scaling',
    ] as const),
    // VS11d: the static run's five, `equilibrium` being the energy balance over the run.
    'transient-thermal': runCheckNames,
    seal: Object.freeze(['mapping', 'seal'] as const),
    shower: Object.freeze(['mapping', 'seal', 'shower'] as const),
  });

export type RunStatus = 'verified' | 'reference' | 'failed';

export interface StudyStatusInput {
  study: Pick<SimulationStudy, 'convergence'> & { kind?: SimulationStudyKind };
  /**
   * A failure that leaves no result (mapping ambiguous or missing, rigid-body mode, meshing or
   * preparation failure): the run is `failed` whatever else.
   */
  failure?: string;
  /** The finest level's checks. */
  checks: RunCheck[];
  /** The metrics of each level that was solved, coarse first. */
  levels: Partial<Record<SimulationMetric, number>>[];
  /** #395: the stress peak of each solved level, where it was measured (`peakNotes`). */
  peaks?: (PeakSample | undefined)[];
  /** #395, judgement 2: why a further level was not solved (the size limit), in words. */
  unsolved?: string;
  /**
   * #447: the run was solved in a way whose levels carry no stress peak (a shell, or bonded
   * bodies). Judgement 2 holds it under its own reason, apart from a stress that did not settle.
   */
  unsupported?: UnsupportedJudgement;
}
/** The ways of solving that judgement 2 cannot check yet (#447). */
export type UnsupportedJudgement = 'shell' | 'bonded';
/** The reason's code: the analysis method is not supported, which says nothing of the stress. */
export const unsupportedJudgementCode = 'judgement-unsupported';
export const isUnsupportedJudgementReason = (reason: string) =>
  reason === unsupportedJudgementCode || reason.startsWith(`${unsupportedJudgementCode}: `);
/**
 * #447: the way a static study of judgement 2 will be solved, when that way cannot be checked by
 * the judgement yet (its levels carry no stress peak). `shell`: whether it is solved as a shell.
 */
export function unsupportedJudgement(
  doc: Pick<SimulationDocument, 'bodies' | 'bonds' | 'spotWelds'>,
  study: Pick<SimulationStudy, 'convergence'> & { kind?: SimulationStudyKind },
  shell: boolean,
): UnsupportedJudgement | undefined {
  if ((study.kind ?? 'linear-static') !== 'linear-static' || convergenceJudgement(study) !== 2)
    return undefined;
  if (doc.bodies?.length || doc.bonds?.length || doc.spotWelds?.length) return 'bonded';
  return shell ? 'shell' : undefined;
}

const unsupportedWords: Record<UnsupportedJudgement, string> = {
  shell: 'a shell analysis',
  bonded: 'an analysis of bonded bodies',
};

/** #395: the highest stress of one level: where, the size of its element, and the nearest sharp edge. */
export interface PeakSample {
  at: readonly [number, number, number];
  sizeMm: number;
  /** The nearest sharp re-entrant edge of the shape, when one was looked for and found. */
  edge?: { angleDeg: number; distanceMm: number };
}
/**
 * The peak a kept level's `trace` holds (`[x, y, z, element size, …]`), for judging a run record
 * again by the same rule as the run. Without a trace the peak is unknown.
 */
export const tracePeak = (trace: readonly number[] | undefined): PeakSample | undefined =>
  trace && trace.length >= 4
    ? { at: [trace[0]!, trace[1]!, trace[2]!], sizeMm: trace[3]! }
    : undefined;
export type PeakStep = 'refined' | 'stalled' | 'moved';
/**
 * What a level did to the mesh at the peak of the one before: `moved` when the peak went further
 * than its own element size (two places were measured), `stalled` when its element did not get
 * smaller (one local mesh was compared with itself), otherwise `refined`.
 */
export function peakStep(before: PeakSample, after: PeakSample): PeakStep {
  const drift = Math.hypot(...after.at.map((x, k) => x - before.at[k]!));
  if (drift > before.sizeMm) return 'moved';
  if (!(after.sizeMm < before.sizeMm * (1 - 1e-8))) return 'stalled';
  return 'refined';
}
/**
 * Reason codes that say how the mesh at the stress peak limits a result. The first three mean
 * the two finest levels did not compare a refined mesh at one place: judgement 2 holds the result
 * on them; under judgement 1 they stay beside a verified result as the limit of that judgement.
 * `peak-at-sharp-edge` is a note under both: the stress is not left out of the result.
 */
export const unrefinedPeakReasons = ['peak-not-refined', 'peak-moved', 'peak-unknown'] as const;
export const isUnrefinedPeakReason = (reason: string) =>
  unrefinedPeakReasons.some((code) => reason === code || reason.startsWith(`${code}: `));
/** A level the study asked for was not solved (judgement 2 keeps the earlier ones, held). */
export const isUnsolvedLevelReason = (reason: string) => reason.startsWith('mesh-too-large');
/** The notes of the last two levels' peaks, coarse first; none with fewer than two. */
export function peakNotes(peaks: readonly (PeakSample | undefined)[]): string[] {
  if (peaks.length < 2) return [];
  const [a, b] = peaks.slice(-2);
  if (!a || !b) return ['peak-unknown: the stress peak was not located on the last two levels'];
  const notes: string[] = [];
  const mm = (v: number) => v.toFixed(2);
  const step = peakStep(a, b);
  if (step === 'stalled')
    notes.push(
      `peak-not-refined: element size at the stress peak ${mm(a.sizeMm)} → ${mm(b.sizeMm)} mm`,
    );
  if (step === 'moved')
    notes.push(
      `peak-moved: the stress peak moved ${mm(
        Math.hypot(...b.at.map((x, k) => x - a.at[k]!)),
      )} mm (element size ${mm(a.sizeMm)} mm)`,
    );
  if (b.edge && b.edge.distanceMm <= b.sizeMm)
    notes.push(
      `peak-at-sharp-edge: ${mm(b.edge.distanceMm)} mm from a ${b.edge.angleDeg.toFixed(0)}° re-entrant edge (element size ${mm(b.sizeMm)} mm)`,
    );
  return notes;
}

export interface StudyStatus {
  status: RunStatus;
  reasons: string[];
  /** Per metric, the relative change between the last two levels. */
  changes: Partial<Record<SimulationMetric, number>>;
  /** #395: what the peaks of the last two levels say (`peakNotes`), under either judgement. */
  notes?: string[];
}

/**
 * The state of a study's result (状態の決め方): `failed` without a result; `verified` when every
 * check of `runCheckNames` is present and passes and, over at least two of the study's levels, each
 * metric changed by at most the tolerance between the last two; otherwise `reference` with the reasons, shown marked and never used by R4.
 */
export function studyStatus(input: StudyStatusInput): StudyStatus {
  if (input.failure) return { status: 'failed', reasons: [input.failure], changes: {} };
  const reasons: string[] = [];
  for (const c of input.checks) if (!c.pass) reasons.push(`${c.name}: ${c.detail}`);
  for (const name of studyCheckNames[input.study.kind ?? 'linear-static'])
    if (!input.checks.some((c) => c.name === name)) reasons.push(`${name}: not checked`);
  const { levels, metrics, tolerance } = input.study.convergence;
  const changes: StudyStatus['changes'] = {};
  // VS4a: a wind tunnel's coefficients are for reference in V1, whatever the checks.
  if (input.study.kind === 'aero') reasons.push('aero: wind-tunnel results are for reference');
  // VS7b: so are a crash test's measures in V2.
  if (input.study.kind === 'crash') reasons.push('crash: crash-test results are for reference');
  // VS9: a seal's leaks are candidate places, not amounts (VS-U5).
  if (input.study.kind === 'seal') reasons.push('seal: leaks are candidate places, for reference');
  // VS10: the shower's particles find paths, not amounts.
  if (input.study.kind === 'shower')
    reasons.push('shower: water paths are candidate places, for reference');
  if (input.levels.length < levels)
    reasons.push(`convergence: ${input.levels.length} of ${levels} levels solved`);
  // One level cannot show mesh convergence, even when the study asks for only one.
  if (input.levels.length < 2) reasons.push('convergence: not confirmed with fewer than 2 levels');
  else {
    const [before, last] = input.levels.slice(-2) as [
      StudyStatusInput['levels'][number],
      StudyStatusInput['levels'][number],
    ];
    for (const m of metrics) {
      const a = before[m],
        b = last[m];
      if (a === undefined || b === undefined || !Number.isFinite(a) || !Number.isFinite(b)) {
        reasons.push(`convergence: ${m} not measured on the last two levels`);
        continue;
      }
      const change = convergenceChange(a, b);
      changes[m] = change;
      if (!(change <= tolerance))
        reasons.push(
          `convergence: ${m} changed ${(change * 100).toFixed(2)}% (limit ${tolerance * 100}%)`,
        );
    }
  }
  // #395: judgement 2 also needs the stress peak refined in place between the last two levels,
  // for a study whose convergence reads a stress. Judgement 1 keeps the notes beside the result.
  const strict = convergenceJudgement(input.study) === 2;
  const stress = metrics.some((m) => peakMetrics.includes(m));
  const unsupported = strict && stress ? input.unsupported : undefined;
  const notes = unsupported
    ? []
    : input.peaks && stress
      ? peakNotes(input.peaks)
      : strict && stress && input.levels.length >= 2
        ? peakNotes([undefined, undefined])
        : [];
  if (strict) {
    // #447: said apart from an unsettled stress, and never judged by version 1 instead.
    if (unsupported)
      reasons.push(
        `${unsupportedJudgementCode}: judgement 2 cannot check the stress peak of ${unsupportedWords[unsupported]} yet; this is not a stress that failed to converge`,
      );
    if (input.unsolved) reasons.push(input.unsolved);
    reasons.push(...notes.filter(isUnrefinedPeakReason));
  }
  return {
    status: reasons.length ? 'reference' : 'verified',
    reasons,
    changes,
    ...(notes.length ? { notes } : {}),
  };
}
/** The metrics whose value is the stress at the peak. */
const peakMetrics: readonly SimulationMetric[] = ['max-von-mises'];

/** The relative change of a metric between two mesh levels, as the convergence check reads it. */
export function convergenceChange(a: number, b: number): number {
  return a === b ? 0 : Math.abs(b - a) / Math.max(Math.abs(a), Math.abs(b));
}
