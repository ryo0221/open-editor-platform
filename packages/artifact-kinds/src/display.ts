// The deliverable display (docs/deliverable-display-design.md): what a Host needs to show an
// Artifact of any kind as a card — its family and icon name, and a summary of a change counted in
// the kind's own units. Headless: no React, no Host workflow or approval state.
import { previewCapability, type KindPreview } from './preview';
import type { DomainDiff, SemanticChange } from '@editor-platform/editor-core';
import { contentHash } from '@editor-platform/artifact-core';
import type { KindConformance, KindOperations } from './operations';
import { prepareOperations, reviewDiffOf } from './operations';
import { keyAt, type StructuralKey } from './structural-diff';

/** Version of this display contract; a Host records it with every summary it shows. */
export const DISPLAY_CONTRACT = 'deliverable-display@1' as const;

export const DISPLAY_FAMILIES = [
  'document',
  'slide',
  'sheet',
  'diagram',
  'whiteboard',
  'design',
  'cad',
  'bim',
  'video',
  'map',
  'code',
  'data',
  'other',
] as const;
export type DisplayFamily = (typeof DISPLAY_FAMILIES)[number];

/**
 * Icon names a Host maps to its own pictures. The first names are one per family; a kind may name
 * a more specific one from this list. A Host that lacks one uses the family's.
 */
export const DISPLAY_ICONS = [
  ...DISPLAY_FAMILIES,
  'mindmap',
  'schedule',
  'process',
  'finance',
  'kpi',
  'analysis',
  'estimate',
  'drawing',
  'circuit',
  'factory',
  'construction',
  'simulation',
  'character',
  'animation',
  'review',
  'file',
  'workflow',
] as const;
export type DisplayIcon = (typeof DISPLAY_ICONS)[number];

export type DisplayLocale = 'ja' | 'en';
export type DisplayLabel = Readonly<Record<DisplayLocale, string>>;

/** One unit a change is counted in (a paragraph, a slide, a row, a member). */
export interface DisplayUnit {
  id: string;
  label: DisplayLabel;
  /**
   * For the shared structural diff: the JSON Pointer of the collection whose members are counted
   * (`*` is one segment). A change at or below `<at>/<member>` counts for that member.
   */
  at?: string;
  /**
   * The members under `at` are the members of another unit (by the same ID), for example the
   * layout entries of nodes: a change there counts for that unit's member, not a member of its own.
   */
  sameMembersAs?: string;
  /** The field that names a member of an array collection (`id` when absent). */
  memberKey?: string;
  /**
   * For the unit check: a valid new member made from a copy of the last one with its new ID
   * already set (for example fresh values for other fields that must be unique). Absent: the
   * copy as it is. The check runs only when the content with it still passes `validate`.
   * `content` is the content it goes into: read it to pick free values, and add there only what
   * the new member cannot be without (its settlement entry, its layout, its place in a parent),
   * which `companions` then declares when it counts. A member keyed by ID in an object may get
   * another ID in the form the kind requires.
   */
  sampleMember?(copy: unknown, id: string, content: unknown): unknown;
  /**
   * For the unit check: a copy of a member with one field people edit changed to another value the
   * kind accepts. Absent: the check changes the member's own texts and numbers, one at a time.
   * `content` is the content it is in (read it only).
   */
  sampleChange?(copy: unknown, content: unknown): unknown;
  /**
   * For the unit check: what adding one member always changes besides it, in other units or in
   * this one (the parent node whose children list gains it, the definition every metric needs),
   * as exact counts. Removing one member changes the same with added read as removed.
   */
  companions?: readonly Readonly<{ unit: string; added?: number; changed?: number }>[];
}

export interface KindDisplay {
  family: DisplayFamily;
  iconName?: DisplayIcon;
  /** Units in the order a summary lists them. */
  units?: readonly DisplayUnit[];
  /**
   * For a kind with its own review diff: the unit of one change (an ID from `units`). The member
   * counted is the change's `elementId`, which must name one member across the whole content; an
   * artifact-level change (empty `elementId`) counts as a setting. Undefined falls back to the units' `at`, then to the shared "element" unit.
   */
  unitOf?(change: SemanticChange): string | undefined;
  /**
   * What preview a Host can ask for and how it is made (`renderPreview`). Absent: the default
   * outline where the kind has units with a collection, else none.
   */
  preview?: Readonly<KindPreview>;
}

/** The shared units every summary may use besides the kind's own. */
export const ELEMENT_UNIT: DisplayUnit = Object.freeze({
  id: 'element',
  label: Object.freeze({ ja: '要素', en: 'element' }),
});
export const SETTING_UNIT: DisplayUnit = Object.freeze({
  id: 'setting',
  label: Object.freeze({ ja: '設定', en: 'setting' }),
});

export interface ChangeSummaryUnit {
  unit: string;
  label: DisplayLabel;
  added: number;
  changed: number;
  removed: number;
  /** Labels of the counted members when the diff names them, in diff order (at most 20). */
  labels: readonly string[];
}

export interface ChangeSummary {
  contract: typeof DISPLAY_CONTRACT;
  kind: string;
  /** The review diff the summary was counted from (`structure` for the shared one). */
  basis: string;
  units: readonly ChangeSummaryUnit[];
  /** Whether an order changed (not counted in any unit). */
  reordered: boolean;
  /** Saved display settings (views, layouts) the review diff reports apart: changed or not. */
  viewChanged: boolean;
  /**
   * Changes the review diff reports only as raw paths (its fallback), so no unit counts them. A
   * Host shows them as other changes; they are never dropped.
   */
  unlisted: number;
  /** How many changes the review diff reported. */
  changes: number;
}

