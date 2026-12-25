import type {
  DesignConstraint,
  DesignRecord,
  DesignRequirement,
  DesignVariable,
} from './design-record';
import { designConditionsIssue } from './design-adoption';
import type { OptimizationBase } from './optimization';

/**
 * The requirement of a design record before it is one (execution-design.md §3): what an
 * extractor read from the user's text, checked and converted, with every value that is missing,
 * unclear or contradicted listed in `open`. Nothing here calls an AI: the extractor is the Host's
 * and its output is data that is not trusted.
 */
export type RequirementOpen = DesignRequirement['open'][number];
export interface DraftConstraint {
  metric: DesignConstraint['metric'];
  bound: DesignConstraint['bound'];
  /** Null while the text's value is not usable as it stands. */
  value: number | null;
  span?: [number, number];
}
export interface DraftLoad {
  /** The protected face the load acts on. */
  role: string | null;
  magnitudeN: number | null;
  /** Any length: only the direction is read. */
  direction: [number, number, number] | null;
  span?: [number, number];
}
export interface DraftFixture {
  role: string | null;
  /** Null while the text does not plainly say the face is fixed (a negation, a condition). */
  kind: 'fixed' | null;
  span?: [number, number];
}
export interface RequirementDraft {
  sourceText: string;
  objective: DesignRequirement['objective'] | null;
  constraints: DraftConstraint[];
  loads: DraftLoad[];
  fixtures: DraftFixture[];
  material: {
    name: string | null;
    youngsModulusMPa: number | null;
    poissonsRatio: number | null;
    densityKgM3: number | null;
    yieldMPa: number | null;
    strengthSource: string | null;
    conditions: string;
  };
  /** What the text itself leaves open (units, wording, a value the text does not say). */
  open: RequirementOpen[];
}
/** What the Host knows besides the text: the faces, the dimensions and the analysis. */
export interface RequirementContext {
  /** Roles of the record's protected faces a load or a fixture may name. */
  roles: string[];
  variables: DesignVariable[];
  /** Length parameters of the base CAD (mm) a variable may name. */
  parameters: { id: string; valueMm: number }[];
}
export type RequirementIssue = { path: string; code: string };
/** The Host's replaceable reader of the user's text. Its result is checked, never trusted. */
export type RequirementExtractor = (text: string) => Promise<unknown>;

export const emptyRequirementDraft = (sourceText: string): RequirementDraft => ({
  sourceText,
  objective: null,
  constraints: [],
  loads: [],
  fixtures: [],
  material: {
    name: null,
    youngsModulusMPa: null,
    poissonsRatio: null,
    densityKgM3: null,
    yieldMPa: null,
    strengthSource: null,
    conditions: '',
  },
  open: [],
});

type Dimension = 'force' | 'length' | 'pressure' | 'density' | 'ratio';
// §3.2: only these are converted. A unit of another system is shown and asked about.
const factors: Record<Dimension, Record<string, number>> = {
  force: { N: 1, kN: 1000 },
  length: { mm: 1, cm: 10, m: 1000, µm: 0.001, μm: 0.001, um: 0.001 },
  pressure: { MPa: 1, GPa: 1000, 'N/mm²': 1, 'N/mm2': 1, 'N/mm^2': 1 },
  density: { 'kg/m³': 1, 'kg/m3': 1, 'kg/m^3': 1, 'g/cm³': 1000, 'g/cm3': 1000, 'g/cm^3': 1000 },
  ratio: { '': 1, '1': 1, 倍: 1 },
};
const halfWidth = (s: string) =>
  s
    .replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/\u3000/g, ' ')
    .replace(/[−–—]/g, '-');
/**
 * A value in the record's unit, or why not. A mass given as a load is never turned into a force
 * here (no 9.80665): the user says which it is.
 */
export function convertQuantity(
  value: number,
  unit: string,
  dimension: Dimension,
): { ok: true; value: number } | { ok: false; reason: 'ambiguous' | 'missing' } {
  const u = halfWidth(unit).trim();
  if (!Number.isFinite(value)) return { ok: false, reason: 'missing' };
  if (!u && dimension !== 'ratio') return { ok: false, reason: 'ambiguous' };
  const factor = factors[dimension][u];
  // Rounded past the noise of the multiplication (0.05 cm is 0.5 mm, not 0.5000000000000001).
  return factor === undefined
    ? { ok: false, reason: 'ambiguous' }
    : { ok: true, value: Number((value * factor).toPrecision(12)) };
}

