import { EditorSession } from '@editor-platform/editor-core';
import { describe, it, expect } from 'vitest';
import { reviewConfigurations } from './configuration-review';
import { mr2ArmWingsForms } from './mecha-fixtures';
import { cadContentHash } from './operations';
import { cadEditorCommand } from './commands';
import { assertCad } from './validation';

function fixture() {
  const { assembly } = mr2ArmWingsForms();
  const incoming = {
    ...assembly.configurations![0],
    values: { 'j-elbow': { angle: { literalRad: 0.2 } } },
  };
  return { assembly, input: { joints: assembly.joints, configurations: [incoming] } };
}
describe('partial configuration review', () => {
  it('keeps unmatched joints, never renames in place, reopens and reverses one explicit insertion', () => {
    const { assembly, input } = fixture();
    const original = structuredClone(assembly);
    const rows = reviewConfigurations(assembly, JSON.stringify(input));
    expect(rows).toHaveLength(2);
    expect(rows[1].incoming).toBeUndefined();
    expect(rows[0].changes).toEqual(['j-elbow']);
    expect(rows[0].inherited).toContain('j-wing-l');
    const candidate = rows[0].candidate!;
    expect(candidate.values['j-wing-l']).toEqual(assembly.configurations![0].values['j-wing-l']);
    const session = new EditorSession(assembly);
    const op = {
      type: 'insertConfiguration' as const,
      configuration: { ...candidate, id: 'copy' },
    };
    const expectedHash = cadContentHash(assembly);
    expect(() =>
      session.execute(cadEditorCommand(op, { expectedHash, canEdit: () => false })),
    ).toThrow('permission-denied');
    session.execute(cadEditorCommand(op, { expectedHash, canEdit: () => true }));
    const reopened = JSON.parse(JSON.stringify(session.content));
    assertCad(reopened);
    expect(reopened.configurations![2]).toEqual(op.configuration);
    expect(reopened.joints).toEqual(original.joints);
    expect(reopened.configurations!.slice(0, 2)).toEqual(original.configurations);
    session.undo();
    expect(session.content).toEqual(original);
    session.redo();
    expect(session.content).toEqual(reopened);
    expect(assembly).toEqual(original);
  });
  it('rejects malformed input and suppresses unavailable or mismatched joints', () => {
    const { assembly, input } = fixture();
    for (const json of [
      '{',
      '{"__proto__":{}}',
      JSON.stringify({
        ...input,
        configurations: [...input.configurations, ...input.configurations],
      }),
    ]) {
      expect(() => reviewConfigurations(assembly, json)).toThrow();
    }
    for (const joints of [[], [{ id: 'j-elbow', type: 'planar' }]]) {
      const row = reviewConfigurations(assembly, JSON.stringify({ ...input, joints }))[0];
      expect(row.reason).toBeTruthy();
      expect(row.candidate).toBeUndefined();
    }
  });
});