/** What `summarizeChange` reads from a kind (a RegisteredKind or a KindDefinition satisfies it). */
export interface DisplayKind<C> {
  kind: string;
  validate(content: unknown): boolean;
  operations?: KindOperations<C>;
  display?: KindDisplay;
}

const LABEL_LIMIT = 20;

/** Problems in a display declaration (empty when it is usable). */
export function displayProblems(display: KindDisplay): string[] {
  const out: string[] = [];
  if (!DISPLAY_FAMILIES.includes(display.family))
    out.push(`unknown family ${String(display.family)}`);
  if (display.iconName !== undefined && !DISPLAY_ICONS.includes(display.iconName))
    out.push(`unknown icon ${String(display.iconName)}`);
  const ids = new Set<string>();
  for (const unit of display.units ?? []) {
    if (!unit.id || unit.id === ELEMENT_UNIT.id || unit.id === SETTING_UNIT.id)
      out.push(`unit id ${JSON.stringify(unit.id)} is empty or shared`);
    if (ids.has(unit.id)) out.push(`unit ${unit.id} declared twice`);
    ids.add(unit.id);
    if (!unit.label?.ja?.trim() || !unit.label?.en?.trim())
      out.push(`unit ${unit.id} needs ja and en labels`);
    if (unit.memberKey !== undefined && (!unit.at || !unit.memberKey.trim()))
      out.push(`unit ${unit.id}: memberKey needs at`);
    if (unit.at !== undefined && !/^(\/[^/]+)+$/.test(unit.at))
      out.push(`unit ${unit.id}: at must be a JSON Pointer`);
    if (unit.sameMembersAs !== undefined) {
      const target = (display.units ?? []).find((u) => u.id === unit.sameMembersAs);
      if (!unit.at || !target || target.sameMembersAs !== undefined || !target.at)
        out.push(
          `unit ${unit.id}: sameMembersAs needs at and another unit that counts its own members`,
        );
      else if (target.at.includes('*'))
        out.push(`unit ${unit.id}: sameMembersAs needs a unit whose at names one collection`);
    }
    for (const c of unit.companions ?? []) {
      const counts = [c.added ?? 0, c.changed ?? 0];
      if (!(display.units ?? []).some((u) => u.id === c.unit && u.at))
        out.push(`unit ${unit.id}: companion ${c.unit} is not a unit with at`);
      if (counts.some((n) => !Number.isInteger(n) || n < 0) || counts.every((n) => n === 0))
        out.push(`unit ${unit.id}: companion ${c.unit} needs whole counts above zero`);
    }
  }
  if (display.preview && !['outline', 'image', 'none'].includes(display.preview.capability))
    out.push(`unknown preview capability ${String(display.preview.capability)}`);
  if (display.preview?.capability === 'image' && typeof display.preview.image !== 'function')
    out.push('an image preview needs image()');
  for (const name of display.preview?.inputs ?? [])
    if (typeof name !== 'string' || !/^[a-z][a-z0-9.-]{0,63}$/.test(name))
      out.push(`preview input ${JSON.stringify(name)} needs a lowercase name`);
  return out;
}

/** The display with its defaults filled in (a kind without one is `other`). */
export function displayOf(kind: { display?: KindDisplay }): Required<
  Pick<KindDisplay, 'family' | 'iconName' | 'units'>
> & {
  preview: { capability: KindPreview['capability']; inputs?: readonly string[] };
} {
  const d = kind.display;
  return {
    family: d?.family ?? 'other',
    iconName: d?.iconName ?? d?.family ?? 'other',
    units: d?.units ?? [],
    preview: {
      capability: previewCapability(kind),
      ...(d?.preview?.inputs?.length ? { inputs: [...d.preview.inputs] } : {}),
    },
  };
}

const segmentsOf = (pointer: string) => pointer.split('/').slice(1);

/**
 * Indexes built while one summary is counted (`counting`): array members by ID, and each unit's
 * member IDs per content. Counting then costs about one pass over the contents plus a constant per
 * change, instead of a scan of the contents for every change (a diff of thousands of changes over
 * large contents would otherwise hold the Host for seconds). Outside a count nothing is cached, so
 * a caller's later edit to its objects is never read from a stale index.
 */
let scope:
  | {
      ids: WeakMap<readonly unknown[], Map<string, Map<string, number>>>;
      units: WeakMap<object, Map<string, Set<string>>>;
    }
  | undefined;
function counting<T>(run: () => T): T {
  if (scope) return run();
  scope = { ids: new WeakMap(), units: new WeakMap() };
  try {
    return run();
  } finally {
    scope = undefined;
  }
}
/** Where in the list the first member with this ID under `key` is, or -1. */
function memberAt(list: readonly unknown[], id: string, key = 'id'): number {
  const of = (m: unknown) => (m as Record<string, unknown> | null)?.[key];
  if (!scope) return list.findIndex((m) => of(m) === id);
  let byKey = scope.ids.get(list);
  if (!byKey) scope.ids.set(list, (byKey = new Map()));
  let index = byKey.get(key);
  if (!index) {
    index = new Map();
    for (const [i, m] of list.entries()) {
      const v = of(m);
      if (typeof v === 'string' && !index.has(v)) index.set(v, i);
    }
    byKey.set(key, index);
  }
  return index.get(id) ?? -1;
}
/** The member keys a kind declares, as the structural diff takes them. */
const keysOf = (display: KindDisplay | undefined): StructuralKey[] =>
  (display?.units ?? []).flatMap((u) =>
    u.at && u.memberKey ? [{ at: u.at, key: u.memberKey }] : [],
  );
