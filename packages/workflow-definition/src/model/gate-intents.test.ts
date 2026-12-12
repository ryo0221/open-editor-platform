import { describe, expect, it } from 'vitest';
import { fixture, owdCheck } from './fixtures';
import {
  applyWorkflowDefinitionIntents as apply,
  workflowDefinitionGateChanges,
  type OwdDefinition,
} from './index';

// Gates are read only in the Editor views; a Host takes gate changes only as proposals that a person
// adopts after seeing the full command, the record before and after, the phases and any loosening.
const base = () => {
  const d = fixture('editor-development');
  const [first, second] = (d.phases as { id: string }[]).map((p) => p.id);
  d.gates = [
    { name: 'lint', run: 'npm run lint', phases: [first, second], limitSeconds: 60 },
    { name: 'unit', run: 'npm test' },
  ];
  return { d, first, second };
};
const names = (d: OwdDefinition) => (d.gates as { name: string }[]).map((g) => g.name);

describe('gate intents', () => {
  it('adds, replaces and deletes gates by name, all or nothing', () => {
    const { d, first } = base();
    const added = apply(d, [
      {
        type: 'add-gate',
        gate: { name: '測定', run: 'bash tools/measure.sh', limitSeconds: 180, phases: [first] },
      },
    ]);
    expect(names(added)).toEqual(['lint', 'unit', '測定']);
    expect(names(d)).toEqual(['lint', 'unit']);
    expect(owdCheck(added)).toEqual([]);
    const set = apply(added, [
      { type: 'set-gate', name: 'unit', gate: { name: 'unit', run: 'npm test -- --run' } },
    ]);
    expect((set.gates as Record<string, unknown>[])[1]).toEqual({
      name: 'unit',
      run: 'npm test -- --run',
    });
    expect(names(apply(set, [{ type: 'delete-gate', name: 'lint' }]))).toEqual(['unit', '測定']);
    // A failing intent leaves nothing applied.
    expect(() =>
      apply(d, [
        { type: 'delete-gate', name: 'lint' },
        { type: 'delete-gate', name: 'missing' },
      ]),
    ).toThrow(/gate missing does not exist/);
  });
  it('adds a gate list where there was none, and into a named placement only', () => {
    const d = fixture('editor-development');
    delete d.gates;
    expect(names(apply(d, [{ type: 'add-gate', gate: { name: 'a', run: 'true' } }]))).toEqual([
      'a',
    ]);
    expect(() =>
      apply(d, [{ type: 'add-gate', placement: 'nowhere', gate: { name: 'a', run: 'true' } }]),
    ).toThrow(/placement nowhere does not exist/);
    expect(() => apply(d, [{ type: 'delete-gate', name: 'a' }])).toThrow(/no gates/);
  });
  it('refuses gates a Host could not run as written', () => {
    const { d, first } = base();
    const bad = (gate: Record<string, unknown>) => () =>
      apply(d, [{ type: 'add-gate', gate: gate as never }]);
    expect(bad({ run: 'x' })).toThrow(/name is required/);
    expect(bad({ name: 'x', run: '  ' })).toThrow(/run is required/);
    expect(bad({ name: 'x', run: 'y', limitSeconds: 0 })).toThrow(/limitSeconds/);
    expect(bad({ name: 'x', run: 'y', limitSeconds: 1.5 })).toThrow(/limitSeconds/);
    expect(bad({ name: 'x', run: 'y', when: 'sometimes' })).toThrow(/when must be/);
    // An empty list would widen the gate to every phase.
    expect(bad({ name: 'x', run: 'y', phases: [] })).toThrow(/at least one phase/);
    expect(bad({ name: 'x', run: 'y', phases: ['no-such-phase'] })).toThrow(
      /phase no-such-phase does not exist/,
    );
    expect(bad({ name: 'lint', run: 'y', phases: [first] })).toThrow(/gate lint already exists/);
    expect(() =>
      apply(d, [{ type: 'set-gate', name: 'unit', gate: { name: 'lint', run: 'y' } }]),
    ).toThrow(/gate lint already exists/);
  });
});

