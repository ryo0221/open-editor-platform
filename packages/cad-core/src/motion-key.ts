import {
  cadConfigurationLimits,
  configurationLimitViolations,
  currentConfigurationValues,
  movingJoints,
} from './configurations';
import { cadMotionLimits, motionStateAt, type CadMotion } from './motions';
import type { CadDocument } from './model';

export type JointTimingKey = { jointId: string; hold: 'start' | 'end' };

/** Split a saved step in a separate candidate. Durations, mount switches and camera times
 * are absolute constraints. Each new half uses the original easing independently. */
export function motionKeyCandidate(
  doc: CadDocument,
  motionId: string,
  atMs: number,
  formId: string,
  candidateId: string,
  key?: JointTimingKey,
) {
  const m = doc.motions?.find((x) => x.id === motionId);
  if (
    !m ||
    !Number.isSafeInteger(atMs) ||
    atMs <= 0 ||
    !formId ||
    !candidateId ||
    formId === candidateId ||
    doc.configurations?.some((f) => f.id === formId) ||
    doc.motions!.some((x) => x.id === candidateId)
  )
    throw Error('motion-key-invalid');
  if (
    m.steps.length >= cadMotionLimits.steps ||
    doc.motions!.length >= cadMotionLimits.motions ||
    (doc.configurations?.length ?? 0) >= cadConfigurationLimits.configurations
  )
    throw Error('motion-key-capacity');
  const state = motionStateAt(doc, m, atMs);
  if (!state) throw Error('motion-key-stale');
  const i = state.segment.step;
  const begin = m.steps.slice(0, i).reduce((n, s) => n + s.durationMs, 0);
  const step = m.steps[i]!;
  const before = atMs - begin,
    after = step.durationMs - before;
  if (before < cadMotionLimits.minStepMs || after < cadMotionLimits.minStepMs)
    throw Error('motion-key-boundary');
  if (key) {
    if (
      !movingJoints(doc).some((j) => j.id === key.jointId) ||
      !['start', 'end'].includes(key.hold)
    )
      throw Error('motion-key-joint');
    const endpoint = motionStateAt(doc, m, key.hold === 'start' ? begin : begin + step.durationMs);
    const value = endpoint?.values.get(key.jointId);
    if (!value) throw Error('motion-key-joint');
    state.values.set(key.jointId, value);
  }
  const values = currentConfigurationValues(doc, state.values);
  if (configurationLimitViolations(doc, values).length) throw Error('motion-key-limit');
  const form = {
    id: formId,
    name: 'Key ' + atMs + ' ms',
    values,
    ...(state.mounts ? { mounts: { ...state.mounts } } : {}),
  };
  const candidate: CadMotion = {
    ...structuredClone(m),
    id: candidateId,
    name: 'Candidate ' + atMs + ' ms',
  };
  candidate.steps.splice(
    i,
    1,
    { ...step, formId, durationMs: before },
    { ...step, durationMs: after },
  );
  return { form, candidate };
}
