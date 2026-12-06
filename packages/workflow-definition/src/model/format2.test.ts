import { describe, expect, it } from 'vitest';
import { canonicalJson, clone } from '@editor-platform/artifact-core';
import { check as checkV2 } from '../../fixtures/owd-820172b/src/check.mjs';
import { fixture, owdCheck, owdFixtures, sampleDefinition } from './fixtures';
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
/**
 * A small format 2 definition (the OWD approval-contract sample, ryo0221/open-workflow-definitions
 * test/approval-contract.test.mjs): verification + completion, then a confirmation and two
 * approvals with two separations of duties.
 */
function formatTwo(): OwdDefinition {
  return clone<unknown>({
    format: 2,
    id: 'approval-sample',
    version: '1.0.0',
    title: '見本',
    purpose: '検証',
    phases: [
      {
        id: 'make',
        name: '作る',
        purpose: '作る',
        after: [],
        deliverables: ['draft'],
        acceptance: ['make.verified', 'make.done'],
      },
      {
        id: 'decide',
        name: '決める',
        purpose: '決める',
        after: ['make'],
        deliverables: ['decision'],
        acceptance: ['decide.checked', 'decide.finance', 'decide.legal'],
      },
    ],
    deliverables: [
      {
        id: 'draft',
        name: '下書き',
        form: '文書',
        outline: [{ heading: '本文', describe: '内容' }],
      },
      {
        id: 'decision',
        name: '判断',
        form: '文書',
        outline: [{ heading: '判断', describe: '内容' }],
      },
    ],
    roles: [
      { id: 'maker', name: '担当' },
      { id: 'owner', name: '責任者' },
      { id: 'finance', name: '財務' },
      { id: 'legal', name: '法務' },
    ],
    acceptance: [
      {
        id: 'make.verified',
        kind: 'verification',
        checkedBy: 'AI',
        target: 'draft',
        text: '形が合っている',
      },
      {
        id: 'make.done',
        kind: 'completion',
        checkedBy: '人',
        target: 'draft',
        text: '担当者が終えた',
        performers: { roles: ['maker'] },
      },
      {
        id: 'decide.checked',
        kind: 'confirmation',
        checkedBy: '人',
        target: 'decision',
        text: '確かめた',
        approvers: { roles: ['owner'] },
      },
      {
        id: 'decide.finance',
        kind: 'approval',
        checkedBy: '人',
        target: 'decision',
        text: '財務の承認',
        approvers: { roles: ['finance'] },
      },
      {
        id: 'decide.legal',
        kind: 'approval',
        checkedBy: '人',
        target: 'decision',
        text: '法務の承認',
        approvers: { roles: ['legal'] },
      },
    ],
    separations: [
      {
        id: 'decide.independent',
        type: 'distinct-persons',
        conditions: ['decide.finance', 'decide.legal'],
        applies: 'when-policy',
        text: '財務と法務を別人に',
      },
      {
        id: 'decide.not-maker',
        type: 'not-performer',
        conditions: ['decide.checked'],
        applies: 'always',
      },
    ],
  }) as OwdDefinition;
}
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

  it('follows a deliverable or item ID change into a phase per, and drops per with it', () => {
    const d = formatTwo();
    d.items = [{ id: 'part', name: '部分', idForm: 'P-{nn}' }];
    d.deliverables[0].outline = [{ heading: '本文', describe: '内容', item: 'part' }];
    d.phases[1].per = { item: 'part', from: 'draft' };
    const renamed = apply(d, [
      { type: 'rename-id', kind: 'deliverable', id: 'draft', to: 'draft-doc' },
      { type: 'rename-id', kind: 'item', id: 'part', to: 'piece' },
    ]);
    expect(renamed.phases[1].per).toEqual({ item: 'piece', from: 'draft-doc' });
    expect(() => apply(d, [{ type: 'delete', kind: 'item', id: 'part' }])).toThrow(
      /used by .*phase decide/,
    );
    const dropped = apply(d, [{ type: 'delete', kind: 'item', id: 'part', cascade: true }]);
    expect(dropped.phases[1]).not.toHaveProperty('per');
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