/** Whether a unit's collections in `side` hold a member with this ID. */
function unitHolds(side: unknown, unit: DisplayUnit, id: string): boolean {
  if (!scope || !side || typeof side !== 'object')
    return collectionsAt(side, unit.at!).some((list) =>
      membersOf(list, unit.memberKey).some(([m]) => m === id),
    );
  let perUnit = scope.units.get(side);
  if (!perUnit) scope.units.set(side, (perUnit = new Map()));
  const key = `${unit.at}\u0000${unit.memberKey ?? 'id'}`;
  let ids = perUnit.get(key);
  if (!ids) {
    ids = new Set(
      collectionsAt(side, unit.at!).flatMap((list) =>
        membersOf(list, unit.memberKey).map(([m]) => m),
      ),
    );
    perUnit.set(key, ids);
  }
  return ids.has(id);
}
/** The member a structural property path names under `at`, or undefined when it is not under it. */
function memberUnder(
  at: string,
  property: string,
  contents?: ChangeContents,
  keys: readonly StructuralKey[] = [],
): { member: string; rest: number; collection: string } | undefined {
  const pattern = segmentsOf(at);
  const path = segmentsOf(property);
  if (path.length <= pattern.length) return undefined;
  for (const [i, p] of pattern.entries()) if (p !== '*' && p !== path[i]) return undefined;
  const memberAt = pattern.length;
  // An object key is the member ID as it is, even when it looks like an encoded array member
  // (`["x"]`): only a member of an array is named by its encoded ID.
  const containers = contents
    ? [contents.after, contents.before].map((c) => nodeAt(c, path.slice(0, memberAt), keys))
    : [];
  const keyed = containers.some((c) => !!c && typeof c === 'object' && !Array.isArray(c));
  const raw = unescape(path[memberAt]);
  return {
    member: keyed ? raw : memberId(raw),
    rest: path.length - memberAt - 1,
    collection: `/${path.slice(0, memberAt).join('/')}`,
  };
}
const unescape = (segment: string) => segment.replace(/~1/g, '/').replace(/~0/g, '~');
/**
 * The value a structural path names (array members by encoded ID — their declared member key,
 * else `id` — or by index).
 */
function nodeAt(
  content: unknown,
  segments: readonly string[],
  keys: readonly StructuralKey[] = [],
): unknown {
  let node = content;
  // The real JSON Pointer (indices) so far, which the declared member keys are matched against.
  let pointer = '';
  for (const segment of segments) {
    if (!node || typeof node !== 'object') return undefined;
    const key = unescape(segment);
    if (Array.isArray(node)) {
      const id = memberId(key);
      const at = id !== key ? memberAt(node, id, keyAt(keys, pointer)) : Number(key);
      pointer += `/${at}`;
      node = at >= 0 ? (node as unknown[])[at] : undefined;
    } else {
      node = (node as Record<string, unknown>)[key];
      pointer += `/${segment}`;
    }
  }
  return node;
}
/** A member's ID from an array path segment: `["id"]` for a member matched by ID, else the key. */
function memberId(raw: string): string {
  if (raw.startsWith('[') && raw.endsWith(']')) {
    try {
      const id = JSON.parse(raw.slice(1, -1)) as unknown;
      if (typeof id === 'string') return id;
    } catch {
      /* not an ID segment */
    }
  }
  return raw;
}

interface Placed {
  unit: DisplayUnit;
  member: string;
  /**
   * Which member this is across the whole content: the path of the collection that holds it and
   * its ID, so members with the same ID under different parents stay apart.
   */
  key: string;
  /** The change adds or removes the member itself (not something inside it). */
  whole: boolean;
}

/** The two contents a change was computed from, when the caller has them. */
export interface ChangeContents {
  before: unknown;
  after: unknown;
}

type Collection = unknown[] | Record<string, unknown>;
/**
 * The collections a JSON Pointer pattern names (`*` walks arrays and objects): arrays (members by
 * `id`, else by index) and objects keyed by member ID.
 */
