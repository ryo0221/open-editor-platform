import { describe, expect, it } from 'vitest';
import { canonicalJson, clone } from '@editor-platform/artifact-core';
import { check as checkV2 } from '../../fixtures/owd-2b837f5/src/check.mjs';
import { fixture, owdCheck, owdFixtures, sampleDefinition } from './fixtures';
import { formatTwoSample as formatTwo } from './format2-sample';
import {
  applyWorkflowDefinitionIntents as apply,
  isOwdDefinition,
  owdDefinitionProblem,
  readOwdDefinition,
  structureDiagnostics,
  workflowDefinitionDiagnostics,
  type OwdDefinition,
} from './index';

const owdCheckV2 = (d: unknown) => checkV2(clone(d));
const acceptance = (d: OwdDefinition, id: string) => d.acceptance.find((a) => a.id === id)!;

describe('OWD format 2 (#164)', () => {
  it('opens a format 2 definition that passes the OWD check, with no structure problems', () => {
    const d = formatTwo();
    expect(owdCheckV2(d)).toEqual([]);
    expect(readOwdDefinition(d)).toBe(d);
    expect(structureDiagnostics(d)).toEqual([]);
    expect(workflowDefinitionDiagnostics(d, owdCheckV2)).toEqual([]);
  });

  it('keeps every format 2 field through an edit of something else (round trip)', () => {
    const d = formatTwo();
    const next = apply(d, [
      { type: 'set-definition', fields: { title: '別の題' } },
      { type: 'set-fields', kind: 'phase', id: 'make', fields: { purpose: '下書きを作る' } },
    ]);
    for (const key of ['format', 'roles', 'acceptance', 'separations'])
      expect(canonicalJson(next[key])).toBe(canonicalJson(d[key]));
    expect(owdCheckV2(next)).toEqual([]);
  });

  it('follows an acceptance or role ID change into separations and performers', () => {
    const d = apply(formatTwo(), [
      { type: 'rename-id', kind: 'acceptance', id: 'decide.legal', to: 'decide.legal-ok' },
      { type: 'rename-id', kind: 'role', id: 'maker', to: 'author' },
    ]);
    expect((d.separations as { conditions: string[] }[])[0].conditions).toEqual([
      'decide.finance',
      'decide.legal-ok',
    ]);
    expect(acceptance(d, 'make.done').performers).toEqual({ roles: ['author'] });
    expect(owdCheckV2(d)).toEqual([]);
  });

  it('never weakens a separation of duties by a delete', () => {
    for (const cascade of [false, true])
      expect(() =>
        apply(formatTwo(), [{ type: 'delete', kind: 'acceptance', id: 'decide.finance', cascade }]),
      ).toThrow(/condition of separation decide.independent/);
    // A condition no separation names deletes as before.
    const d = apply(formatTwo(), [
      { type: 'delete', kind: 'acceptance', id: 'make.verified', cascade: true },
    ]);
    expect(d.acceptance.some((a) => a.id === 'make.verified')).toBe(false);
    expect(d.separations).toEqual(formatTwo().separations);
  });

  it('keeps separation IDs in the element namespace', () => {
    for (const intent of [
      { type: 'rename-id', kind: 'phase', id: 'make', to: 'decide.independent' },
      { type: 'add', kind: 'deliverable', id: 'decide.not-maker' },
    ] as const)
      expect(() => apply(formatTwo(), [intent])).toThrow(/already used/);
    // Item kinds, rules and roles have their own namespaces.
    expect(() =>
      apply(formatTwo(), [
        { type: 'add', kind: 'role', id: 'decide.independent', fields: { name: 'x' } },
      ]),
    ).not.toThrow();
    const dup = formatTwo();
    (dup.separations as { id: string }[])[1].id = 'make';
    expect(structureDiagnostics(dup)).toMatchObject([
      { code: 'duplicate-id', path: ['separations', 1, 'id'], blocking: true },
    ]);
    expect(
      owdCheckV2(dup).some((m) => m.includes('職務分離の id が違うか重なっている: make')),
    ).toBe(true);
  });

  it('follows a deliverable or item ID change into a phase per, and refuses deleting them', () => {
    const d = formatTwo();
    d.items = [{ id: 'part', name: '部分', idForm: 'P-{nn}' }];
    d.deliverables[0].outline = [{ heading: '本文', describe: '内容', item: 'part' }];
    d.phases[1].per = { item: 'part', from: 'draft' };
    const renamed = apply(d, [
      { type: 'rename-id', kind: 'deliverable', id: 'draft', to: 'draft-doc' },
      { type: 'rename-id', kind: 'item', id: 'part', to: 'piece' },
    ]);
    expect(renamed.phases[1].per).toEqual({ item: 'piece', from: 'draft-doc' });
    // per is the work-unit contract: deleting what it repeats over is refused, also with cascade.
    for (const [kind, id] of [
      ['item', 'part'],
      ['deliverable', 'draft'],
    ] as const)
      for (const cascade of [false, true])
        expect(() => apply(d, [{ type: 'delete', kind, id, cascade }])).toThrow(
          /repeated over by phase decide \(per\)/,
        );
    // The same holds for a format 1 definition (OWD reads per in both formats).
    const one = { ...clone(d), format: 1 } as OwdDefinition;
    expect(() => apply(one, [{ type: 'delete', kind: 'item', id: 'part', cascade: true }])).toThrow(
      /per/,
    );
    expect(
      apply(one, [{ type: 'rename-id', kind: 'item', id: 'part', to: 'piece' }]).phases[1].per,
    ).toEqual({ item: 'piece', from: 'draft' });
  });

  it('refuses a kind or field change that makes a condition disagree with its kind', () => {
    const set = (id: string, fields: Record<string, unknown>) =>
      apply(formatTwo(), [{ type: 'set-fields', kind: 'acceptance', id, fields } as never]);
    // approvers stay only on confirmation/approval, performers only on completion.
    expect(() => set('decide.finance', { kind: 'verification', checkedBy: 'AI' })).toThrow(
      /approvers belong to confirmation or approval/,
    );
    expect(() => set('make.done', { kind: 'confirmation' })).toThrow(
      /performers belong to completion/,
    );
    expect(() => set('decide.checked', { performers: { roles: ['maker'] } })).toThrow(
      /performers belong to completion/,
    );
    // The checker follows the kind, also when the flow view's inspector changes it alone.
    expect(() => set('make.verified', { checkedBy: '人' })).toThrow(/checked by AI/);
    // A condition a separation names stays a confirmation or approval.
    expect(() => set('decide.legal', { kind: 'completion', approvers: null })).toThrow(
      /separation decide.independent needs confirmation or approval/,
    );
    // Explicitly removing the stray field in the same edit is allowed.
    const d = set('make.done', { kind: 'confirmation', performers: null });
    expect(acceptance(d, 'make.done')).not.toHaveProperty('performers');
    expect(owdCheckV2(d)).toEqual(['役割 maker: どの達成条件でも使われていない']);
  });

  it('opens a draft that already disagrees and lets the stray field be removed', () => {
    const d = formatTwo();
    acceptance(d, 'make.verified').approvers = { roles: ['owner'] };
    expect(isOwdDefinition(d)).toBe(true);
    expect(structureDiagnostics(d)).toMatchObject([
      { code: 'kind-field', target: { kind: 'acceptance', id: 'make.verified' } },
    ]);
    // Other edits still work; the problem stays until it is fixed.
    const titled = apply(d, [{ type: 'set-definition', fields: { title: '別' } }]);
    expect(acceptance(titled, 'make.verified').approvers).toEqual({ roles: ['owner'] });
    const fixed = apply(d, [
      { type: 'set-fields', kind: 'acceptance', id: 'make.verified', fields: { approvers: null } },
    ]);
    expect(structureDiagnostics(fixed)).toEqual([]);
  });

  it('does not guard deletes with separations in a format 1 draft', () => {
    const d = sampleDefinition();
    const id = d.acceptance[0].id;
    d.separations = [{ id: 'x', type: 'not-performer', conditions: [id] }];
    const next = apply(d, [{ type: 'delete', kind: 'acceptance', id, cascade: true }]);
    expect(next.acceptance.some((a) => a.id === id)).toBe(false);
    expect(next.separations).toEqual(d.separations);
  });

  it('leaves format 2 only fields of a format 1 draft untouched by role edits', () => {
    const d = sampleDefinition();
    d.roles = [{ id: 'opaque-role', name: 'x' }];
    d.acceptance[0].performers = { roles: ['opaque-role'] };
    const renamed = apply(d, [
      { type: 'rename-id', kind: 'role', id: 'opaque-role', to: 'other-role' },
    ]);
    expect(renamed.acceptance[0].performers).toEqual({ roles: ['opaque-role'] });
    const deleted = apply(d, [{ type: 'delete', kind: 'role', id: 'opaque-role' }]);
    expect(deleted.acceptance[0].performers).toEqual({ roles: ['opaque-role'] });
  });

  it('keeps, edits and checks the phase work place (OWD #47)', () => {
    const d = formatTwo();
    expect(d.phases.map((p) => p.work)).toEqual(['host', 'external']);
    // Kept through other edits, changed and cleared (unclassified) through set-fields.
    expect(apply(d, [{ type: 'set-definition', fields: { title: '別' } }]).phases[1].work).toBe(
      'external',
    );
    const set = (work: string | null) =>
      apply(d, [{ type: 'set-fields', kind: 'phase', id: 'make', fields: { work } }]);
    expect(set('external').phases[0].work).toBe('external');
    expect(set(null).phases[0]).not.toHaveProperty('work');
    expect(owdCheckV2(set(null))).toEqual([]);
    // An unknown value opens and the OWD check reports it; a non-string does not open.
    const odd = formatTwo();
    odd.phases[0].work = 'remote';
    expect(isOwdDefinition(odd)).toBe(true);
    expect(owdCheckV2(odd).join('\n')).toMatch(/work/);
    odd.phases[0].work = 3;
    expect(owdDefinitionProblem(odd)).toMatch(/phases\[0\]\.work/);
    // Format 1 cannot set it, and the OWD check reports one written there.
    const one = sampleDefinition();
    expect(() =>
      apply(one, [
        { type: 'set-fields', kind: 'phase', id: one.phases[0].id, fields: { work: 'host' } },
      ]),
    ).toThrow(/work cannot be set here/);
    one.phases[0].work = 'host';
    expect(owdCheckV2(one).join('\n')).toMatch(/work は format 2 の欄/);
  });

  it('removes a deleted role from performers with cascade, as from approvers', () => {
    expect(() => apply(formatTwo(), [{ type: 'delete', kind: 'role', id: 'maker' }])).toThrow(
      /is used by acceptance make.done/,
    );
    const d = apply(formatTwo(), [{ type: 'delete', kind: 'role', id: 'maker', cascade: true }]);
    expect(acceptance(d, 'make.done').performers).toEqual({ roles: [] });
  });

  it('edits kind and performers, and seeds a new condition with a kind', () => {
    const d = apply(formatTwo(), [
      {
        type: 'set-fields',
        kind: 'acceptance',
        id: 'decide.checked',
        fields: { kind: 'approval' },
      },
      {
        type: 'set-fields',
        kind: 'acceptance',
        id: 'make.done',
        fields: { performers: { roles: ['maker', 'owner'] } },
      },
      { type: 'add', kind: 'acceptance', id: 'decide.more', fields: { target: 'decision' } },
    ]);
    expect(acceptance(d, 'decide.checked').kind).toBe('approval');
    expect(acceptance(d, 'make.done').performers).toEqual({ roles: ['maker', 'owner'] });
    expect(acceptance(d, 'decide.more')).toMatchObject({ kind: 'confirmation', checkedBy: '人' });
  });

  it('opens a broken format 2 definition and reports it, rather than refusing it', () => {
    const d = formatTwo();
    acceptance(d, 'make.done').kind = 'review' as never;
    expect(isOwdDefinition(d)).toBe(true);
    const messages = workflowDefinitionDiagnostics(d, owdCheckV2).map((x) => x.message);
    expect(messages.some((m) => m.includes('/acceptance/1/kind'))).toBe(true);
    const dangling = formatTwo();
    (dangling.separations as { conditions: string[] }[])[0].conditions.push('nothing');
    expect(isOwdDefinition(dangling)).toBe(true);
    expect(workflowDefinitionDiagnostics(dangling, owdCheckV2).map((x) => x.message)).toContain(
      '職務分離 decide.independent: 達成条件 nothing が無い',
    );
  });

  it('refuses format 2 fields of the wrong JSON type', () => {
    const wrong = (edit: (d: OwdDefinition) => void) => {
      const d = formatTwo();
      edit(d);
      return owdDefinitionProblem(d);
    };
    expect(wrong((d) => (acceptance(d, 'make.done').kind = 3 as never))).toMatch(/kind/);
    expect(
      wrong((d) => (acceptance(d, 'make.done').performers = { roles: 'maker' } as never)),
    ).toMatch(/performers/);
    expect(wrong((d) => (d.separations = {}))).toMatch(/separations is not a list/);
    expect(wrong((d) => (d.separations = [{ conditions: [] }]))).toMatch(/no string id/);
    expect(wrong((d) => (d.separations = [{ id: 's', conditions: 'a' }]))).toMatch(/conditions/);
    expect(wrong((d) => (d.format = 3 as never))).toMatch(/format is not 1 or 2/);
  });

  it('leaves format 1 as it was: the new fields cannot be set and the check still reports them', () => {
    const d = sampleDefinition();
    const id = d.acceptance[0].id;
    expect(() =>
      apply(d, [{ type: 'set-fields', kind: 'acceptance', id, fields: { kind: 'approval' } }]),
    ).toThrow(/kind cannot be set here/);
    expect(
      apply(d, [{ type: 'add', kind: 'acceptance', id: 'x.new' }]).acceptance.at(-1),
    ).not.toHaveProperty('kind');
    // A format 1 definition with format 2 fields still opens (kept as unknown fields) and both
    // OWD checks report it, as before.
    const mixed = clone(d) as OwdDefinition;
    mixed.separations = [];
    expect(isOwdDefinition(mixed)).toBe(true);
    expect(owdCheckV2(mixed)).toContain('separations は format 2 の欄');
    for (const def of [...Object.keys(owdFixtures).map(fixture), sampleDefinition()]) {
      expect(owdCheck(def)).toEqual([]);
      expect(owdCheckV2(def)).toEqual([]);
    }
  });
});
