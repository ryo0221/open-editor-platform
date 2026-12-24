import { describe, expect, it } from 'vitest';
import {
  bracketDesignFixture,
  confirmDesignRequirement,
  convertQuantity,
  draftFromRequirement,
  emptyRequirementDraft,
  isDesignRequirementConfirmed,
  parseDesignRecord,
  mergeExtractedDraft,
  parseRequirementDraft,
  requirementConditionsOpen,
  requirementDraftOpen,
  requirementFromDraft,
  removeDraftItem,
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
    expect(draft.fixtures.map(({ span, ...f }) => [f, said(text, span)])).toEqual([
      [{ role: 'mount-face', kind: 'fixed' }, '取付面をボルトで固定し'],
    ]);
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
    // The record keeps the fixture, not where the text said it.
    expect(draftFromRequirement(reloaded.record!.requirement)).toEqual({
      ...draft,
      fixtures: draft.fixtures.map(({ role, kind }) => ({ role, kind })),
      open: [],
    });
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
    fixtures: [{ role: 'mount-face', kind: 'fixed', span: at('取付面をボルトで固定し') }],
    material: { name: 'A6061-T6' },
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
      material: { name: 'A6061-T6', yieldMPa: null, densityKgM3: null },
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

describe('what the review of #304 found', () => {
  const head = '取付面を固定する。軽くしたい。材料はA6061-T6。';
  const body = '荷重面に+x方向500 Nの荷重。変位は0.5 mm以下、安全率は3以上。';
  /** The draft of a text with only the material values the text does not speak of filled in. */
  const partly = async (sourceText: string) => {
    const draft = await read(sourceText);
    for (const [key, value] of Object.entries(record.requirement.material))
      if (
        draft.material[key as keyof RequirementDraft['material']] === null &&
        !draft.open.some((o) => o.field === `material.${key}`)
      )
        (draft.material as Record<string, unknown>)[key] = value;
    return draft;
  };

  it('asks about a material value the text gives twice, approximately or as a range', async () => {
    const open = async (sentence: string) => fields(await partly(`${head}${body}${sentence}`));
    expect(await open('降伏強さは275 MPa。降伏強さは300 MPa。')).toEqual([
      'conflict material.yieldMPa',
    ]);
    // The same value twice is one value.
    expect(await open('降伏強さは275 MPa。耐力は0.275 GPa。')).toEqual([]);
    expect(await open('降伏強さは275 MPa程度。')).toEqual(['ambiguous material.yieldMPa']);
    expect(await open('降伏強さは約300 MPa。')).toEqual(['ambiguous material.yieldMPa']);
    expect(await open('密度は2.7〜2.8 g/cm3。')).toEqual(['ambiguous material.densityKgM3']);
    expect(
      fields(await partly(`${head}荷重面に+x方向500 Nの荷重。変位は0.5 mm以下、安全率は3〜4。`)),
    ).toEqual(['ambiguous constraints[1].value']);
    expect(
      fields(
        await partly(`${head}荷重面に+x方向500 Nの荷重。変位は0.3から0.5 mm、安全率は3以上。`),
      ),
    ).toEqual(['ambiguous constraints[0].value']);
  });

  it('reads each load’s direction from its own words', async () => {
    const two = await read(
      `${head}荷重面に+x方向500 N、取付面に-z方向100 Nの荷重。変位は0.5 mm以下、安全率は3以上。`,
    );
    expect(two.loads.map((l) => [l.role, l.magnitudeN, l.direction])).toEqual([
      ['load-face', 500, [1, 0, 0]],
      ['mount-face', 100, [0, 0, -1]],
    ]);
    // The direction after the value, and a second load that says none.
    const after = await read(`${head}荷重面に500 Nを下向きにかけ、取付面に100 Nの力。`);
    expect(after.loads.map((l) => l.direction)).toEqual([[0, 0, -1], null]);
  });

  it('checks the unit against the text as well as the number', () => {
    const source = `${text}降伏強さは275 MPa。荷重面に0.5 kN。`;
    const span = (part: string): [number, number] => {
      const start = [...source.slice(0, source.indexOf(part))].length;
      return [start, start + [...part].length];
    };
    const parse = (unit: string) =>
      parseRequirementDraft(source, {
        material: { yield: { value: 275, unit, span: span('降伏強さは275 MPa') } },
        loads: [
          {
            role: 'load-face',
            value: 0.5,
            unit: unit === 'MPa' ? 'kN' : 'N',
            span: span('0.5 kN'),
          },
        ],
      }).draft!;
    expect(parse('MPa')).toMatchObject({ material: { yieldMPa: 275 }, open: [] });
    expect(parse('MPa').loads[0]!.magnitudeN).toBe(500);
    const wrong = parse('GPa');
    expect(wrong.material.yieldMPa).toBeNull();
    // `N` is not the unit of `0.5 kN`.
    expect(wrong.loads[0]!.magnitudeN).toBeNull();
    expect(wrong.open.map((o) => `${o.kind} ${o.field}`)).toEqual([
      'conflict loads[0].magnitudeN',
      'conflict material.yieldMPa',
    ]);
  });

  it('takes no number without its place in the text, and no bound as a material value', async () => {
    const source = '降伏強さは275 MPa。';
    const invented = parseRequirementDraft(source, {
      material: { yield: { value: 1000, unit: 'MPa' } },
      loads: [{ role: 'load-face', value: 500, unit: 'N' }],
    }).draft!;
    expect(invented.material.yieldMPa).toBeNull();
    expect(invented.loads[0]!.magnitudeN).toBeNull();
    expect(invented.open.map((o) => `${o.kind} ${o.field}`)).toEqual([
      'ambiguous loads[0].magnitudeN',
      // A face is checked against the sentence of the load: with no place, it is not taken.
      'conflict loads[0].role',
      'ambiguous material.yieldMPa',
    ]);
    const open = async (sentence: string) => fields(await partly(`${head}${body}${sentence}`));
    expect(await open('降伏強さは275 MPa未満。')).toEqual(['ambiguous material.yieldMPa']);
    expect(await open('降伏強さは275 MPa以上。')).toEqual(['ambiguous material.yieldMPa']);
    expect(
      fields(
        await partly(`${head}荷重面に+x方向500 N以下の荷重。変位は0.5 mm以下、安全率は3以上。`),
      ),
    ).toEqual(['ambiguous loads[0].magnitudeN']);
  });

  it('keeps what is open with its item when another item is removed', async () => {
    const draft = await filled(
      `${head}荷重面に+x方向500 Nの荷重。変位は0.5 mm以下、安全率は3程度。`,
    );
    expect(fields(draft)).toEqual(['ambiguous constraints[1].value']);
    const one = removeDraftItem(draft, 'constraints', 0);
    expect(one.open.map((o) => o.field)).toEqual(['constraints[0].value']);
    expect(fields(one)).toEqual(['ambiguous constraints[0].value']);
    one.constraints[0]!.value = 3;
    expect(fields(one)).toEqual([]);
    // Removing the open item itself takes its question with it.
    expect(removeDraftItem(draft, 'constraints', 1).open).toEqual([]);
    // Another list's items are not touched.
    expect(removeDraftItem(draft, 'loads', 0).open.map((o) => o.field)).toEqual([
      'constraints[1].value',
    ]);
  });

  it('keeps a saved requirement the same through the draft: its load vector and its ids', async () => {
    const requirement = requirementFromDraft(await filled(), context)!;
    const saved = {
      ...requirement,
      revision: 1,
      confirmation: null,
      constraints: requirement.constraints.map((c, i) => ({
        ...c,
        id: ['max-deflection', 'sf'][i]!,
      })),
      loadCase: {
        ...requirement.loadCase,
        loads: [
          {
            ...requirement.loadCase.loads[0]!,
            forceN: [100, 200, 300] as [number, number, number],
          },
        ],
      },
    };
    const again = requirementFromDraft(draftFromRequirement(saved), context, saved)!;
    expect(again.loadCase.loads[0]!.forceN).toEqual([100, 200, 300]);
    expect(again.constraints.map((c) => c.id)).toEqual(['max-deflection', 'sf']);
    // An edited load is the edited one.
    const edited = draftFromRequirement(saved);
    edited.loads[0]!.magnitudeN = 400;
    expect(requirementFromDraft(edited, context, saved)!.loadCase.loads[0]!.forceN).not.toEqual([
      100, 200, 300,
    ]);
  });

  it('does not fix a face the text says is not fixed, whoever read it', async () => {
    const source = (clause: string) => text.replace('取付面をボルトで固定し', clause);
    for (const clause of [
      '取付面を固定せず',
      '取付面は固定しない',
      '取付面の拘束を解除し',
      '必要な場合は取付面を固定し',
      '取付面を固定するかは未定で',
    ]) {
      const draft = await filled(source(clause));
      expect(draft.fixtures, clause).toMatchObject([{ role: 'mount-face', kind: null }]);
      expect(fields(draft), clause).toEqual(['ambiguous fixtures[0].kind']);
      expect(requirementFromDraft(draft, context), clause).toBeUndefined();
      // The user's own choice settles it.
      draft.fixtures[0]!.kind = 'fixed';
      expect(fields(draft), clause).toEqual([]);
    }
    // An AI that returns the same clause as fixed, or only its last word, is stopped the same way.
    const negated = source('取付面を固定せず');
    const place = (part: string): [number, number] => {
      const start = [...negated.slice(0, negated.indexOf(part))].length;
      return [start, start + [...part].length];
    };
    for (const part of ['取付面を固定せず', '固定'])
      expect(
        parseRequirementDraft(negated, {
          fixtures: [{ role: 'mount-face', kind: 'fixed', span: place(part) }],
        }).draft!.open.map((o) => `${o.kind} ${o.field}`),
      ).toEqual(['ambiguous fixtures[0].kind']);
    // A fixture with no place in the text, or at a place that fixes nothing, is not one either.
    expect(
      parseRequirementDraft(negated, {
        fixtures: [
          { role: 'mount-face', kind: 'fixed' },
          { role: 'mount-face', kind: 'fixed', span: place('荷重面に+x方向500 Nの荷重をかける') },
        ],
      }).draft!.open.map((o) => `${o.kind} ${o.field}`),
    ).toEqual([
      'ambiguous fixtures[0].kind',
      'conflict fixtures[0].role',
      'conflict fixtures[1].kind',
    ]);
  });

  it('does not turn 未満 and 超 into bounds that include the value', async () => {
    const less = await filled(text.replace('0.5 mm以下', '0.5 mm未満'));
    expect(less.constraints[0]!.value).toBeNull();
    expect(fields(less)).toEqual(['ambiguous constraints[0].value']);
    const more = await filled(text.replace('安全率は3以上', '安全率は3超'));
    expect(more.constraints[1]!.value).toBeNull();
    expect(fields(more)).toEqual(['ambiguous constraints[1].value']);
    expect(requirementFromDraft(more, context)).toBeUndefined();
    // The user's own value is what is confirmed.
    more.constraints[1]!.value = 3.1;
    expect(fields(more)).toEqual([]);
    // The same check when an extractor's span stops at the number.
    const source = text.replace('0.5 mm以下', '0.5 mm未満');
    const start = [...source.slice(0, source.indexOf('0.5'))].length;
    const short = parseRequirementDraft(source, {
      constraints: [
        {
          metric: 'max-displacement',
          bound: 'max',
          value: 0.5,
          unit: 'mm',
          span: [start, start + 3],
        },
      ],
    }).draft!;
    expect(short.constraints[0]!.value).toBeNull();
    expect(short.open.map((o) => `${o.kind} ${o.field}`)).toEqual([
      'ambiguous constraints[0].value',
    ]);
  });

  it('reads the words around a short span: 約, the unit, the face and the direction', () => {
    const source = '取付面を固定する。荷重面に+x方向約500 Nの荷重。降伏強さは275 MPa程度。';
    const place = (part: string): [number, number] => {
      const start = [...source.slice(0, source.indexOf(part))].length;
      return [start, start + [...part].length];
    };
    const parse = (load: Record<string, unknown>) =>
      parseRequirementDraft(source, {
        loads: [{ value: 500, unit: 'N', span: place('500'), ...load }],
        material: { yield: { value: 275, unit: 'MPa', span: place('275') } },
      }).draft!.open.map((o) => `${o.kind} ${o.field}`);
    expect(parse({ role: 'load-face', direction: [1, 0, 0] })).toEqual([
      'ambiguous loads[0].magnitudeN',
      'ambiguous material.yieldMPa',
    ]);
    // A face or a direction the sentence of the load does not say.
    expect(parse({ role: 'mount-face', direction: [0, 0, -1] })).toEqual([
      'ambiguous loads[0].magnitudeN',
      'conflict loads[0].direction',
      'conflict loads[0].role',
      'ambiguous material.yieldMPa',
    ]);
    expect(parse({ role: 'somewhere', direction: [1, 1, 0] })).toEqual([
      'ambiguous loads[0].magnitudeN',
      'conflict loads[0].direction',
      'ambiguous loads[0].role',
      'ambiguous material.yieldMPa',
    ]);
  });

  it('keeps a draft through delete, reading again and confirming again unedited', async () => {
    // Reading again: hand-given values stay, what the text leaves open is asked again.
    const first = await filled();
    const again = mergeExtractedDraft(first, await read(text));
    // What the text says (the material's name) is the text's; the rest is the user's.
    expect(again.material).toEqual({ ...first.material, name: 'A6061-T6' });
    expect(fields(again)).toEqual([]);
    const vague = `${text}降伏強さは約275 MPa。`;
    const reread = mergeExtractedDraft(first, await read(vague));
    expect(reread.material.yieldMPa).toBeNull();
    expect(fields(reread)).toEqual(['ambiguous material.yieldMPa']);
    // Deleting a fixture moves the open items of the ones after it.
    const two = await read(`${text.replace('取付面をボルトで固定し', '取付面を固定せず')}`);
    two.fixtures.unshift({ role: 'mount-face', kind: 'fixed' });
    two.open = two.open.map((o) => ({
      ...o,
      field: o.field.replace('fixtures[0]', 'fixtures[1]'),
    }));
    const removed = removeDraftItem(two, 'fixtures', 0);
    expect(removed.open.map((o) => o.field)).toEqual(['fixtures[0].kind']);
    expect(removeDraftItem(removed, 'fixtures', 0).open).toEqual([]);
    // Confirming again without an edit is the same requirement, ids and force vector included.
    const requirement = requirementFromDraft(first, context)!;
    const saved = { ...requirement, revision: 1, confirmation: null };
    const same = requirementFromDraft(draftFromRequirement(saved), context, saved)!;
    expect({ ...same, revision: 1, confirmation: null }).toEqual(saved);
  });

  it('keeps a contradicted fixture open, reads whole numbers and takes the analysis’ Poisson range', async () => {
    for (const said of [
      '取付面を固定する。取付面は固定しない。',
      '取付面は固定しない。取付面を固定する。',
    ]) {
      const draft = await filled(`${said}${text.replace('取付面をボルトで固定し、', '')}`);
      expect(draft.fixtures, said).toMatchObject([{ role: 'mount-face', kind: null }]);
      expect(fields(draft), said).toEqual(['ambiguous fixtures[0].kind']);
    }
    // Said twice the same way is one fixture.
    const twice = await filled(`取付面を拘束する。${text}`);
    expect(twice.fixtures).toMatchObject([{ role: 'mount-face', kind: 'fixed' }]);
    expect(fields(twice)).toEqual([]);
    // `1e1` is 10, not 1: a number cut short is not taken.
    const sci = await filled(text.replace('安全率は3以上', '安全率は1e1以上'));
    expect(sci.constraints[1]!.value === 10 || sci.constraints[1]!.value === null).toBe(true);
    const source = text.replace('安全率は3以上', '安全率は1e1以上');
    const start = [...source.slice(0, source.indexOf('1e1'))].length;
    const cut = parseRequirementDraft(source, {
      constraints: [
        { metric: 'yield-safety-factor', bound: 'min', value: 1, span: [start, start + 1] },
      ],
    }).draft!;
    expect(cut.constraints[0]!.value).toBeNull();
    expect(cut.open.map((o) => `${o.kind} ${o.field}`)).toEqual(['conflict constraints[0].value']);
    // The whole literal, from the rule reader too; a span that starts inside one is refused.
    expect(sci.constraints[1]!.value).toBe(10);
    const kilo = text.replace('500 N', '1e3 N');
    expect((await read(kilo)).loads[0]!.magnitudeN).toBe(1000);
    const from = [...kilo.slice(0, kilo.indexOf('3 N'))].length;
    const inside = parseRequirementDraft(kilo, {
      loads: [{ role: 'load-face', value: 3, unit: 'N', span: [from, from + 3] }],
    }).draft!;
    expect(inside.loads[0]!.magnitudeN).toBeNull();
    expect(inside.open.map((o) => `${o.kind} ${o.field}`)).toContain(
      'conflict loads[0].magnitudeN',
    );
    // -1 < ν < 0.5, as the analysis and the record take it.
    const draft = await filled();
    for (const [ratio, ok] of [
      [0, true],
      [-0.2, true],
      [-1, false],
      [0.5, false],
    ] as const) {
      draft.material.poissonsRatio = ratio;
      expect(fields(draft).includes('conflict material.poissonsRatio'), String(ratio)).toBe(!ok);
    }
    const auxetic = 'ポアソン比は-0.2。';
    expect(
      parseRequirementDraft(auxetic, {
        material: { poissonsRatio: { value: -0.2, span: [0, [...auxetic].length - 1] } },
      }).draft!,
    ).toMatchObject({ material: { poissonsRatio: -0.2 }, open: [] });
  });
});