export function collectionsAt(content: unknown, at: string): Collection[] {
  let level: unknown[] = [content];
  for (const segment of segmentsOf(at)) {
    const key = segment.replace(/~1/g, '/').replace(/~0/g, '~');
    level = level.flatMap((node) => {
      if (!node || typeof node !== 'object') return [];
      if (key === '*') return Object.values(node as Record<string, unknown>);
      const next = (node as Record<string, unknown>)[key];
      return next === undefined ? [] : [next];
    });
  }
  return level.filter((node): node is Collection => !!node && typeof node === 'object');
}
/** The same collections with their structural paths (as the shared structural diff names them). */
function collectionsWithPath(content: unknown, at: string): { path: string; list: Collection }[] {
  let level: { path: string; node: unknown }[] = [{ path: '', node: content }];
  for (const segment of segmentsOf(at)) {
    const key = unescape(segment);
    level = level.flatMap(({ path, node }) => {
      if (!node || typeof node !== 'object') return [];
      if (key === '*')
        return Array.isArray(node)
          ? node.map((m, i) => {
              const id = idOf(m);
              return {
                path: `${path}/${id !== undefined ? escapeSegment(`[${JSON.stringify(id)}]`) : i}`,
                node: m,
              };
            })
          : Object.entries(node).map(([k, v]) => ({
              path: `${path}/${escapeSegment(k)}`,
              node: v,
            }));
      const next = (node as Record<string, unknown>)[key];
      return next === undefined ? [] : [{ path: `${path}/${segment}`, node: next }];
    });
  }
  return level
    .filter((x): x is { path: string; node: Collection } => !!x.node && typeof x.node === 'object')
    .map(({ path, node }) => ({ path, list: node }));
}
const escapeSegment = (k: string) => k.replace(/~/g, '~0').replace(/\//g, '~1');
/** The members of a collection with their IDs. */
export function membersOf(collection: Collection, key = 'id'): [string, unknown][] {
  return Array.isArray(collection)
    ? collection.map((m, i) => [idOf(m, key) ?? String(i), m])
    : Object.entries(collection);
}
const idOf = (member: unknown, key = 'id'): string | undefined => {
  const id =
    member && typeof member === 'object' ? (member as Record<string, unknown>)[key] : undefined;
  return typeof id === 'string' ? id : undefined;
};

function place(
  display: KindDisplay | undefined,
  change: SemanticChange,
  contents?: ChangeContents,
): Placed[] {
  const units = display?.units ?? [];
  const keys = keysOf(display);
  const byId = (id: string | undefined) => units.find((u) => u.id === id);
  const whole = change.kind === 'added' || change.kind === 'removed';
  const value =
    change.kind === 'added' ? change.after : change.kind === 'removed' ? change.before : undefined;
  // A kind diff adds or removes members; the shared structural diff names an added or removed
  // property by its parent's ID too, so there only a value that is the member itself counts.
  const ownWhole = whole && (change.domain !== 'structure' || idOf(value) === change.elementId);
  const keyOf = (collection: string, member: string) => `${collection}\u0000${member}`;
  const setting = (): Placed[] => [
    { unit: SETTING_UNIT, member: change.property, key: change.property, whole: false },
  ];
  const chosen = display?.unitOf ? byId(display.unitOf(change)) : undefined;
  if (chosen) {
    if (!change.elementId) return setting();
    // A kind diff names each member by one ID across the whole content.
    return [{ unit: chosen, member: change.elementId, key: change.elementId, whole: ownWhole }];
  }
  // A kind with its own review diff names members by ID: the unit is the one whose collection
  // holds a member with that ID (in the content after the change, else before it).
  if (change.domain !== 'structure' && change.elementId && contents) {
    for (const side of [contents.after, contents.before])
      for (const unit of units) {
        if (!unit.at || unit.sameMembersAs) continue;
        if (unitHolds(side, unit, change.elementId))
          return [{ unit, member: change.elementId, key: change.elementId, whole }];
      }
  }
  // The longest matching `at` wins, so a kind may count members of a nested collection apart.
  let best:
    | { unit: DisplayUnit; member: string; rest: number; collection: string; depth: number }
    | undefined;
  for (const unit of units) {
    if (!unit.at) continue;
    const depth = segmentsOf(unit.at).length;
    const m = memberUnder(unit.at, change.property, contents, keys);
    if (m && (!best || depth > best.depth)) best = { unit, ...m, depth };
  }
  if (best) {
    const target = best.unit.sameMembersAs ? byId(best.unit.sameMembersAs) : undefined;
    // An entry beside a member (its layout) neither adds nor removes the member itself. The
    // member is the one in the target's collection (whose `at` names exactly one collection).
    if (target)
      return [
        { unit: target, member: best.member, key: keyOf(target.at!, best.member), whole: false },
      ];
    return [
      {
        unit: best.unit,
        member: best.member,
        key: keyOf(best.collection, best.member),
        whole: best.rest === 0,
      },
    ];
  }
  // A collection, or a container holding collections, added or removed whole (absent before or
  // after): each member of every declared collection inside it counts.
  const inside =
    value && typeof value === 'object' ? membersInside(units, change.property, value) : [];
  if (inside.length) return inside;
  if (!change.elementId) return setting();
  // The member itself is added or removed only when the added or removed value is that member
  // (the structural diff names an added property by its parent's ID too).
  return [
    {
      unit: ELEMENT_UNIT,
      member: change.elementId,
      key:
        change.domain === 'structure'
          ? structuralKey(change, contents, keysOf(display))
          : change.elementId,
      whole: ownWhole,
    },
  ];
}
/**
 * The shared structural diff names a change by its nearest object with an ID: that object is
 * the one at the last path segment naming that ID (else the ID alone, for the content's root).
 */
function structuralKey(
  change: SemanticChange,
  contents?: ChangeContents,
  keys: readonly StructuralKey[] = [],
): string {
  const path = segmentsOf(change.property);
  for (let i = path.length; i > 0; i--) {
    const prefix = path.slice(0, i);
    // Read from the contents: an object member under a key carries the ID too.
    const named = contents
      ? [contents.after, contents.before].some((c) => {
          const node = nodeAt(c, prefix, keys) as { id?: unknown } | undefined;
          if (node?.id === change.elementId) return true;
          // A member matched by its declared key is named by that key.
          const last = unescape(prefix[i - 1]);
          return (
            node !== undefined &&
            memberId(last) !== last &&
            memberId(last) === change.elementId &&
            Array.isArray(nodeAt(c, prefix.slice(0, -1), keys))
          );
        })
      : prefix[i - 1].startsWith('[') && memberId(unescape(prefix[i - 1])) === change.elementId;
    if (named) return `/${prefix.join('/')}`;
  }
  return change.elementId;
}
/** The members of the declared collections at or below `property`, read from its value. */
function membersInside(units: readonly DisplayUnit[], property: string, value: object): Placed[] {
  const path = segmentsOf(property);
  const out: Placed[] = [];
  for (const unit of units) {
    if (!unit.at || unit.sameMembersAs) continue;
    const pattern = segmentsOf(unit.at);
    if (
      path.length > pattern.length ||
      !path.every((p, i) => pattern[i] === '*' || pattern[i] === p)
    )
      continue;
    const rest = pattern.slice(path.length);
    const lists = rest.length
      ? collectionsWithPath(value, `/${rest.join('/')}`)
      : [{ path: '', list: value as Collection }];
    for (const { path: inner, list } of lists)
      for (const [member] of membersOf(list, unit.memberKey))
        out.push({ unit, member, key: `${property}${inner}\u0000${member}`, whole: true });
  }
  return out;
}

/** Count already-computed review changes in the kind's units. */
export function summarizeChanges(
  kind: { kind: string; display?: KindDisplay },
  basis: string,
  changes: readonly SemanticChange[],
  contents?: ChangeContents,
  apart: { view?: readonly unknown[]; fallback?: readonly unknown[] } = {},
): ChangeSummary {
  return counting(() => countChanges(kind, basis, changes, contents, apart));
}
function countChanges(
  kind: { kind: string; display?: KindDisplay },
  basis: string,
  changes: readonly SemanticChange[],
  contents: ChangeContents | undefined,
  apart: { view?: readonly unknown[]; fallback?: readonly unknown[] },
): ChangeSummary {
  const members = new Map<
    string,
    { unit: DisplayUnit; member: string; added: boolean; removed: boolean; label?: string }
  >();
  let reordered = false;
  for (const change of changes) {
    if (change.kind === 'order') {
      reordered = true;
      continue;
    }
    for (const p of place(kind.display, change, contents)) {
      const key = `${p.unit.id}\u0000${p.key}`;
      const m = members.get(key) ?? {
        unit: p.unit,
        member: p.member,
        added: false,
        removed: false,
      };
      if (p.whole && change.kind === 'added') m.added = true;
      if (p.whole && change.kind === 'removed') m.removed = true;
      if (!m.label && change.elementLabel) m.label = change.elementLabel;
      members.set(key, m);
    }
  }
  const order = [...(kind.display?.units ?? []), ELEMENT_UNIT, SETTING_UNIT];
  const units: ChangeSummaryUnit[] = [];
  type Counted = typeof members extends Map<string, infer V> ? V : never;
  const byUnit = new Map<string, Counted[]>();
  for (const m of members.values()) {
    const list = byUnit.get(m.unit.id);
    if (list) list.push(m);
    else byUnit.set(m.unit.id, [m]);
  }
  for (const unit of order) {
    const mine = byUnit.get(unit.id) ?? [];
    if (!mine.length) continue;
    // A member both removed and added again (replaced) counts as changed.
    const added = mine.filter((m) => m.added && !m.removed).length;
    const removed = mine.filter((m) => m.removed && !m.added).length;
    units.push(
      Object.freeze({
        unit: unit.id,
        label: unit.label,
        added,
        removed,
        changed: mine.length - added - removed,
        labels: Object.freeze(
          mine.flatMap((m) => (m.label ? [m.label] : [])).slice(0, LABEL_LIMIT),
        ),
      }),
    );
  }
  return Object.freeze({
    contract: DISPLAY_CONTRACT,
    kind: kind.kind,
    basis,
    units: Object.freeze(units),
    reordered,
    viewChanged: (apart.view?.length ?? 0) > 0,
    unlisted: apart.fallback?.length ?? 0,
    changes: changes.length,
  });
}

/**
 * The members a review diff changes, by unit and member ID (settings and order changes left out):
 * what a Host compares when it checks one diff against another of the same change.
 */
export function changedMembers(
  display: KindDisplay | undefined,
  changes: readonly SemanticChange[],
  contents?: ChangeContents,
): { unit: string; member: string }[] {
  return counting(() =>
    changes
      .filter((c) => c.kind !== 'order')
      .flatMap((c) => place(display, c, contents))
      .filter((p) => p.unit.id !== SETTING_UNIT.id)
      .map((p) => ({ unit: p.unit.id, member: p.member })),
  );
}

/** Count a whole review diff: its changes, its display-setting changes and its fallback. */
export function summarizeDiff(
  kind: { kind: string; display?: KindDisplay },
  basis: string,
  diff: DomainDiff,
  contents?: ChangeContents,
): ChangeSummary {
  return summarizeChanges(kind, basis, diff.changes, contents, diff);
}

/**
 * Summarize the change from `before` to `after` with the kind's review diff (its own, otherwise the
 * shared structural diff — the same one Hosts review proposals with).
 */
export function summarizeChange<C>(kind: DisplayKind<C>, before: C, after: C): ChangeSummary {
  const diff = reviewDiffOf(kind);
  return summarizeDiff(kind, diff.domain, diff.diff(before, after), { before, after });
}

const WORDS: Readonly<
  Record<
    DisplayLocale,
    {
      added: string;
      changed: string;
      removed: string;
      order: string;
      view: string;
      unlisted: (n: number) => string;
      join: string;
      none: string;
    }
  >
> = {
  ja: {
    added: '追加',
    changed: '修正',
    removed: '削除',
    order: '並びを変更',
    view: '表示の設定を変更',
    unlisted: (n) => `ほかに${n}件の変更`,
    join: '・',
    none: '変更なし',
  },
  en: {
    added: 'added',
    changed: 'changed',
    removed: 'removed',
    order: 'reordered',
    view: 'view settings changed',
    unlisted: (n) => `${n} other change${n === 1 ? '' : 's'}`,
    join: ', ',
    none: 'no change',
  },
};

/** One line for people, e.g. 「3段落を追加・2段落を修正」 / "3 paragraphs added, 2 paragraphs changed". */
export function formatChangeSummary(summary: ChangeSummary, locale: DisplayLocale = 'ja'): string {
  const w = WORDS[locale];
  const parts: string[] = [];
  for (const u of summary.units)
    for (const what of ['added', 'changed', 'removed'] as const) {
      const n = u[what];
      if (!n) continue;
      parts.push(
        locale === 'ja'
          ? `${n}${u.label.ja}を${w[what]}`
          : `${n} ${u.label.en}${n === 1 ? '' : 's'} ${w[what]}`,
      );
    }
  if (summary.reordered) parts.push(w.order);
  if (summary.unlisted) parts.push(w.unlisted(summary.unlisted));
  if (summary.viewChanged) parts.push(w.view);
  return parts.length ? parts.join(w.join) : w.none;
}

export type DisplayRule = 'declaration' | 'counted' | 'deterministic' | 'no-change' | 'units';
export type DisplayRuleStatus = 'pass' | 'fail' | 'not-run';
export interface DisplayConformanceReport {
  rules: Record<DisplayRule, DisplayRuleStatus>;
  /**
   * Each declared unit with a collection (`at`): adding one member there and removing one gives a
   * summary that adds and removes one member of that unit, and changing one member changes it,
   * with nothing else added or removed. A unit passes only when all three pass; it is not run
   * where a check cannot run (no member to copy, a generated content the kind does not accept).
   */
  units: Record<string, DisplayRuleStatus>;
  /** Each unit's three checks, and why a check did not run. */
  unitChecks: Record<string, UnitCheck>;
  problems: string[];
}
export type UnitCheckName = 'added' | 'changed' | 'removed';
export interface UnitCheck {
  added: DisplayRuleStatus;
  changed: DisplayRuleStatus;
  removed: DisplayRuleStatus;
  /** Why checks did not run (no member to copy, a generated content that does not validate). */
  notes: string[];
}

/**
 * The changes the unit check makes for one unit: the content with a new member appended (a copy
 * of the collection's last member with a new ID, made valid by the unit's `sampleMember`), with
 * one field of its last member changed, and with its last member removed. Undefined when the
 * content has no member there; a change is undefined when it cannot be made.
 */
export function unitCheckSamples<C>(
  content: C,
  unit: DisplayUnit,
  accepts: (content: C) => boolean = () => true,
): Partial<Record<UnitCheckName, { before: C; after: C }>> | undefined {
  if (!unit.at || unit.sameMembersAs) return undefined;
  const key = unit.memberKey ?? 'id';
  const at = collectionsAt(content, unit.at).findIndex((list) => membersOf(list, key).length > 0);
  if (at < 0) return undefined;
  const members = membersOf(collectionsAt(content, unit.at)[at], key);
  // Try members from the last one, at most a few, and keep the first change the kind accepts.
  // Members matched by position (no ID) shift when one in the middle goes: only the last is tried.
  const byId =
    members.every(([, m]) => idOf(m, key) !== undefined) ||
    !Array.isArray(collectionsAt(content, unit.at)[at]);
  const candidates = members.slice(byId ? -SAMPLE_TRIES : -1).reverse();
  const first = (
    make: (list: Collection, member: [string, unknown], whole: C) => boolean,
  ): C | undefined => {
    for (const member of candidates) {
      const copy = structuredClone(content);
      if (make(collectionsAt(copy, unit.at!)[at], member, copy) && accepts(copy)) return copy;
    }
    return undefined;
  };
  // A new member: a copy of an existing one with a new ID. Tried as it is, then with fields that
  // differ for every member (codes, row IDs) renamed, then with every ID inside it renamed too
  // (and the copy's own references to them).
  const fresh = (copy: unknown, id: string, variant: number, whole: C): unknown => {
    if (variant >= 1 && copy && typeof copy === 'object' && !Array.isArray(copy))
      for (const [field, value] of Object.entries(copy)) {
        if (field === key || typeof value !== 'string' || members.length < 2) continue;
        const values = members.map(([, m]) => (m as Record<string, unknown> | null)?.[field]);
        if (new Set(values).size === values.length)
          (copy as Record<string, unknown>)[field] = `${value}-display-check`;
      }
    if (variant >= 2) copy = renameInnerIds(copy, id);
    return unit.sampleMember ? unit.sampleMember(copy, id, whole) : copy;
  };
  let added: C | undefined;
  for (const variant of [0, 1, 2]) {
    added = first((list, [lastId, lastValue], whole) => {
      const id = `${lastId}-display-check`;
      let copy = structuredClone(lastValue);
      if (idOf(copy, key) !== undefined) (copy as Record<string, unknown>)[key] = id;
      copy = fresh(copy, id, variant, whole);
      if (Array.isArray(list)) list.push(copy);
      // A kind with its own form of IDs may give the new member another one.
      else list[idOf(copy, key) ?? id] = copy;
      return true;
    });
    if (added) break;
  }
  // A field of one member changed: a text people write (name, title, label, note) first, then
  // other texts and numbers inside it (not IDs or references); the first change the kind accepts.
  const changed = (() => {
    if (unit.sampleChange)
      return first((list, [id], whole) => {
        if (Array.isArray(list)) {
          const n = list.findIndex((m, i) => (idOf(m, key) ?? String(i)) === id);
          list[n] = unit.sampleChange!(structuredClone(list[n]), whole);
        } else list[id] = unit.sampleChange!(structuredClone(list[id]), whole);
        return true;
      });
    for (let attempt = 0; attempt < LEAF_TRIES; attempt++) {
      let tried = false;
      const result = first((list, [id]) => {
        const member = Array.isArray(list)
          ? list.find((m, i) => (idOf(m, key) ?? String(i)) === id)
          : list[id];
        const leaf = leavesOf(member, key)[attempt];
        if (!leaf) return false;
        tried = true;
        const [holder, name] = leaf;
        holder[name] =
          typeof holder[name] === 'number'
            ? (holder[name] as number) + 1
            : `${holder[name] as string} (display check)`;
        return true;
      });
      if (result) return result;
      if (!tried) break;
    }
    return undefined;
  })();
  const removed = first((list, [id]) => {
    if (Array.isArray(list))
      list.splice(
        list.findIndex((m, n) => (idOf(m, key) ?? String(n)) === id),
        1,
      );
    else delete list[id];
    return true;
  });
  return {
    ...(added ? { added: { before: content, after: added } } : {}),
    ...(changed ? { changed: { before: content, after: changed } } : {}),
    // A member others refer to cannot go: then the member just added (referred to by nothing) is
    // removed again, from the content that has it.
    ...(removed
      ? { removed: { before: content, after: removed } }
      : added
        ? { removed: { before: added, after: content } }
        : {}),
  };
}
const SAMPLE_TRIES = 12;
const TEXT_FIELDS = ['name', 'title', 'label', 'description', 'comment', 'note', 'text', 'summary'];
const LEAF_TRIES = 16;
/** Fields that name or point at something (changing them breaks references, not content). */
const REFERENCE = /(^id$|^key$|Ids?$|Keys?$|^kind$|^type$|^schemaVersion$|^ref$)/;
/** The plain text and number fields of a member (at most 3 levels deep), people's texts first. */
function leavesOf(member: unknown, key: string): [Record<string, unknown>, string][] {
  const named: [Record<string, unknown>, string][] = [];
  const other: [Record<string, unknown>, string][] = [];
  const walk = (node: unknown, depth: number) => {
    if (!node || typeof node !== 'object' || depth > 3) return;
    for (const [k, v] of Object.entries(node)) {
      if (Array.isArray(node)) {
        walk(v, depth + 1);
        continue;
      }
      if (k === key || REFERENCE.test(k)) continue;
      if (typeof v === 'string' || typeof v === 'number')
        (TEXT_FIELDS.includes(k) && typeof v === 'string' ? named : other).push([
          node as Record<string, unknown>,
          k,
        ]);
      else walk(v, depth + 1);
    }
  };
  walk(member, 0);
  return [...named, ...other];
}
/** A copy with every `id` inside it renamed, and its own references to them. */
function renameInnerIds(copy: unknown, suffix: string): unknown {
  const ids = new Map<string, string>();
  const collect = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    const id = idOf(node);
    if (id !== undefined && !ids.has(id)) ids.set(id, `${id}-${suffix}`);
    for (const v of Object.values(node)) collect(v);
  };
  collect(copy);
  const rename = (node: unknown): unknown => {
    if (typeof node === 'string') return ids.get(node) ?? node;
    if (Array.isArray(node)) return node.map(rename);
    if (node && typeof node === 'object')
      return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, rename(v)]));
    return node;
  };
  return rename(copy);
}

