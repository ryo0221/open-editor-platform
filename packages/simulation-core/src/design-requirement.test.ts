import { describe, expect, it } from 'vitest';
import {
  bracketDesignFixture,
  confirmDesignRequirement,
  convertQuantity,
  draftFromRequirement,
  emptyRequirementDraft,
  isDesignRequirementConfirmed,
  parseDesignRecord,
  parseRequirementDraft,
  requirementConditionsOpen,
  requirementDraftOpen,
  requirementFromDraft,
  ruleRequirementExtractor,
  updateDesignRequirement,
  type RequirementContext,
  type RequirementDraft,
} from './index';

const { record, base } = bracketDesignFixture();
const context: RequirementContext = {
  roles: record.protectedRefs.map((p) => p.role),
  variables: record.variables,
  parameters: base.cad.parameters.map((p) => ({ id: p.id, valueMm: p.value! })),
};
const text = record.requirement.sourceText;
const extract = ruleRequirementExtractor();
const read = async (sourceText: string) => {
  const { draft, issues } = parseRequirementDraft(sourceText, await extract(sourceText));
  expect(issues).toEqual([]);
  return draft!;
};
const fields = (draft: RequirementDraft) =>
  requirementDraftOpen(draft, context).map((o) => `${o.kind} ${o.field}`);
/** The demo's draft with the material values the text does not say filled in by hand. */
const filled = async (sourceText = text) => {
  const draft = await read(sourceText);
  draft.material = { ...record.requirement.material };
  return draft;
};
const said = (sourceText: string, span?: [number, number]) =>
  [...sourceText].slice(span![0], span![1]).join('');

