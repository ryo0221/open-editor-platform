import type { evaluate } from './independent';
import { safetyText } from './result-inspection';
import type { StudyFrame } from './result-workspace';
import type { ResultSource } from './results';

export type Assessment = Omit<
  ReturnType<typeof evaluate>,
  'comparisons' | 'balanced' | 'balanceError'
>;

/** One assessed result as the shared 3D view shows it: its field, peaks, safety and holds. */
export function studyFrame(
  title: string,
  source: ResultSource | undefined,
  assessment: Assessment | undefined,
  { sensitivity = false, series }: { sensitivity?: boolean; series?: string },
): StudyFrame | undefined {
  const level = assessment?.levels.at(-1);
  const audit = level?.boundaryAudit;
  if (
    !assessment ||
    assessment.display.provenance !== 'solver' ||
    !source ||
    !audit?.principalPoint ||
    !audit.displacementPoint ||
    !level?.trace ||
    !audit.referenceHash
  )
    return;
  const conditions: StudyFrame['conditions'] = [];
  if (!assessment.supportOverride && !assessment.joint) {
    for (const item of [...assessment.loads, ...assessment.constraints]) {
      if (item.kind !== 'force' && item.kind !== 'fixed') continue;
      for (const target of item.targets) {
        if (target.kind !== 'face') continue;
        conditions.push({
          label: item.kind === 'force' ? '荷重' : '固定',
          at: target.ref.hint.centroid,
          body: target.body ?? assessment.source.bodyId,
          face: JSON.stringify(target.ref.name),
          vector: item.kind === 'force' ? item.force : undefined,
        });
      }
    }
  }
  const synthetic = /synthetic|合成/i.test(assessment.values.source);
  const checks = [assessment.yield, assessment.brittle];
  const held = assessment.holds.length > 0;
  return {
    conditions,
    mass:
      !assessment.joint && audit.volume != null && assessment.material?.density
        ? audit.volume * assessment.material.density * 1e6
        : undefined,
    title,
    details:
      '最大移動 ' +
      audit.deviation.toPrecision(5) +
      ' mm · メッシュ ' +
      audit.referenceHash.slice(0, 12),
    series,
    syntheticStrength: synthetic,
    source,
    mesh: audit.referenceHash,
    safety: checks.map((check) => safetyText(check, held || synthetic)),
    hold: assessment.holds,
    factors: checks.map((c) =>
      !held && !synthetic && ['指定基準内', '指定基準未達'].includes(c.result)
        ? (c.factor ?? undefined)
        : undefined,
    ),
    sensitivity,
    heldModes: [
      ...(assessment.yield.result === '判定保留' ? ['降伏'] : []),
      ...(assessment.brittle.result === '判定保留' ? ['脆性引張'] : []),
    ],
    force: level.metrics['reaction-force']!,
    error: sensitivity ? (assessment.boundary?.relative.displacement ?? undefined) : undefined,
    tolerance: assessment.boundary?.tolerance,
    peaks: {
      'von-mises': { at: level.trace.slice(0, 3), value: level.metrics['max-von-mises']! },
      'principal-1': { at: audit.principalPoint, value: level.trace[4]! },
      displacement: { at: audit.displacementPoint, value: level.metrics['max-displacement']! },
    },
  };
}