type Counts = { added: number; changed: number; removed: number };
/** The exact counts per unit one check expects: the member itself and its declared companions. */
function expectedCounts(unit: DisplayUnit, name: UnitCheckName): Map<string, Counts> {
  const out = new Map<string, Counts>();
  const add = (id: string, n: Partial<Counts>) => {
    const c = out.get(id) ?? { added: 0, changed: 0, removed: 0 };
    out.set(id, {
      added: c.added + (n.added ?? 0),
      changed: c.changed + (n.changed ?? 0),
      removed: c.removed + (n.removed ?? 0),
    });
  };
  add(unit.id, { [name]: 1 });
  if (name !== 'changed')
    for (const c of unit.companions ?? [])
      add(c.unit, { [name]: c.added ?? 0, changed: c.changed ?? 0 });
  return out;
}

/** One unit's three checks on a content the kind accepts. */
function unitCheckOf<C>(kind: DisplayKind<C>, unit: DisplayUnit, start: C): UnitCheck {
  const result: UnitCheck = { added: 'not-run', changed: 'not-run', removed: 'not-run', notes: [] };
  const samples = unitCheckSamples(start, unit, (c) => kind.validate(c));
  if (!samples) {
    result.notes.push('no member to copy');
    return result;
  }
  for (const name of ['added', 'changed', 'removed'] as const) {
    const pair = samples[name];
    if (pair === undefined) {
      result.notes.push(
        name === 'changed'
          ? 'changed: no field change the kind accepts'
          : `${name}: no generated content the kind accepts`,
      );
      continue;
    }
    const summary = summarizeChange(kind, pair.before, pair.after);
    const want = expectedCounts(unit, name);
    // Exactly the expected counts in this unit and its declared companions.
    const exact = [...want].every(([id, n]) => {
      const got = summary.units.find((u) => u.unit === id);
      return (
        (got?.added ?? 0) === n.added &&
        (got?.changed ?? 0) === n.changed &&
        (got?.removed ?? 0) === n.removed
      );
    });
    // Members of collections inside this unit's members (a variant's lanes) come and go with it.
    const inner = new Set(
      (kind.display?.units ?? []).filter((u) => u.at?.startsWith(`${unit.at}/`)).map((u) => u.id),
    );
    // Nothing else added or removed anywhere.
    const others = summary.units.filter((u) => !want.has(u.unit) && !inner.has(u.unit));
    const quiet = others.every((u) => u.added === 0 && u.removed === 0) && summary.unlisted === 0;
    result[name] = exact && quiet ? 'pass' : 'fail';
    if (result[name] === 'fail')
      result.notes.push(
        `${name}: expected ${JSON.stringify(Object.fromEntries(want))} and nothing else added or removed, got ${formatChangeSummary(summary, 'en')}`,
      );
  }
  return result;
}