describe('reading the requirement text', () => {
  it('reads the objective, constraints, load and fixture of the example', async () => {
    const draft = await read(text);
    expect(draft.objective).toEqual({ metric: 'mass', sense: 'minimize' });
    expect(draft.constraints.map(({ span, ...c }) => [c, said(text, span)])).toEqual([
      [{ metric: 'max-displacement', bound: 'max', value: 0.5 }, '変位は0.5 mm以下'],
      [{ metric: 'yield-safety-factor', bound: 'min', value: 3 }, '安全率は3以上'],
    ]);
    expect(draft.loads.map(({ span, ...l }) => [l, said(text, span)])).toEqual([
      [{ role: 'load-face', magnitudeN: 500, direction: [1, 0, 0] }, '+x方向500 N'],
    ]);
    expect(draft.fixtures).toEqual([{ role: 'mount-face', kind: 'fixed' }]);
    // A material's name brings no values: they are asked for.
    expect(draft.material).toMatchObject({ name: 'A6061-T6', yieldMPa: null, densityKgM3: null });
    expect(fields(draft)).toEqual([
      'missing material.youngsModulusMPa',
      'missing material.poissonsRatio',
      'missing material.densityKgM3',
      'missing material.yieldMPa',
      'missing material.strengthSource',
    ]);
    expect(requirementFromDraft(draft, context)).toBeUndefined();
  });

  it('becomes the record’s requirement once nothing is open, and survives a save', async () => {
    const draft = await filled();
    expect(fields(draft)).toEqual([]);
    const requirement = requirementFromDraft(draft, context, record.requirement)!;
    expect(requirement.loadCase.loads).toEqual([
      { role: 'load-face', forceN: [500, 0, 0], span: expect.any(Array) },
    ]);
    const next = updateDesignRequirement(record, { requirement });
    // The same judging items as the fixture: no new revision.
    expect(next.requirement.revision).toBe(1);
    expect(requirementConditionsOpen(next, base)).toEqual([]);
    const confirmed = confirmDesignRequirement(next, 'user', '2026-12-24T12:00:00Z');
    const reloaded = parseDesignRecord(JSON.parse(JSON.stringify(confirmed)));
    expect(reloaded.issues).toEqual([]);
    expect(isDesignRequirementConfirmed(reloaded.record!)).toBe(true);
    expect(reloaded.record!.requirement.sourceText).toBe(text);
    expect(draftFromRequirement(reloaded.record!.requirement)).toEqual({ ...draft, open: [] });
    // An edit removes the confirmation, and a changed limit is a new revision.
    const edited = draftFromRequirement(reloaded.record!.requirement);
    edited.constraints[0]!.value = 0.4;
    const changed = updateDesignRequirement(reloaded.record!, {
      requirement: requirementFromDraft(edited, context, reloaded.record!.requirement)!,
    });
    expect(isDesignRequirementConfirmed(changed)).toBe(false);
    expect(changed.requirement.revision).toBe(2);
    expect(changed.requirement.id).toBe(record.requirement.id);
  });

  it('converts the units of §3.2 and nothing else', () => {
    const ok = (value: number) => ({ ok: true, value });
    const unclear = { ok: false, reason: 'ambiguous' };
    expect(convertQuantity(500, 'N', 'force')).toEqual(ok(500));
    expect(convertQuantity(0.5, 'kN', 'force')).toEqual(ok(500));
    expect(convertQuantity(0.5, 'mm', 'length')).toEqual(ok(0.5));
    expect(convertQuantity(0.05, 'cm', 'length')).toEqual(ok(0.5));
    expect(convertQuantity(500, 'µm', 'length')).toEqual(ok(0.5));
    expect(convertQuantity(275, 'MPa', 'pressure')).toEqual(ok(275));
    expect(convertQuantity(0.275, 'GPa', 'pressure')).toEqual(ok(275));
    expect(convertQuantity(275, 'N/mm²', 'pressure')).toEqual(ok(275));
    expect(convertQuantity(2.7, 'g/cm³', 'density')).toEqual(ok(2700));
    expect(convertQuantity(3, '倍', 'ratio')).toEqual(ok(3));
    // A mass is not made a force, and other systems are not converted.
    for (const unit of ['kgf', 'kg', 'lbf', ''])
      expect(convertQuantity(50, unit, 'force')).toEqual(unclear);
    for (const unit of ['in', '']) expect(convertQuantity(1, unit, 'length')).toEqual(unclear);
    expect(convertQuantity(40000, 'psi', 'pressure')).toEqual(unclear);
    expect(convertQuantity(Number.NaN, 'N', 'force')).toEqual({ ok: false, reason: 'missing' });
  });

  it('reads other units from the text and asks about unclear ones', async () => {
    const other = await filled(
      '取付面を固定し、荷重面に-z方向へ0.5 kNの荷重。変位は0.05 cm以下、安全率は3倍。軽量化したい。材料はA6061-T6。',
    );
    expect(other.loads[0]).toMatchObject({ magnitudeN: 500, direction: [0, 0, -1] });
    expect(other.constraints.map((c) => c.value)).toEqual([0.5, 3]);
    expect(fields(other)).toEqual([]);
    expect(requirementFromDraft(other, context)!.loadCase.loads[0]!.forceN).toEqual([0, 0, -500]);

    const open = async (sentence: string) =>
      fields(await filled(`取付面を固定する。軽くしたい。材料はA6061-T6。${sentence}`));
    const load = '荷重面に+x方向';
    const rest = '変位は0.5 mm以下、安全率は3以上。';
    expect(await open(`${load}50 kgfの荷重。${rest}`)).toEqual(['ambiguous loads[0].magnitudeN']);
    expect(await open(`${load}50 kgの荷重。${rest}`)).toEqual(['ambiguous loads[0].magnitudeN']);
    expect(await open(`${load}100 lbfの荷重。${rest}`)).toEqual(['ambiguous loads[0].magnitudeN']);
    expect(await open(`${load}約500 Nの荷重。${rest}`)).toEqual(['ambiguous loads[0].magnitudeN']);
    expect(await open(`荷重面に500 Nの荷重。${rest}`)).toEqual(['missing loads[0].direction']);
    expect(await open(`+x方向に500 Nの荷重。${rest}`)).toEqual(['missing loads[0].role']);
    const l = `${load}500 Nの荷重。`;
    expect(await open(`${l}変位は0.5以下、安全率は3以上。`)).toEqual([
      'ambiguous constraints[0].value',
    ]);
    expect(await open(`${l}変位は0.02 in以下、安全率は3以上。`)).toEqual([
      'ambiguous constraints[0].value',
    ]);
    expect(await open(`${l}変位は0.5 mm程度、安全率は3以上。`)).toEqual([
      'ambiguous constraints[0].value',
    ]);
    expect(await open(`${l}変位は0.5 mm以下、安全率は3程度。`)).toEqual([
      'ambiguous constraints[1].value',
    ]);
    expect(await open(`${l}変位は0.5 mm以下、安全率は3未満。`)).toEqual([
      'ambiguous constraints[1].value',
    ]);
    // "Light" and "strong" with no number give no constraint.
    expect(await open(`${l}強くしたい。`)).toEqual(['missing constraints']);
    // Two values for one item.
    expect(await open(`${l}${rest}変位は1 mm以下。`)).toEqual(['conflict constraints[1]']);
    // Giving the value by hand settles what the text left unclear.
    const kgf = await filled(
      `取付面を固定する。軽くしたい。材料はA6061-T6。${load}50 kgfの荷重。${rest}`,
    );
    kgf.loads[0]!.magnitudeN = 490;
    expect(fields(kgf)).toEqual([]);
  });

  it('lists what is missing or contradicts (§3.3)', async () => {
    const draft = await filled();
    const without = (change: (d: RequirementDraft) => void, ctx = context) => {
      const d = structuredClone(draft);
      change(d);
      return requirementDraftOpen(d, ctx).map((o) => `${o.kind} ${o.field}`);
    };
    expect(without((d) => (d.objective = null))).toEqual(['missing objective']);
    expect(without((d) => (d.material.name = null))).toEqual(['missing material.name']);
    expect(without((d) => (d.material.yieldMPa = null))).toEqual(['missing material.yieldMPa']);
    expect(without((d) => (d.material.strengthSource = null))).toEqual([
      'missing material.strengthSource',
    ]);
    expect(without((d) => (d.material.densityKgM3 = null))).toEqual([
      'missing material.densityKgM3',
    ]);
    expect(without((d) => (d.material.poissonsRatio = 0.5))).toEqual([
      'conflict material.poissonsRatio',
    ]);
    expect(without((d) => (d.material.yieldMPa = -1))).toEqual(['conflict material.yieldMPa']);
    expect(without((d) => (d.loads[0]!.direction = null))).toEqual(['missing loads[0].direction']);
    expect(without((d) => (d.loads[0]!.role = null))).toEqual(['missing loads[0].role']);
    expect(without((d) => (d.loads[0]!.role = 'roof'))).toEqual(['conflict loads[0].role']);
    expect(without((d) => (d.loads = []))).toEqual(['missing loads']);
    expect(without((d) => (d.fixtures = []))).toEqual(['missing fixtures']);
    expect(without((d) => (d.fixtures[0]!.role = null))).toEqual(['missing fixtures[0].role']);
    expect(without((d) => d.fixtures.push({ ...d.fixtures[0]! }))).toEqual([
      'conflict fixtures[1].role',
    ]);
    const variables = (change: (v: (typeof context.variables)[number]) => void) => {
      const v = structuredClone(context.variables);
      change(v[0]!);
      return without(() => {}, { ...context, variables: v });
    };
    expect(variables((v) => (v.min = v.max))).toEqual(['conflict variables[0]']);
    expect(variables((v) => (v.initial = v.max + 1))).toEqual(['conflict variables[0]']);
    expect(variables((v) => (v.parameterId = 'no-such'))).toEqual(['conflict variables[0]']);
    expect(variables((v) => (v.min = Number.NaN))).toEqual(['missing variables[0]']);
    expect(without(() => {}, { ...context, variables: [] })).toEqual(['missing variables']);
  });

  it('lists a requirement the analysis does not carry', async () => {
    const draft = await filled();
    const made = (change: (d: RequirementDraft) => void) => {
      const d = structuredClone(draft);
      change(d);
      const next = updateDesignRequirement(record, {
        requirement: requirementFromDraft(d, context, record.requirement)!,
      });
      return requirementConditionsOpen(next, base).map((o) => `${o.kind} ${o.field}`);
    };
    expect(made(() => {})).toEqual([]);
    expect(made((d) => (d.loads[0]!.magnitudeN = 600))).toEqual(['conflict loads']);
    expect(made((d) => (d.loads[0]!.direction = [0, 0, -1]))).toEqual(['conflict loads']);
    expect(made((d) => (d.loads[0]!.role = 'mount-face'))).toEqual(['conflict loads']);
    expect(made((d) => (d.fixtures[0]!.role = 'hole-1'))).toEqual(['conflict fixtures']);
    expect(made((d) => (d.material.densityKgM3 = 2800))).toEqual(['conflict material']);
    expect(made((d) => (d.material.youngsModulusMPa = 70000))).toEqual(['conflict material']);
    // Anything open refuses the confirmation, the only way into a run.
    const open = structuredClone(record);
    open.requirement.open = [{ field: 'loads', kind: 'conflict', detail: '' }];
    expect(() => confirmDesignRequirement(open, null, '2026-12-24T12:00:00Z')).toThrow(
      'design-requirement-open',
    );
    expect(isDesignRequirementConfirmed(open)).toBe(false);
  });
});