const points = (text: string) => [...text];
const slice = (text: string, [from, to]: [number, number]) => points(text).slice(from, to).join('');
const numbersIn = (text: string) =>
  [...halfWidth(text).matchAll(/[-+]?(?:\d[\d,]*\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi)].map((m) =>
    Number(m[0].replaceAll(',', '')),
  );
// A value the text does not fix: an approximation, or a range (`3〜4`, `3から4`).
const vague =
  /約|程度|くらい|ぐらい|ほど|前後|およそ|ほぼ|about|around|approx|[〜～~]|\d\s*から\s*\d/i;
/** The unit words in a piece of text (`kN`, `N/mm2`, `g/cm³`), as written. */
const unitsIn = (text: string) =>
  [...(halfWidth(text).match(/[a-zA-Zµμ][a-zA-Zµμ/³²^0-9]*/g) ?? [])] as string[];

/** The words a text names a protected face by, per role. */
export type FaceLabels = { role: string; words: string[] }[];
export const defaultFaceLabels: FaceLabels = [
  { role: 'mount-face', words: ['取付面', '取り付け面', '取付け面'] },
  { role: 'load-face', words: ['荷重面'] },
];
/** The part of the text around a span, up to the nearest of these marks on each side. */
const around = (text: string, [from, to]: [number, number], marks: string) => {
  const p = points(text);
  let a = from;
  let b = to;
  while (a > 0 && !marks.includes(p[a - 1]!)) a--;
  while (b < p.length && !marks.includes(p[b]!)) b++;
  return p.slice(a, b).join('');
};
/** The clause (between commas) and the sentence a span stands in. */
const clauseOf = (text: string, span: [number, number]) => around(text, span, '、，,。．\n；;');
const sentenceOf = (text: string, span: [number, number]) => around(text, span, '。．\n');
/** What stands right after a span and still belongs to its value: its unit and bound words. */
const trailing = (text: string, [, to]: [number, number]) =>
  /^\s*[a-zA-Zµμ/³²^\d]*\s*(?:以下|以内|以上|未満|超|程度|前後|くらい|ぐらい|ほど|倍)*/.exec(
    points(text).slice(to).join(''),
  )?.[0] ?? '';
// A fixture the text takes back, makes conditional or only considers is not a fixture yet.
const unfixed =
  /せず|しない|ない|なし|無し|解除|外[すしさ]|自由|フリー|場合|とき|時は|なら|もし|条件|かもしれ|予定|検討|未定/;
const fixing = /固定|拘束|fix/i;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isVector = (v: unknown): v is [number, number, number] =>
  Array.isArray(v) && v.length === 3 && v.every(isNumber);

/**
 * The extractor's JSON as a draft. Anything outside the schema (an unknown key, a wrong type, a
 * number that is no number, a span outside the text) refuses the whole result: `draft` is then
 * absent and the user fills the items by hand. Inside the schema, every number is read again
 * from the text at its span; one the text does not say there is a `conflict`, and the value is
 * dropped.
 */
export function parseRequirementDraft(
  sourceText: string,
  raw: unknown,
  /** The words the faces go by; a face or a direction the text does not say is not taken. */
  labels: FaceLabels = defaultFaceLabels,
): { draft?: RequirementDraft; issues: RequirementIssue[] } {
  const issues: RequirementIssue[] = [];
  const length = points(sourceText).length;
  const draft = emptyRequirementDraft(sourceText);
  const bad = (path: string, code: string) => void issues.push({ path, code });
  const keys = (v: unknown, path: string, known: string[]): v is Record<string, unknown> => {
    if (!isRecord(v)) return (bad(path, 'object'), false);
    for (const key of Object.keys(v))
      if (!known.includes(key)) bad(`${path}.${key}`, 'unknown-key');
    return true;
  };
  const span = (v: unknown, path: string): [number, number] | undefined => {
    if (v === undefined) return undefined;
    if (
      !Array.isArray(v) ||
      v.length !== 2 ||
      !v.every((n) => Number.isInteger(n)) ||
      v[0] < 0 ||
      v[1] <= v[0] ||
      v[1] > length
    )
      return (bad(path, 'span'), undefined);
    return [v[0], v[1]];
  };
  const text = (v: unknown, path: string): string | null => {
    if (v === undefined || v === null) return null;
    if (typeof v !== 'string') return (bad(path, 'value'), null);
    return v.trim() || null;
  };
  const open = (field: string, kind: RequirementOpen['kind'], detail: string) =>
    void draft.open.push({ field, kind, detail });
  /** `{ value, unit, span }` in the record's unit, or null with the reason in `open`. */
  const quantity = (
    v: unknown,
    path: string,
    field: string,
    dimension: Dimension,
    /** A constraint is a bound; a load or a material value is one value, never "at most". */
    bounded = false,
  ): { value: number | null; span?: [number, number] } => {
    if (v === undefined || v === null) return { value: null };
    if (!keys(v, path, ['value', 'unit', 'span'])) return { value: null };
    const at = span(v.span, `${path}.span`);
    if (!isNumber(v.value)) return (bad(`${path}.value`, 'value'), { value: null });
    if (v.unit !== undefined && typeof v.unit !== 'string')
      return (bad(`${path}.unit`, 'value'), { value: null });
    const unit = v.unit ?? '';
    const said = at ? slice(sourceText, at) : undefined;
    // A number with no place in the text has nothing to be checked against: it is not taken.
    if (said === undefined) {
      if (v.span === undefined)
        open(field, 'ambiguous', `${v.value} ${unit} は原文のどこにあるか示されていません`);
      return { value: null };
    }
    // The words around a short span count too: `約` before it, `未満` or the unit after it.
    const whole = said + trailing(sourceText, at!);
    const clause = clauseOf(sourceText, at!);
    if (!bounded && /以下|以内|以上|未満|超/.test(whole)) {
      open(field, 'ambiguous', `「${said}」は範囲で、1つの値ではありません`);
      return { value: null, span: at };
    }
    // A span that stops inside a number (`1` of `1e1`, `27` of `275`) says another number.
    const rest = halfWidth(points(sourceText).slice(at![1]).join(''));
    const before = halfWidth(points(sourceText).slice(0, at![0]).join(''));
    if (
      (/\d$/.test(halfWidth(said)) && /^(?:\d|[.,]\d|e[-+]?\d)/i.test(rest)) ||
      (/^[\d.]/.test(halfWidth(said)) && /\d(?:[.,]|e[-+]?)?$/i.test(before))
    ) {
      open(field, 'conflict', `原文「${said}」は数値の途中で切れています`);
      return { value: null, span: at };
    }
    if (said !== undefined && !numbersIn(said).includes(v.value)) {
      open(field, 'conflict', `原文「${said}」に ${v.value} がありません`);
      return { value: null, span: at };
    }
    if (said !== undefined && (vague.test(whole) || vague.test(clause))) {
      open(field, 'ambiguous', `「${vague.test(whole) ? whole : clause}」は値が定まりません`);
      return { value: null, span: at };
    }
    // The unit is read from the text as well: 275 MPa returned as 275 GPa is not what it says.
    const named = halfWidth(unit).trim();
    if (said !== undefined && named && named !== '1' && !unitsIn(whole).includes(named)) {
      if (named !== '倍' || !whole.includes('倍')) {
        open(field, 'conflict', `原文「${said}」に単位 ${unit} がありません`);
        return { value: null, span: at };
      }
    }
    const converted = convertQuantity(v.value, unit, dimension);
    if (!converted.ok) {
      open(
        field,
        'ambiguous',
        unit
          ? `${v.value} ${unit} は換算しません。値と単位を確かめてください`
          : `${v.value} に単位がありません`,
      );
      return { value: null, span: at };
    }
    // A Poisson's ratio may be zero or negative (-1 < ν < 0.5, as the analysis takes it).
    if (!(converted.value > 0) && field !== 'material.poissonsRatio') {
      open(field, 'conflict', `${v.value} ${unit} は正の値ではありません`);
      return { value: null, span: at };
    }
    return { value: converted.value, span: at };
  };

  if (
    !keys(raw, '$', ['objective', 'constraints', 'loads', 'fixtures', 'material']) ||
    issues.length
  )
    return { issues };
  if (raw.objective !== undefined && raw.objective !== null) {
    if (keys(raw.objective, '$.objective', ['metric', 'sense', 'span'])) {
      span(raw.objective.span, '$.objective.span');
      if (raw.objective.metric !== 'mass' || raw.objective.sense !== 'minimize')
        bad('$.objective', 'value');
      else draft.objective = { metric: 'mass', sense: 'minimize' };
    }
  }
  const list = (v: unknown, path: string): unknown[] => {
    if (v === undefined) return [];
    if (!Array.isArray(v)) return (bad(path, 'list'), []);
    if (v.length > 16) return (bad(path, 'list'), []);
    return v;
  };
  /** The role, when the sentence names that face; else null with the reason in `open`. */
  const saidRole = (role: string | null, sentence: string, field: string): string | null => {
    if (role === null) return null;
    const words = labels.find((l) => l.role === role)?.words;
    if (words?.some((w) => sentence.includes(w))) return role;
    open(
      field,
      words ? 'conflict' : 'ambiguous',
      words ? `面「${role}」が原文のその文にありません` : `面「${role}」は原文と照合できません`,
    );
    return null;
  };
  /** Whether the sentence says this direction (an axis direction; others cannot be checked). */
  const saysDirection = (sentence: string, v: [number, number, number]) => {
    const n = Math.hypot(...v);
    const axis = v.map((x) => Math.round(x / n) + 0);
    return (
      v.every((x, i) => Math.abs(x / n - axis[i]!) < 1e-9) &&
      directions.some(([re, d]) => JSON.stringify(d) === JSON.stringify(axis) && re.test(sentence))
    );
  };
  list(raw.constraints, '$.constraints').forEach((c, i) => {
    const path = `$.constraints[${i}]`;
    if (!keys(c, path, ['metric', 'bound', 'value', 'unit', 'span'])) return;
    const displacement = c.metric === 'max-displacement';
    if (!displacement && c.metric !== 'yield-safety-factor') return bad(`${path}.metric`, 'value');
    if (c.bound !== 'max' && c.bound !== 'min') return bad(`${path}.bound`, 'value');
    const field = `constraints[${draft.constraints.length}].value`;
    const q = quantity(
      { value: c.value, unit: c.unit, span: c.span },
      path,
      field,
      displacement ? 'length' : 'ratio',
      true,
    );
    // §2: a displacement is an upper bound and a safety factor a lower bound, nothing else. The
    // bound is read from the text, whatever the extractor made of it: `未満` and `超` leave
    // the value itself out, which `以下` and `以上` (all the record can say) do not.
    const bound = displacement ? 'max' : 'min';
    const words = q.span ? slice(sourceText, q.span) + trailing(sourceText, q.span) : '';
    const strict = displacement ? /未満/ : /超/;
    const other = displacement ? /以上|超/ : /以下|以内|未満/;
    if (q.value !== null && (c.bound !== bound || other.test(words))) {
      open(
        field,
        'ambiguous',
        displacement ? '変位は上限（以下）だけを読みます' : '安全率は下限（以上）だけを読みます',
      );
      q.value = null;
    } else if (q.value !== null && strict.test(words)) {
      open(
        field,
        'ambiguous',
        displacement
          ? '「未満」はその値を含みません。「以下」とする値を入れ直してください'
          : '「超」はその値を含みません。「以上」とする値を入れ直してください',
      );
      q.value = null;
    }
    draft.constraints.push({
      metric: displacement ? 'max-displacement' : 'yield-safety-factor',
      bound,
      value: q.value,
      ...spanOf(q.span),
    });
  });
  list(raw.loads, '$.loads').forEach((l, i) => {
    const path = `$.loads[${i}]`;
    if (!keys(l, path, ['role', 'value', 'unit', 'direction', 'span'])) return;
    const n = draft.loads.length;
    const q = quantity(
      { value: l.value, unit: l.unit, span: l.span },
      path,
      `loads[${n}].magnitudeN`,
      'force',
    );
    let direction: DraftLoad['direction'] = null;
    const sentence = q.span ? sentenceOf(sourceText, q.span) : '';
    if (l.direction !== undefined && l.direction !== null) {
      if (!isVector(l.direction) || !l.direction.some((x) => x !== 0))
        bad(`${path}.direction`, 'value');
      else if (!saysDirection(sentence, l.direction))
        open(`loads[${n}].direction`, 'conflict', '荷重の向きが原文のその文にありません');
      else direction = l.direction;
    }
    draft.loads.push({
      role: saidRole(text(l.role, `${path}.role`), sentence, `loads[${n}].role`),
      magnitudeN: q.value,
      direction,
      ...spanOf(q.span),
    });
  });
  list(raw.fixtures, '$.fixtures').forEach((f, i) => {
    const path = `$.fixtures[${i}]`;
    if (!keys(f, path, ['role', 'kind', 'span'])) return;
    const at = span(f.span, `${path}.span`);
    if (f.kind !== 'fixed') return bad(`${path}.kind`, 'value');
    const n = draft.fixtures.length;
    const field = `fixtures[${n}].kind`;
    const clause = at ? clauseOf(sourceText, at) : '';
    let kind: DraftFixture['kind'] = 'fixed';
    // The clause that fixes the face is kept and read: `固定せず` is no fixture.
    if (!at) {
      if (f.span === undefined)
        open(field, 'ambiguous', '固定の根拠が原文のどこにあるか示されていません');
      kind = null;
    } else if (!fixing.test(clause)) {
      open(field, 'conflict', `原文「${clause}」に固定の記述がありません`);
      kind = null;
    } else if (unfixed.test(clause)) {
      open(
        field,
        'ambiguous',
        `「${clause}」は固定と言い切っていません。固定するか確かめてください`,
      );
      kind = null;
    }
    draft.fixtures.push({
      role: saidRole(
        text(f.role, `${path}.role`),
        at ? sentenceOf(sourceText, at) : '',
        `fixtures[${n}].role`,
      ),
      kind,
      ...spanOf(at),
    });
  });
  // One fixture per face. Statements that agree are one; when one of them is taken back
  // (`固定する。…固定しない。`) the face stays open, whatever order they come in.
  for (let i = draft.fixtures.length - 1; i > 0; i--) {
    const f = draft.fixtures[i]!;
    const first = draft.fixtures.findIndex((g) => g.role !== null && g.role === f.role);
    if (first < 0 || first === i) continue;
    const settled = draft.fixtures[first]!.kind !== null;
    Object.assign(draft, removeDraftItem(draft, 'fixtures', settled ? first : i));
  }
  if (raw.material !== undefined && raw.material !== null) {
    const m = raw.material;
    if (
      keys(m, '$.material', [
        'name',
        'youngsModulus',
        'poissonsRatio',
        'density',
        'yield',
        'strengthSource',
        'conditions',
      ])
    ) {
      // A quantity the text gives more than once comes as a list: one value, or a conflict.
      const of = (key: string, field: string, dimension: Dimension) => {
        const path = `$.material.${key}`;
        if (!Array.isArray(m[key]))
          return quantity(m[key], path, `material.${field}`, dimension).value;
        const before = draft.open.length;
        const values = list(m[key], path).map(
          (q, i) => quantity(q, `${path}[${i}]`, `material.${field}`, dimension).value,
        );
        if (draft.open.length > before) return null;
        if (new Set(values).size > 1) {
          open(
            `material.${field}`,
            'conflict',
            `原文に2つの値があります（${values.join(' と ')}）`,
          );
          return null;
        }
        return values[0] ?? null;
      };
      draft.material = {
        name: text(m.name, '$.material.name'),
        youngsModulusMPa: of('youngsModulus', 'youngsModulusMPa', 'pressure'),
        poissonsRatio: of('poissonsRatio', 'poissonsRatio', 'ratio'),
        densityKgM3: of('density', 'densityKgM3', 'density'),
        yieldMPa: of('yield', 'yieldMPa', 'pressure'),
        strengthSource: text(m.strengthSource, '$.material.strengthSource'),
        conditions: text(m.conditions, '$.material.conditions') ?? '',
      };
    }
  }
  return issues.length ? { issues } : { draft, issues };
}
const spanOf = (span?: [number, number]) => (span ? { span } : {});

const unit = (v: [number, number, number]): [number, number, number] => {
  const n = Math.hypot(...v);
  return [v[0] / n, v[1] / n, v[2] / n];
};
const forceOf = (l: DraftLoad): [number, number, number] | null =>
  l.magnitudeN !== null && l.direction
    ? (unit(l.direction).map((x) => Number((x * l.magnitudeN!).toPrecision(12)) + 0) as [
        number,
        number,
        number,
      ])
    : null;

/**
 * Everything that keeps the draft from being confirmed (§3.3): what the text left open and is
 * still not given, what is missing, two values for one item, variables outside their dimension.
 * The comparison with the analysis is `requirementConditionsOpen`, once a record can be made.
 */
export function requirementDraftOpen(
  draft: RequirementDraft,
  context: RequirementContext,
): RequirementOpen[] {
  const out: RequirementOpen[] = [];
  const add = (field: string, kind: RequirementOpen['kind'], detail: string) =>
    void out.push({ field, kind, detail });
  const missing = (field: string, detail: string) => add(field, 'missing', detail);
  // An item the text left open stays open until the user gives its value.
  const given = (field: string): boolean => {
    const m = /^(constraints|loads|fixtures)\[(\d+)\]\.(\w+)$/.exec(field);
    if (m) {
      const item = (
        draft[m[1] as 'constraints' | 'loads' | 'fixtures'] as unknown as Record<string, unknown>[]
      )[Number(m[2])];
      return item?.[m[3]!] !== null && item?.[m[3]!] !== undefined;
    }
    const k = /^material\.(\w+)$/.exec(field);
    return !!k && draft.material[k[1] as keyof RequirementDraft['material']] !== null;
  };
  for (const o of draft.open) if (!given(o.field)) out.push({ ...o });
  const open = (field: string) => out.some((o) => o.field === field);

  if (!draft.objective) missing('objective', '目的（質量の最小化）がありません');
  if (!draft.constraints.length) missing('constraints', '制約がありません');
  draft.constraints.forEach((c, i) => {
    const field = `constraints[${i}].value`;
    if (c.value === null) {
      if (!open(field)) missing(field, '制約の値がありません');
    } else if (!(c.value > 0)) add(field, 'conflict', '制約の値は正の数です');
    const first = draft.constraints.findIndex((d) => d.metric === c.metric);
    if (first < i)
      add(
        `constraints[${i}]`,
        'conflict',
        draft.constraints[first]!.value === c.value
          ? '同じ項目の制約が2つあります'
          : `同じ項目に2つの値があります（${draft.constraints[first]!.value ?? '未定'} と ${c.value ?? '未定'}）`,
      );
  });
  if (!draft.loads.length) missing('loads', '荷重がありません');
  draft.loads.forEach((l, i) => {
    if (l.magnitudeN === null) {
      if (!open(`loads[${i}].magnitudeN`))
        missing(`loads[${i}].magnitudeN`, '荷重の大きさがありません');
    } else if (!(l.magnitudeN > 0))
      add(`loads[${i}].magnitudeN`, 'conflict', '荷重の大きさは正の数です');
    if (!l.direction && !open(`loads[${i}].direction`))
      missing(`loads[${i}].direction`, '荷重の向きがありません');
    if (!l.role) {
      if (!open(`loads[${i}].role`)) missing(`loads[${i}].role`, '荷重面がありません');
    } else if (!context.roles.includes(l.role))
      add(`loads[${i}].role`, 'conflict', `面「${l.role}」は保護する面にありません`);
    else if (draft.loads.findIndex((d) => d.role === l.role) < i)
      add(`loads[${i}].role`, 'conflict', '同じ面に荷重が2つあります');
  });
  if (!draft.fixtures.length) missing('fixtures', '取付（拘束）面がありません');
  draft.fixtures.forEach((f, i) => {
    if (f.kind === null && !open(`fixtures[${i}].kind`))
      missing(`fixtures[${i}].kind`, '拘束の種類がありません');
    if (!f.role) {
      if (!open(`fixtures[${i}].role`))
        missing(`fixtures[${i}].role`, '取付（拘束）面がありません');
    } else if (!context.roles.includes(f.role))
      add(`fixtures[${i}].role`, 'conflict', `面「${f.role}」は保護する面にありません`);
    else if (draft.fixtures.findIndex((d) => d.role === f.role) < i)
      add(`fixtures[${i}].role`, 'conflict', '同じ面に取付が2つあります');
  });
  const m = draft.material;
  const need = (key: keyof RequirementDraft['material'], label: string) => {
    if (m[key] === null && !open(`material.${key}`))
      missing(`material.${key}`, `${label}がありません`);
  };
  need('name', '材種');
  need('youngsModulusMPa', 'ヤング率');
  need('poissonsRatio', 'ポアソン比');
  need('densityKgM3', '密度');
  need('yieldMPa', '降伏強さ');
  need('strengthSource', '強度の出典');
  // The range the analysis and the saved record take.
  if (m.poissonsRatio !== null && !(m.poissonsRatio > -1 && m.poissonsRatio < 0.5))
    add('material.poissonsRatio', 'conflict', 'ポアソン比は -1 より大きく 0.5 より小さい値です');
  for (const key of ['youngsModulusMPa', 'densityKgM3', 'yieldMPa'] as const)
    if (m[key] !== null && !(m[key]! > 0)) add(`material.${key}`, 'conflict', '正の数です');

  if (!context.variables.length) missing('variables', '設計変数がありません');
  if (context.variables.length > 8) add('variables', 'conflict', '設計変数は8個までです');
  context.variables.forEach((v, i) => {
    const field = `variables[${i}]`;
    if (!context.parameters.some((p) => p.id === v.parameterId))
      return add(field, 'conflict', `寸法「${v.parameterId}」が基準CADにありません`);
    if (context.variables.findIndex((d) => d.parameterId === v.parameterId) < i)
      return add(field, 'conflict', `寸法「${v.parameterId}」が2回あります`);
    if (![v.min, v.max, v.initial].every(Number.isFinite))
      return missing(field, `「${v.name}」の範囲がありません`);
    if (!(v.min > 0) || v.min >= v.max)
      return add(field, 'conflict', `「${v.name}」の範囲（${v.min}〜${v.max} mm）が成り立ちません`);
    if (v.initial < v.min || v.initial > v.max)
      add(field, 'conflict', `「${v.name}」の初期値 ${v.initial} mm が範囲の外です`);
  });
  return out;
}

export const defaultDesignLimits: DesignRequirement['limits'] = Object.freeze({
  generations: 8,
  evaluations: 16,
  secondsPerEvaluation: 300,
});

/**
 * The draft as the requirement of a record, with nothing open and not confirmed; undefined while
 * `requirementDraftOpen` lists anything. `previous` keeps the identity of a requirement being
 * edited (its id and limits; the revision is the record's business, `updateDesignRequirement`).
 */
export function requirementFromDraft(
  draft: RequirementDraft,
  context: RequirementContext,
  previous?: Pick<DesignRequirement, 'id' | 'limits' | 'loadCase'> &
    Partial<Pick<DesignRequirement, 'constraints'>>,
): Omit<DesignRequirement, 'revision' | 'confirmation'> | undefined {
  if (requirementDraftOpen(draft, context).length) return undefined;
  const m = draft.material;
  // A load that is still the saved one keeps its saved vector: a magnitude and a direction read
  // from it and multiplied again differ from it in the last digits, which is no change.
  const force = (l: DraftLoad) => {
    const before = previous?.loadCase.loads.find((p) => {
      const d = draftLoadOf(p);
      return (
        p.role === l.role &&
        d.magnitudeN === l.magnitudeN &&
        JSON.stringify(d.direction) === JSON.stringify(l.direction)
      );
    });
    return before ? ([...before.forceN] as [number, number, number]) : forceOf(l)!;
  };
  return {
    id: previous?.id ?? 'REQ-1',
    sourceText: draft.sourceText,
    objective: draft.objective!,
    constraints: draft.constraints.map((c) => ({
      // An edited requirement keeps the ids its constraints had (one per measure).
      id:
        previous?.constraints?.find((p) => p.metric === c.metric)?.id ??
        (c.metric === 'max-displacement' ? 'C-disp' : 'C-sf'),
      metric: c.metric,
      bound: c.bound,
      value: c.value!,
      unit: c.metric === 'max-displacement' ? ('mm' as const) : ('1' as const),
      ...spanOf(c.span),
    })),
    loadCase: {
      id: previous?.loadCase.id ?? 'LC-1',
      loads: draft.loads.map((l) => ({ role: l.role!, forceN: force(l), ...spanOf(l.span) })),
      fixtures: draft.fixtures.map((f) => ({ role: f.role!, kind: f.kind! })),
    },
    material: {
      name: m.name!,
      youngsModulusMPa: m.youngsModulusMPa!,
      poissonsRatio: m.poissonsRatio!,
      densityKgM3: m.densityKgM3!,
      yieldMPa: m.yieldMPa!,
      strengthSource: m.strengthSource!,
      conditions: m.conditions,
    },
    limits: { ...(previous?.limits ?? defaultDesignLimits) },
    open: [],
  };
}

const draftLoadOf = (l: DesignRequirement['loadCase']['loads'][number]): DraftLoad => ({
  role: l.role,
  magnitudeN: Number(Math.hypot(...l.forceN).toPrecision(12)),
  direction: unit(l.forceN).map((x) => Number(x.toPrecision(12)) + 0) as [number, number, number],
  ...spanOf(l.span),
});

/**
 * A newly read draft in the place of the one being edited. Material values the user gave by hand
 * for what the text does not speak of are kept; what the text speaks of but leaves open (an
 * approximate, bounded or contradictory value) is asked again, not answered by the old value.
 */
export function mergeExtractedDraft(
  previous: RequirementDraft,
  parsed: RequirementDraft,
): RequirementDraft {
  const material = Object.fromEntries(
    Object.entries(parsed.material).map(([k, v]) => [
      k,
      v !== null && v !== ''
        ? v
        : parsed.open.some((o) => o.field === `material.${k}`)
          ? v
          : previous.material[k as keyof RequirementDraft['material']],
    ]),
  ) as RequirementDraft['material'];
  return { ...structuredClone(parsed), material };
}

/**
 * The draft without one of its items. What the text left open about that item goes with it, and
 * what it left open about the items after it follows them to their new places.
 */
export function removeDraftItem(
  draft: RequirementDraft,
  list: 'constraints' | 'loads' | 'fixtures',
  index: number,
): RequirementDraft {
  const next = structuredClone(draft);
  next[list].splice(index, 1);
  next.open = next.open.flatMap((o) => {
    const m = /^(\w+)\[(\d+)\](.*)$/.exec(o.field);
    if (!m || m[1] !== list) return [o];
    const at = Number(m[2]);
    if (at === index) return [];
    return [at > index ? { ...o, field: `${list}[${at - 1}]${m[3]}` } : o];
  });
  return next;
}

/** A saved requirement as a draft again, to show and edit it. */
export function draftFromRequirement(requirement: DesignRequirement): RequirementDraft {
  return {
    sourceText: requirement.sourceText,
    objective: { ...requirement.objective },
    constraints: requirement.constraints.map((c) => ({
      metric: c.metric,
      bound: c.bound,
      value: c.value,
      ...spanOf(c.span),
    })),
    loads: requirement.loadCase.loads.map(draftLoadOf),
    fixtures: requirement.loadCase.fixtures.map((f) => ({ role: f.role, kind: f.kind })),
    material: { ...requirement.material },
    open: requirement.open.map((o) => ({ ...o })),
  };
}

const conditionDetails: Record<string, string> = {
  study:
    '対象の解析が線形静解析でないか、最大変位と最大ミーゼス応力の収束確認（2水準以上）がありません',
  material: '要求の材料（ヤング率・ポアソン比・密度）が解析版の材料と違います',
  loads: '要求の荷重（面・向き・大きさ）が解析版の荷重と違います',
  fixtures: '要求の取付（拘束）が解析版の拘束と違います',
};
/**
 * §3.3: the requirement against the analysis it will be judged on (`designConditionsIssue`, the
 * check the evaluations and the adoption use). Empty when they agree.
 */
export function requirementConditionsOpen(
  record: DesignRecord,
  base: OptimizationBase,
): RequirementOpen[] {
  const issue = designConditionsIssue(record, base);
  return issue
    ? [
        {
          field: issue === 'study' ? 'base.studyId' : issue === 'material' ? 'material' : issue,
          kind: 'conflict',
          detail: conditionDetails[issue] ?? issue,
        },
      ]
    : [];
}

const directions: [RegExp, [number, number, number]][] = [
  [/[+＋]\s*[xXｘＸ]|[xXｘＸ]\s*(?:軸)?\s*(?:の)?(?:正|プラス)/, [1, 0, 0]],
  [/[-−ー－]\s*[xXｘＸ]|[xXｘＸ]\s*(?:軸)?\s*(?:の)?(?:負|マイナス)/, [-1, 0, 0]],
  [/[+＋]\s*[yYｙＹ]|[yYｙＹ]\s*(?:軸)?\s*(?:の)?(?:正|プラス)/, [0, 1, 0]],
  [/[-−ー－]\s*[yYｙＹ]|[yYｙＹ]\s*(?:軸)?\s*(?:の)?(?:負|マイナス)/, [0, -1, 0]],
  [/[+＋]\s*[zZｚＺ]|[zZｚＺ]\s*(?:軸)?\s*(?:の)?(?:正|プラス)|上向き/, [0, 0, 1]],
  [/[-−ー－]\s*[zZｚＺ]|[zZｚＺ]\s*(?:軸)?\s*(?:の)?(?:負|マイナス)|下向き/, [0, 0, -1]],
];
const number = String.raw`(?:約|およそ)?\s*([-+]?(?:\d[\d,]*\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)`;
// What may follow a value and belongs to it: a bound, a word that makes it approximate, the
// other end of a range. The span takes them, so the check of the text sees them.
const tail = String.raw`\s*(?:以下|以内|以上|未満|超|程度|前後|くらい|ぐらい|ほど|倍|(?:[〜～~]|から)\s*[\d.,]+\s*[a-zA-Zµμ/³²^\d]*)*`;
/**
 * The rule extractor (U4): reads the demo's kind of sentence without an AI. Its result goes
 * through `parseRequirementDraft` like any other extractor's. It reads only what the text says:
 * a material's name does not bring values with it.
 */
export function ruleRequirementExtractor(
  labels: FaceLabels = defaultFaceLabels,
): RequirementExtractor {
  return async (text) => {
    // Offsets below are UTF-16; spans are code points.
    const at = (from: number, to: number): [number, number] => [
      points(text.slice(0, from)).length,
      points(text.slice(0, to)).length,
    ];
    const all = (re: RegExp) => [...text.matchAll(re)];
    const value = (m: RegExpMatchArray) => Number(halfWidth(m[1]!).replaceAll(',', ''));
    const start = (index: number) =>
      Math.max(text.lastIndexOf('。', index - 1), text.lastIndexOf('\n', index - 1)) + 1;
    const sentence = (index: number) => {
      const from = start(index);
      const end = text.indexOf('。', index);
      return text.slice(from, end < 0 ? undefined : end);
    };
    // The face named last before the place, or else first after it, in the same sentence.
    const role = (index: number) => {
      const from = start(index);
      const found = labels
        .flatMap((l) =>
          l.words.flatMap((w) =>
            [...sentence(index).matchAll(new RegExp(w, 'g'))].map((m) => ({
              role: l.role,
              at: from + m.index!,
            })),
          ),
        )
        .sort((a, b) => a.at - b.at);
      return (found.filter((f) => f.at < index).at(-1) ?? found[0])?.role ?? null;
    };
    const constraints = [
      ...all(new RegExp(String.raw`変位[^。\n\d約]{0,6}${number}\s*([a-zA-Zµμ]*)${tail}`, 'g')).map(
        (m) => ({
          metric: 'max-displacement',
          bound: /以上|超/.test(m[0]) ? 'min' : 'max',
          value: value(m),
          unit: m[2] ?? '',
          span: at(m.index!, m.index! + m[0].length),
        }),
      ),
      ...all(new RegExp(String.raw`安全率[^。\n\d約]{0,6}${number}${tail}`, 'g')).map((m) => ({
        metric: 'yield-safety-factor',
        bound: /以下|以内|未満/.test(m[0]) ? 'max' : 'min',
        value: value(m),
        unit: '1',
        span: at(m.index!, m.index! + m[0].length),
      })),
    ];
    const forces = all(
      new RegExp(String.raw`${number}\s*(kN|N|kgf|kg|lbf|ｋＮ|Ｎ)(?![a-zA-Z/])${tail}`, 'g'),
    ).filter((m) => /荷重|力|かけ|加え|負荷/.test(sentence(m.index!)));
    /**
     * The direction said for the force at [from, to): the one right before its value (`+x方向
     * 500 N`) or right after it (`500 Nを下向きに`). A sentence with one force may say its
     * one direction anywhere. A direction that may belong to another force is not taken.
     */
    const directionAt = (from: number, to: number) => {
      const first = start(from);
      const stop = text.indexOf('。', from);
      const last = stop < 0 ? text.length : stop;
      const found = directions.flatMap(([re, vector]) =>
        [...text.slice(first, last).matchAll(new RegExp(re.source, 'g'))].map((d) => ({
          at: first + d.index!,
          end: first + d.index! + d[0].length,
          vector,
        })),
      );
      const beside =
        found.find(
          (d) => d.end <= from && /^\s*(?:方向)?(?:に|へ)?\s*$/.test(text.slice(d.end, from)),
        ) ?? found.find((d) => d.at >= to && /^\s*[をはが]?\s*$/.test(text.slice(to, d.at)));
      if (beside) return beside.vector;
      const alone = !forces.some((f) => f.index! !== from && f.index! >= first && f.index! < last);
      const said = new Set(found.map((d) => JSON.stringify(d.vector)));
      return alone && said.size === 1 ? found[0]!.vector : undefined;
    };
    const loads = forces.map((m) => {
      const direction = directionAt(m.index!, m.index! + m[0].length);
      // The span takes the direction's words when they stand right before the number.
      const lead =
        /(?:[+＋\-−ー－]\s*[xyzXYZｘｙｚＸＹＺ]|上向き|下向き)\s*(?:方向)?(?:に|へ)?\s*$/.exec(
          text.slice(0, m.index!),
        );
      return {
        role: role(m.index!),
        value: value(m),
        unit: halfWidth(m[2]!),
        ...(direction ? { direction } : {}),
        span: at(lead ? lead.index : m.index!, m.index! + m[0].length),
      };
    });
    // The clause that says it goes with the fixture, so the check can read the whole of it
    // (`固定せず` is returned as it stands and stopped there, like any extractor's).
    const fixtures = all(/固定|拘束/g).map((m) => {
      const from =
        Math.max(...['、', '，', ',', '。', '\n'].map((c) => text.lastIndexOf(c, m.index! - 1))) +
        1;
      const ends = ['、', '，', ',', '。', '\n']
        .map((c) => text.indexOf(c, m.index!))
        .filter((i) => i >= 0);
      const to = ends.length ? Math.min(...ends) : text.length;
      return { role: role(m.index!), kind: 'fixed', span: at(from, to) };
    });
    // Every statement is returned: the check keeps one per face, and a contradiction open.
    // Every place the text gives the quantity: two that differ are a conflict, not a choice.
    const quantity = (re: RegExp) => {
      const found = all(new RegExp(re.source, 'g')).map((m) => ({
        value: value(m),
        unit: m[2] ?? '',
        span: at(m.index!, m.index! + m[0].length),
      }));
      return found.length > 1 ? found : found[0];
    };
    const units = String.raw`\s*([a-zA-Z/³²^\d]*[a-zA-Z³²\d])?`;
    const name = /(?:材料|材質|材種)[はを：:\s]*([A-Za-z0-9][A-Za-z0-9-]*)/.exec(text)?.[1];
    const source = /(?:出典|出所)[はを：:\s]*([^。\n]+)/.exec(text)?.[1];
    const material = {
      ...(name ? { name } : {}),
      youngsModulus: quantity(
        new RegExp(String.raw`ヤング率[^。\n\d約]{0,6}${number}${units}${tail}`),
      ),
      poissonsRatio: quantity(new RegExp(String.raw`ポアソン比[^。\n\d約]{0,6}${number}()${tail}`)),
      density: quantity(new RegExp(String.raw`密度[^。\n\d約]{0,6}${number}${units}${tail}`)),
      yield: quantity(
        new RegExp(
          String.raw`(?:降伏強さ|降伏応力|降伏点|耐力)[^。\n\d約]{0,6}${number}${units}${tail}`,
        ),
      ),
      ...(source ? { strengthSource: source.trim() } : {}),
    };
    const light = /軽く|軽量|質量[^。\n]{0,8}(?:最小|小さく|減ら)/.exec(text);
    return JSON.parse(
      JSON.stringify({
        ...(light
          ? {
              objective: {
                metric: 'mass',
                sense: 'minimize',
                span: at(light.index, light.index + light[0].length),
              },
            }
          : {}),
        constraints,
        loads,
        fixtures,
        material,
      }),
    ) as unknown;
  };
}