/**
 * The shared check every kind runs on a sample change: the declaration is valid, every change of
 * the review diff is counted exactly once (or is an order change), the same input gives the same
 * summary, an unchanged content gives no change, and every unit counts a member added to or
 * removed from its collection. `content` (the sample's before when absent) is what the no-change
 * and unit checks start from (a unit with no member there is checked on the sample's after, then
 * on `more`, contents with members the sample leaves empty).
 */
export function displayConformanceReport<C>(
  kind: DisplayKind<C>,
  sample: { before: C; after: C } | undefined,
  content: C | undefined = sample?.before,
  more: readonly C[] = [],
): DisplayConformanceReport {
  const problems: string[] = [];
  const rules: DisplayConformanceReport['rules'] = {
    declaration: 'pass',
    counted: 'not-run',
    deterministic: 'not-run',
    'no-change': 'not-run',
    units: 'not-run',
  };
  const units: DisplayConformanceReport['units'] = {};
  const declared = kind.display ? displayProblems(kind.display) : [];
  if (declared.length) {
    rules.declaration = 'fail';
    problems.push(...declared);
  }
  const diff = reviewDiffOf(kind);
  if (sample) {
    const whole = diff.diff(sample.before, sample.after);
    const changes = whole.changes;
    const one = summarizeDiff(kind, diff.domain, whole, sample);
    const two = summarizeChange(kind, sample.before, sample.after);
    rules.deterministic = JSON.stringify(one) === JSON.stringify(two) ? 'pass' : 'fail';
    if (rules.deterministic === 'fail') problems.push('the same change gave a different summary');
    const placed = new Set(
      changes
        .filter((c) => c.kind !== 'order')
        .flatMap((c) => place(kind.display, c, sample).map((p) => `${p.unit.id}\u0000${p.key}`)),
    );
    const counted = one.units.reduce((n, u) => n + u.added + u.changed + u.removed, 0);
    const ok =
      counted === placed.size &&
      one.unlisted === whole.fallback.length &&
      (counted > 0 || one.reordered || one.unlisted > 0 || one.viewChanged) &&
      formatChangeSummary(one) !== WORDS.ja.none;
    rules.counted = ok ? 'pass' : 'fail';
    if (!ok)
      problems.push(
        counted !== placed.size
          ? `the summary counts ${counted} members but the diff changes ${placed.size}`
          : 'the sample change is not shown',
      );
  }
  if (content === undefined) return { rules, units, unitChecks: {}, problems };
  const same = summarizeChange(kind, content, content);
  rules['no-change'] =
    same.units.length === 0 && !same.reordered && !same.unlisted && !same.viewChanged
      ? 'pass'
      : 'fail';
  if (rules['no-change'] === 'fail') problems.push('an unchanged content gave a change');
  const unitChecks: DisplayConformanceReport['unitChecks'] = {};
  // A unit check starts from a content the kind accepts: the given one, else the sample's after
  // (a sample that adds the first member where the before has none).
  // Then the kind's unit content (members in collections the sample leaves empty).
  const starts = [content, ...(sample ? [sample.after] : []), ...more].filter((c) =>
    kind.validate(c),
  );
  for (const unit of kind.display?.units ?? []) {
    if (!unit.at || unit.sameMembersAs) continue;
    // The first content with a member to copy where most of the three changes are accepted.
    let start = starts[0];
    let made = -1;
    for (const c of starts) {
      const pairs = unitCheckSamples(c, unit, (x) => kind.validate(x));
      const n = pairs ? Object.keys(pairs).length : -1;
      if (n > made) [start, made] = [c, n];
    }
    const check: UnitCheck =
      start === undefined
        ? {
            added: 'not-run',
            changed: 'not-run',
            removed: 'not-run',
            notes: ['the sample content does not validate'],
          }
        : unitCheckOf(kind, unit, start);
    unitChecks[unit.id] = check;
    const all = [check.added, check.changed, check.removed];
    units[unit.id] = all.includes('fail')
      ? 'fail'
      : all.every((x) => x === 'pass')
        ? 'pass'
        : 'not-run';
    if (units[unit.id] === 'fail')
      problems.push(...check.notes.map((n) => `unit ${unit.id}: ${n}`));
  }
  const statuses = Object.values(units);
  rules.units = statuses.includes('fail') ? 'fail' : statuses.includes('pass') ? 'pass' : 'not-run';
  return { rules, units, unitChecks, problems };
}

