import { expect, it } from 'vitest';
import { mr2ArmWingsForms } from './mecha-fixtures';
import { applyCadOperation } from './operations';
import { motionStateAt, motionDurationMs, type CadMotion } from './motions';
import { motionKeyCandidate } from './motion-key';
import { validateCad } from './validation';
const m: CadMotion = {
  id: 'original',
  name: 'Motion',
  startFormId: 'form-stand',
  steps: [{ formId: 'form-flight', durationMs: 2000, easing: 'linear' }],
};
const doc = applyCadOperation(mr2ArmWingsForms().assembly, { type: 'setMotions', motions: [m] });
it.each(['start', 'end'] as const)(
  'places a separate timing key at %s with unchanged assembly and total time',
  (hold) => {
    const { form, candidate } = motionKeyCandidate(doc, m.id, 500, 'key', 'test', {
      jointId: 'j-wing-l',
      hold,
    });
    const next = applyCadOperation(doc, { type: 'insertConfiguration', configuration: form });
    const saved = applyCadOperation(next, { type: 'setMotions', motions: [m, candidate] });
    expect(validateCad(saved)).toEqual([]);
    expect(saved.configurations!.slice(0, -1)).toEqual(doc.configurations);
    expect(doc.motions).toEqual([m]);
    expect(motionDurationMs(candidate)).toBe(2000);
    const value = (at: number) =>
      motionStateAt(saved, candidate, at)!.values.get('j-wing-l')!.angle;
    expect(value(500)).toBeCloseTo(((hold === 'start' ? 40 : 80) * Math.PI) / 180, 12);
    expect(value(hold === 'start' ? 250 : 1000)).toBeCloseTo(value(500)!, 12);
    expect(form.values['j-wing-r']).toBeUndefined();
    expect(motionStateAt(saved, m, 500)!.values.get('j-wing-l')!.angle).toBeCloseTo(
      (50 * Math.PI) / 180,
      12,
    );
  },
);
it('rejects endpoints, coupled followers, stale IDs and replacing the original', () => {
  for (const at of [-1, 0, 0.5, 2000, 2100])
    expect(() => motionKeyCandidate(doc, m.id, at, 'key', 'new')).toThrow();
  for (const jointId of ['missing', 'j-wing-r'])
    expect(() =>
      motionKeyCandidate(doc, m.id, 10, 'key', 'new', { jointId, hold: 'start' }),
    ).toThrow();
  expect(() => motionKeyCandidate(doc, m.id, 10, 'key', m.id)).toThrow();
});
