import {
  runCheckNames,
  simulationInputHash,
  type SimulationDocument,
  type SimulationStaticStudy,
} from '@editor-platform/simulation-core';
import { assess, compareBoundaries, trend, type Strength } from './assessment';
import type { StudyRun } from './run';

export interface Allowables {
  yieldMPa: number;
  tensileMPa: number;
  required: number;
  source: string;
  conditions: string;
  applicable: boolean;
}
export function independentInputs(doc: SimulationDocument, id: string) {
  const copy = structuredClone(doc);
  const study = copy.studies.find((s) => s.id === id);
  if (
    study?.kind !== 'linear-static' ||
    study.idealisation === 'shell' ||
    study.fatigue ||
    study.test
  )
    throw Error('線形静解析が必要です');
  study.convergence.levels = Math.max(3, study.convergence.levels);
  study.convergence.tolerance = Math.min(0.02, study.convergence.tolerance);
  study.convergence.metrics = Array.from(
    new Set([...study.convergence.metrics, 'max-von-mises' as const, 'max-displacement' as const]),
  );
  return copy;
}
function evaluate(
  doc: SimulationDocument,
  study: SimulationStaticStudy,
  run: StudyRun,
  values: Allowables,
  reference?: StudyRun,
) {
  const input = independentInputs(doc, study.id);
  const settings = input.studies.find((s) => s.id === study.id)!.convergence;
  const { levels } = run;
  const material = doc.materials.find((m) => m.id === doc.materialId);
  const last = levels.at(-1);
  const previous = levels.at(-2);
  const changes = (['max-von-mises', 'principal', 'max-displacement'] as const).map((k) => {
    const a = k === 'principal' ? previous?.trace?.[4] : previous?.metrics[k];
    const b = k === 'principal' ? last?.trace?.[4] : last?.metrics[k];
    if (a == null || b == null || !Number.isFinite(a) || !Number.isFinite(b)) return null;
    return a === b ? 0 : Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b));
  });
  const holds: string[] = [];
  if (
    run.studyId !== study.id ||
    run.failure ||
    run.status.status !== 'verified' ||
    levels.length !== settings.levels ||
    levels.some(
      (l, i) =>
        !l.trace ||
        !l.boundaryAudit ||
        runCheckNames.some((name) => !l.checks.some((c) => c.name === name)) ||
        l.checks.some((c) => !c.pass) ||
        (i > 0 && l.elements <= levels[i - 1]!.elements),
    )
  )
    holds.push('解析・メッシュ品質・細分化を確認できません');
  if (!material || doc.bodies?.length) holds.push('単一材料の単一立体を選択してください');
  const boundary = compareBoundaries(reference ? [reference, run] : [run], settings.tolerance).at(
    -1,
  )!;
  const ref = reference?.levels.at(-1);
  const paired =
    !!reference &&
    reference.studyId === run.studyId &&
    reference.levels.length === levels.length &&
    levels.every(
      (l, i) =>
        !!l.boundaryAudit?.originalMesh &&
        l.boundaryAudit.originalMesh === reference.levels[i]?.boundaryAudit?.referenceHash &&
        l.boundaryAudit.limit === last?.boundaryAudit?.limit &&
        l.boundaryAudit.deviation > 0 &&
        l.boundaryAudit.deviation <= l.boundaryAudit.limit,
    );
  if (reference || levels.some((l) => l.boundaryAudit?.deviation)) {
    if (!paired) holds.push('同一の基準メッシュが必要です');
    if (Object.values(boundary.withinTolerance).some((x) => x !== true))
      holds.push('境界誤差超過または比較不能');
  }
  const growth = trend(levels);
  if (growth.suspect || growth.unresolved) holds.push('ピーク未確定');
  if (
    changes.some((x) => x === null || x > settings.tolerance) ||
    (!boundary.principalReady && boundary.principalDeltaMPa === null)
  )
    holds.push('応力または変位が未収束');
  const calculate = (mode: Strength['mode'], strength: number) =>
    assess(
      { ...values, mode, strength, unit: 'MPa', widthMm: 0, halfCrackMm: 0, depthMm: 0, forceN: 0 },
      last?.metrics['max-von-mises'] ?? NaN,
      last?.trace?.[4] ?? NaN,
      last?.trace?.[5] ?? NaN,
      !holds.length,
    );
  return {
    boundary:
      reference || run.boundaryTrials
        ? {
            relative: boundary.relativeToReference,
            pass: boundary.withinTolerance,
            peakShiftMm: boundary.peakShiftMm,
            principalShiftMm:
              boundary.principalDeltaMPa !== null &&
              ref?.boundaryAudit?.principalPoint &&
              last?.boundaryAudit?.principalPoint
                ? Math.hypot(
                    ...last.boundaryAudit.principalPoint.map(
                      (x, i) => x - ref.boundaryAudit!.principalPoint![i]!,
                    ),
                  )
                : null,
            delta: [
              boundary.stressDeltaMPa,
              boundary.principalDeltaMPa,
              boundary.displacementDeltaMm,
            ],
            volumeDeltaMm3: levels.map(
              (l, i) =>
                l.boundaryAudit!.volume - (reference ?? run).levels[i]!.boundaryAudit!.volume,
            ),
          }
        : undefined,
    input: simulationInputHash(doc),
    source: doc.source,
    preparation: doc.preparation,
    overrides: doc.overrides,
    material,
    study,
    mesh: doc.mesh,
    settings,
    loads: doc.loads.filter((l) => study.loadIds.includes(l.id)),
    constraints: doc.constraints.filter((l) => study.constraintIds.includes(l.id)),
    values,
    levels,
    changes,
    growth,
    holds,
    builds: run.builds,
    status: run.status,
    failure: run.failure,
    mapping: run.mapping,
    yield: calculate('yield', values.yieldMPa),
    brittle: calculate('brittle', values.tensileMPa),
  };
}

export function independentAssessment(
  doc: SimulationDocument,
  study: SimulationStaticStudy,
  run: StudyRun,
  values: Allowables,
) {
  const base = evaluate(doc, study, run, values);
  const comparisons = run.boundaryTrials?.map(({ limit, run: trial, error }) => {
    if (!trial || error) return { limit, error: error ?? '解析失敗' };
    if (
      base.holds.length ||
      trial.levels.length !== run.levels.length ||
      trial.levels.some(
        (l, i) =>
          l.boundaryAudit?.limit !== limit ||
          !l.boundaryAudit.originalMesh ||
          l.boundaryAudit.originalMesh !== run.levels[i]?.boundaryAudit?.referenceHash,
      )
    )
      return { limit, error: '基準解が未確定またはメッシュ不一致', levels: trial.levels };
    return { limit, assessment: evaluate(doc, study, trial, values, run) };
  });
  return { ...base, comparisons };
}