/**
 * A sample change for the display check: the kind's own conformance sample content, and that
 * content after its sample operations (prepared exactly as a Host prepares a proposal).
 */
export async function displaySampleOf<C>(
  kind: DisplayKind<C>,
): Promise<{ before: C; after: C } | undefined> {
  const samples = kind.operations?.conformance as KindConformance<C> | undefined;
  if (!samples) return undefined;
  const content = samples.content();
  const operations = samples.operationsFor?.(content) ?? samples.operations ?? [];
  if (!operations.length) return undefined;
  const prepared = await prepareOperations(
    kind,
    {
      content,
      base: { artifactId: 'display', versionId: 'v1', contentHash: await contentHash(content) },
    },
    { id: 'display', summary: 'display', operations, platform: 'display' },
    reviewDiffOf(kind),
  );
  return prepared.status === 'ready' ? { before: content, after: prepared.result } : undefined;
}

/**
 * The display check on the kind's own sample. A kind without operations has no sample change
 * (`counted` and `deterministic` not run); `content` (for example a newly created one) still runs
 * the no-change and unit checks.
 */
export async function kindDisplayConformanceReport<C>(
  kind: DisplayKind<C>,
  content?: C,
): Promise<DisplayConformanceReport> {
  const sample = await displaySampleOf(kind);
  const samples = kind.operations?.conformance as KindConformance<C> | undefined;
  const base = samples?.content();
  const more = samples?.unitContent ? [await samples.unitContent()] : [];
  return displayConformanceReport(kind, sample, sample?.before ?? base ?? content, more);
}