describe('workflowDefinitionGateChanges', () => {
  it('shows each change with its full command, records, phases and loosening', () => {
    const { d, first, second } = base();
    const next = apply(d, [
      {
        type: 'set-gate',
        name: 'lint',
        gate: { name: 'lint', run: 'npm run lint -- --quiet', phases: [first], limitSeconds: 120 },
      },
      { type: 'delete-gate', name: 'unit' },
      { type: 'add-gate', gate: { name: '測定', run: 'bash tools/measure.sh', phases: [second] } },
    ]);
    expect(workflowDefinitionGateChanges(d, next)).toEqual([
      {
        placement: '',
        name: 'lint',
        change: 'changed',
        before: { name: 'lint', run: 'npm run lint', phases: [first, second], limitSeconds: 60 },
        after: { name: 'lint', run: 'npm run lint -- --quiet', phases: [first], limitSeconds: 120 },
        runBefore: 'npm run lint',
        runAfter: 'npm run lint -- --quiet',
        phasesBefore: [first, second],
        phasesAfter: [first],
        loosened: ['phases-narrowed', 'command-changed', 'limit-raised'],
      },
      {
        placement: '',
        name: '測定',
        change: 'added',
        after: { name: '測定', run: 'bash tools/measure.sh', phases: [second] },
        runAfter: 'bash tools/measure.sh',
        phasesAfter: [second],
        loosened: [],
      },
      {
        placement: '',
        name: 'unit',
        change: 'removed',
        before: { name: 'unit', run: 'npm test' },
        runBefore: 'npm test',
        phasesBefore: 'all',
        loosened: ['removed'],
      },
    ]);
  });
  it('flags narrower timing and removed fields, and widening as no loosening', () => {
    const { d, first } = base();
    d.gates = [{ name: 'g', run: 'x', phases: [first], base: 'pass' }];
    const narrowed = apply(d, [
      { type: 'set-gate', name: 'g', gate: { name: 'g', run: 'x', phases: [first], when: 'work' } },
    ]);
    expect(workflowDefinitionGateChanges(d, narrowed)[0].loosened).toEqual([
      'timing-narrowed',
      'fields-removed',
    ]);
    const widened = apply(d, [
      { type: 'set-gate', name: 'g', gate: { name: 'g', run: 'x', base: 'pass' } },
    ]);
    expect(workflowDefinitionGateChanges(d, widened)[0]).toMatchObject({
      phasesBefore: [first],
      phasesAfter: 'all',
      loosened: [],
    });
    expect(workflowDefinitionGateChanges(d, d)).toEqual([]);
  });
  it('shows the definition gates a placement stops running when it gets a list of its own (Codex on #176)', () => {
    const { d } = base();
    d.placements = [{ id: 'web' }, { id: 'api', gates: [] }];
    const own = { name: 'extra', run: 'npm run extra' };
    const after = {
      ...d,
      placements: [
        { id: 'web', gates: [own] },
        { id: 'api', gates: [] },
      ],
    };
    const changes = workflowDefinitionGateChanges(d, after as OwdDefinition);
    expect(
      changes.map((c) => [c.placement, c.name, c.change, c.loosened, !!c.inheritedBefore]),
    ).toEqual([
      ['web', 'extra', 'added', [], false],
      ['web', 'lint', 'removed', ['removed'], true],
      ['web', 'unit', 'removed', ['removed'], true],
    ]);
    // a placement that keeps running the definition's gates changes with them, shown once for the definition
    const rootOnly = { ...d, gates: [...(d.gates as unknown[]), { name: 'more', run: 'true' }] };
    expect(
      workflowDefinitionGateChanges(d, rootOnly as OwdDefinition).map((c) => [c.placement, c.name]),
    ).toEqual([['', 'more']]);
    // dropping the own list brings the definition's gates back: shown as added to that placement
    const back = { ...after, placements: [{ id: 'web' }, { id: 'api' }] };
    expect(
      workflowDefinitionGateChanges(after as OwdDefinition, back as OwdDefinition).map((c) => [
        c.placement,
        c.name,
        c.change,
        !!c.inheritedAfter,
      ]),
    ).toEqual([
      ['web', 'lint', 'added', true],
      ['web', 'unit', 'added', true],
      ['api', 'lint', 'added', true],
      ['api', 'unit', 'added', true],
      ['web', 'extra', 'removed', false],
    ]);
  });
});