const at = (part: string): [number, number] => {
  const start = [...text.slice(0, text.indexOf(part))].length;
  return [start, start + [...part].length];
};
describe('an extractor’s output is data', () => {
  const good = {
    objective: { metric: 'mass', sense: 'minimize' },
    constraints: [
      {
        metric: 'max-displacement',
        bound: 'max',
        value: 0.5,
        unit: 'mm',
        span: at('変位は0.5 mm以下'),
      },
    ],
    loads: [
      { role: 'load-face', value: 500, unit: 'N', direction: [1, 0, 0], span: at('+x方向500 N') },
    ],
    fixtures: [{ role: 'mount-face', kind: 'fixed' }],
    material: { name: 'A6061-T6', yield: { value: 275, unit: 'MPa' } },
  };
  const codes = (raw: unknown) => {
    const result = parseRequirementDraft(text, raw);
    expect(result.draft === undefined).toBe(result.issues.length > 0);
    return result.issues.map((i) => `${i.code} ${i.path}`);
  };
  const change = (f: (g: typeof good & Record<string, unknown>) => void) => {
    const g = structuredClone(good) as typeof good & Record<string, unknown>;
    f(g);
    return g;
  };

  it('accepts what the schema describes', () => {
    const { draft } = parseRequirementDraft(text, good);
    expect(draft).toMatchObject({
      constraints: [{ metric: 'max-displacement', value: 0.5, span: at('変位は0.5 mm以下') }],
      loads: [{ magnitudeN: 500, direction: [1, 0, 0] }],
      material: { name: 'A6061-T6', yieldMPa: 275, densityKgM3: null },
      open: [],
    });
    expect(codes({})).toEqual([]);
  });

  it('refuses broken JSON shapes, unknown keys and values that are no numbers', () => {
    expect(codes('{"objective":')).toEqual(['object $']);
    expect(codes(null)).toEqual(['object $']);
    expect(codes([good])).toEqual(['object $']);
    expect(codes(change((g) => (g.run = 'now')))).toEqual(['unknown-key $.run']);
    expect(
      codes(change((g) => ((g.constraints[0] as Record<string, unknown>).html = '<b>'))),
    ).toEqual(['unknown-key $.constraints[0].html']);
    expect(codes(change((g) => ((g.constraints[0] as { value: unknown }).value = '0.5')))).toEqual([
      'value $.constraints[0].value',
    ]);
    expect(codes(change((g) => ((g.loads[0] as { value: unknown }).value = null)))).toEqual([
      'value $.loads[0].value',
    ]);
    expect(codes(change((g) => (g.constraints[0]!.metric = 'max-von-mises')))).toEqual([
      'value $.constraints[0].metric',
    ]);
    expect(codes(change((g) => (g.loads[0]!.direction = [0, 0, 0])))).toEqual([
      'value $.loads[0].direction',
    ]);
    expect(codes(change((g) => ((g as { constraints: unknown }).constraints = {})))).toEqual([
      'list $.constraints',
    ]);
    expect(codes(change((g) => (g.fixtures[0]!.kind = 'pinned')))).toEqual([
      'value $.fixtures[0].kind',
    ]);
    expect(codes(change((g) => ((g.material as Record<string, unknown>).yield = 275)))).toEqual([
      'object $.material.yield',
    ]);
    expect(codes(change((g) => (g.objective.sense = 'maximize')))).toEqual(['value $.objective']);
  });

  it('refuses a span outside the text and catches a number the text does not say', () => {
    const length = [...text].length;
    expect(
      codes(change((g) => (g.constraints[0]!.span = [35, length + 1] as [number, number]))),
    ).toEqual(['span $.constraints[0].span']);
    expect(codes(change((g) => (g.loads[0]!.span = [26, 17])))).toEqual(['span $.loads[0].span']);
    expect(codes(change((g) => (g.loads[0]!.span = [1.5, 3])))).toEqual(['span $.loads[0].span']);
    // The text says 500 N; an extractor that writes 600 is caught and the value dropped.
    const { draft } = parseRequirementDraft(
      text,
      change((g) => (g.loads[0]!.value = 600)),
    );
    expect(draft!.loads[0]!.magnitudeN).toBeNull();
    expect(draft!.open).toEqual([
      { field: 'loads[0].magnitudeN', kind: 'conflict', detail: expect.stringContaining('600') },
    ]);
    const flipped = parseRequirementDraft(
      text,
      change((g) => (g.constraints[0]!.bound = 'min')),
    );
    expect(flipped.draft!.constraints[0]!.value).toBeNull();
    expect(flipped.draft!.open.map((o) => o.kind)).toEqual(['ambiguous']);
  });

  it('leaves an empty draft to fill by hand when the extractor fails', () => {
    const draft = emptyRequirementDraft(text);
    expect(fields(draft)).toEqual([
      'missing objective',
      'missing constraints',
      'missing loads',
      'missing fixtures',
      'missing material.name',
      'missing material.youngsModulusMPa',
      'missing material.poissonsRatio',
      'missing material.densityKgM3',
      'missing material.yieldMPa',
      'missing material.strengthSource',
    ]);
  });
});
