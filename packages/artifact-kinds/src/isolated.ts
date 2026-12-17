// Deliverable display for external Editors (docs/deliverable-display-design.md, "外部 Editor のプ
// レビューの隔離"). An external Editor's display code is untrusted: its review diff and preview run
// only in the isolated runtime, OEP checks what comes back, and OEP itself counts the change
// summary from the checked diff, so a module cannot report counts that its diff does not show.
// Node only (the runtime is a child process); browsers import the headless entry instead.
import type { DomainDiff, FallbackChange, SemanticChange } from '@editor-platform/editor-core';
import {
  DISPLAY_ISOLATION_LIMITS,
  runIsolatedDisplay,
  type DisplayIsolationLimits,
  type IsolatedDisplayFunction,
} from '@editor-platform/extension-runtime/display-isolation';
import { admittedDisplayModule } from '@editor-platform/extension-runtime/display-addon';
import type { VerifiedPackage } from '@editor-platform/extension-runtime/package';
import { canonicalJson } from '@editor-platform/artifact-core';
import { keyAt, structuralDiff, type StructuralKey } from './structural-diff';
import {
  membersOf,
  displayProblems,
  summarizeDiff,
  type ChangeSummary,
  type DisplayUnit,
  type KindDisplay,
} from './display';
import { Buffer } from 'node:buffer';
import {
  PreviewFailed,
  type KindPreview,
  type PreviewFailure,
  type PreviewInputFile,
} from './preview';

/**
 * An external Editor's display module: the functions it exports, and how to load its source for one
 * call. `load` runs before every call, so a module from a package re-checks the package pin and its
 * own hash each time (a revoked or replaced package stops at once) and hands out a fresh copy that
 * no caller can change under a later call.
 */
export interface ExternalDisplayModule {
  /** Which of `review(before, after)`, `outline(content, locale)`, `image(content, inputs)` it has. */
  readonly exports: readonly IsolatedDisplayFunction[];
  load(): Promise<string | Uint8Array> | string | Uint8Array;
  /**
   * Whether the source `load` gave is still the trusted one. Asked again when the call leaves the
   * queue and when it has finished; a call whose module was revoked or replaced meanwhile does
   * not start, or its result is dropped (`revoked`).
   */
  stillTrusted?(source: string | Uint8Array): Promise<boolean> | boolean;
}
/** A module from source a Host already holds (tests, or a Host's own pinned copy). */
export function displayModule(
  source: string | Uint8Array,
  exports: readonly IsolatedDisplayFunction[],
): ExternalDisplayModule {
  const owned = typeof source === 'string' ? source : Uint8Array.from(source);
  return Object.freeze({
    exports: Object.freeze([...exports]),
    load: () => (typeof owned === 'string' ? owned : Uint8Array.from(owned)),
  });
}
/** The display an external Editor declares as data (no functions: those run isolated). */
export interface ExternalDisplayDeclaration {
  family: KindDisplay['family'];
  iconName?: KindDisplay['iconName'];
  units?: readonly Omit<DisplayUnit, 'sampleMember'>[];
  preview?: { capability: KindPreview['capability']; inputs?: readonly string[] };
}

const CHANGE_KINDS = new Set<SemanticChange['kind']>([
  'text',
  'field',
  'period',
  'move',
  'resize',
  'added',
  'removed',
  'order',
  'property',
]);
const MAX_CHANGES = 10_000;
const MAX_TEXT = 1_000;

/** Problems in a declaration an external Editor passes (empty when it is usable). */
export function externalDisplayProblems(declaration: unknown): string[] {
  const plain = (v: unknown): v is Record<string, unknown> =>
    !!v && typeof v === 'object' && !Array.isArray(v);
  if (!plain(declaration)) return ['not an object'];
  const d = declaration as ExternalDisplayDeclaration & Record<string, unknown>;
  // Checked as JSON first: the shared check below reads these fields as their declared types.
  if (d.units !== undefined && (!Array.isArray(d.units) || !d.units.every(plain)))
    return ['units must be a list of objects'];
  if (d.preview !== undefined) {
    const inputs = (d.preview as { inputs?: unknown } | null)?.inputs;
    if (!plain(d.preview)) return ['preview must be an object'];
    if (
      inputs !== undefined &&
      (!Array.isArray(inputs) || !inputs.every((n) => typeof n === 'string'))
    )
      return ['preview inputs must be a list of names'];
  }
  for (const unit of d.units ?? [])
    for (const value of Object.values(unit))
      if (typeof value === 'function') return ['an external declaration holds no functions'];
  if (d.preview && Object.values(d.preview).some((v) => typeof v === 'function'))
    return ['an external declaration holds no functions'];
  try {
    // An image capability is checked against the module's exports, not a function here.
    return displayProblems({
      ...d,
      preview: d.preview?.capability === 'image' ? { ...d.preview, image: () => '' } : d.preview,
    } as KindDisplay);
  } catch {
    return ['malformed declaration'];
  }
}

const REASONS = new Set<PreviewFailure>([
  'time-limit',
  'memory-limit',
  'threw',
  'invalid-output',
  'output-too-large',
  'crashed',
  'busy',
  'revoked',
]);

/**
 * The preview inputs as JSON: a binary file (Uint8Array) crosses as base64, and the isolated
 * runtime gives it to image() as a Uint8Array again.
 */
function crossable(inputs: Readonly<Record<string, PreviewInputFile>>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(inputs).map(([name, file]) => [
      name,
      file.data instanceof Uint8Array
        ? {
            version: file.version,
            hash: file.hash,
            base64: Buffer.from(file.data).toString('base64'),
          }
        : file,
    ]),
  );
}

async function call(
  module: ExternalDisplayModule,
  fn: IsolatedDisplayFunction,
  args: readonly unknown[],
  limits?: Partial<DisplayIsolationLimits>,
): Promise<unknown> {
  let source: string | Uint8Array;
  try {
    source = await module.load();
  } catch {
    throw new PreviewFailed('revoked');
  }
  const check = module.stillTrusted?.bind(module);
  const result = await runIsolatedDisplay(
    source,
    fn,
    args,
    limits,
    check ? () => check(source) : undefined,
  );
  if (result.ok) return result.value;
  throw new PreviewFailed(
    REASONS.has(result.reason as PreviewFailure) ? (result.reason as PreviewFailure) : 'threw',
  );
}

/**
 * The display of an external Editor's kind: its declared family, icon and units, and a preview
 * whose `outline` and `image` run in the isolated runtime. `renderPreview` treats it like any
 * other kind (validation, limits, SVG sanitizing, version pinning); a module that loops, runs out
 * of memory, crashes or returns too much comes back as `failed` with that reason.
 */
export function isolatedKindDisplay(
  declaration: ExternalDisplayDeclaration,
  module: ExternalDisplayModule,
  limits?: Partial<DisplayIsolationLimits>,
): KindDisplay {
  const problems = externalDisplayProblems(declaration);
  if (problems.length) throw new Error(`External display: ${problems[0]}`);
  const has = (fn: IsolatedDisplayFunction) => module.exports.includes(fn);
  const capability = declaration.preview?.capability;
  if (capability === 'image' && !has('image'))
    throw new Error('External display: an image preview needs image()');
  const preview: KindPreview | undefined = declaration.preview
    ? {
        capability: declaration.preview.capability,
        ...(declaration.preview.inputs ? { inputs: [...declaration.preview.inputs] } : {}),
        ...(has('outline')
          ? { outline: (content, locale) => call(module, 'outline', [content, locale], limits) }
          : {}),
        ...(has('image')
          ? {
              image: (content, inputs) =>
                call(module, 'image', [content, crossable(inputs)], limits),
            }
          : {}),
      }
    : has('outline')
      ? {
          capability: 'outline',
          outline: (content, locale) => call(module, 'outline', [content, locale], limits),
        }
      : undefined;
  return Object.freeze({
    family: declaration.family,
    ...(declaration.iconName ? { iconName: declaration.iconName } : {}),
    units: Object.freeze((declaration.units ?? []).map((u) => Object.freeze({ ...u }))),
    ...(preview ? { preview: Object.freeze(preview) } : {}),
  });
}

const text = (value: unknown, optional = false) =>
  (optional && value === undefined) || (typeof value === 'string' && value.length <= MAX_TEXT);

function change(value: unknown): value is SemanticChange {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const c = value as SemanticChange;
  return (
    text(c.domain) &&
    CHANGE_KINDS.has(c.kind) &&
    text(c.elementId) &&
    text(c.property) &&
    text(c.elementLabel, true) &&
    text(c.propertyLabel, true)
  );
}
function fallback(value: unknown): value is FallbackChange {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const f = value as FallbackChange;
  return text(f.path) && text(f.reason);
}

/** A review diff from an external module, checked; undefined when its shape is wrong. */
export function checkedExternalDiff(value: unknown): DomainDiff | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const d = value as Partial<DomainDiff>;
  const view = d.view ?? [];
  const fallbacks = d.fallback ?? [];
  if (
    !Array.isArray(d.changes) ||
    !Array.isArray(view) ||
    !Array.isArray(fallbacks) ||
    d.changes.length + view.length + fallbacks.length > MAX_CHANGES ||
    !d.changes.every(change) ||
    !view.every(change) ||
    !fallbacks.every(fallback)
  )
    return undefined;
  return { changes: d.changes, view, fallback: fallbacks };
}

/** Why an external Editor's own diff is not trusted for this change. */
export type SemanticUnverified =
  | 'hides-changes'
  | 'invents-changes'
  | 'misreports-changes'
  | 'unknown-members'
  | 'ambiguous-members';
export type ExternalSemantic =
  | Readonly<{ status: 'verified'; summary: ChangeSummary }>
  | Readonly<{ status: 'unverified'; reason: SemanticUnverified; summary: ChangeSummary }>
  | Readonly<{ status: 'failed'; reason: PreviewFailure }>;
export type ExternalSummary =
  | Readonly<{
      ok: true;
      /** OEP's own count from its shared structural diff: the summary a Host relies on. */
      summary: ChangeSummary;
      /**
       * The external Editor's own diff (its `review`), counted by OEP and checked against the two
       * contents and the structural diff of the same snapshot. Supplementary, and absent when the
       * module has no `review`. `verified` vouches only for which members it names and in which
       * direction (added, removed, changed) and that it names every changed member; it does not
       * vouch for labels, property names or counts, which are the module's own words. A card's
       * names and change counts come from `summary`, never from here.
       */
      semantic?: ExternalSemantic;
    }>
  | Readonly<{ ok: false; reason: 'invalid-input' | 'too-large' | 'unkeyed-members' }>;

const MAX_DEPTH = 256;
/** How deeply a JSON value nests (walked without recursion; stops counting past the limit). */
function depthOf(value: unknown): number {
  let deepest = 0;
  const stack: [unknown, number][] = [[value, 0]];
  while (stack.length) {
    const [node, depth] = stack.pop()!;
    if (!node || typeof node !== 'object') continue;
    deepest = Math.max(deepest, depth + 1);
    if (deepest > MAX_DEPTH) return deepest;
    for (const child of Object.values(node)) stack.push([child, depth + 1]);
  }
  return deepest;
}

/** The `id` values anywhere in a content. */
function idsIn(content: unknown, out: Set<string>, depth = 0): Set<string> {
  if (!content || typeof content !== 'object' || depth > 64) return out;
  for (const [k, v] of Object.entries(content)) {
    if (typeof v === 'string' && k === 'id') out.add(v);
    else idsIn(v, out, depth + 1);
  }
  return out;
}

/** The member keys the declared units name, as the structural diff takes them. */
const declaredKeys = (display: KindDisplay | undefined): StructuralKey[] =>
  (display?.units ?? []).flatMap((u) =>
    u.at && u.memberKey ? [{ at: u.at, key: u.memberKey }] : [],
  );

/**
 * The collections a declared `at` names, each with where it is: the path with every `*` replaced
 * by the key of the parent it went through (an array parent by its `id`, else its index).
 */
function collectionsWhere(
  content: unknown,
  at: string,
  keys: readonly StructuralKey[] = [],
): { where: string; pointer: string; list: unknown[] | Record<string, unknown> }[] {
  // `pointer` is the real JSON Pointer (indices), matched against the declared keys; `where`
  // names each parent by its key, so reordering parents does not move their children.
  let level: { where: string; pointer: string; node: unknown }[] = [
    { where: '', pointer: '', node: content },
  ];
  for (const segment of at.split('/').slice(1)) {
    const key = segment.replace(/~1/g, '/').replace(/~0/g, '~');
    level = level.flatMap(({ where, pointer, node }) => {
      if (!node || typeof node !== 'object') return [];
      if (key !== '*') {
        const next = (node as Record<string, unknown>)[key];
        return next === undefined
          ? []
          : [{ where: `${where}/${segment}`, pointer: `${pointer}/${segment}`, node: next }];
      }
      const memberKey = Array.isArray(node) ? keyAt(keys, pointer) : undefined;
      return Object.entries(node as Record<string, unknown>).map(([k, v]) => {
        const id = memberKey ? (v as Record<string, unknown> | null)?.[memberKey] : undefined;
        const name = typeof id === 'string' ? `[${JSON.stringify(id)}]` : k;
        return {
          where: `${where}/${encodeURIComponent(name)}`,
          pointer: `${pointer}/${k.replace(/~/g, '~0').replace(/\//g, '~1')}`,
          node: v,
        };
      });
    });
  }
  return level
    .filter(({ node }) => !!node && typeof node === 'object')
    .map(({ where, pointer, node }) => ({
      where,
      pointer,
      list: node as unknown[] | Record<string, unknown>,
    }));
}

/** `ambiguous`: the ID names more than one member (in several collections), so a claim about it
 * cannot be checked; `ambiguous-changed` when those members differ between the contents. */
type Fact =
  | 'added'
  | 'removed'
  | 'changed'
  | 'reordered'
  | 'unchanged'
  | 'ambiguous'
  | 'ambiguous-changed';
/**
 * A value with the members of each keyed array inside it put in key order: the arrays the
 * structural diff matches by key (the key declared for that place, else `id`, when every member has
 * a distinct one). Two values the same this way differ only in the order of such members.
 * `pointer` is the value's real JSON Pointer, matched against the declared keys as the structural
 * diff matches it.
 */
function orderFree(value: unknown, keys: readonly StructuralKey[], pointer: string): unknown {
  if (Array.isArray(value)) {
    const items = value.map((v, i) => orderFree(v, keys, `${pointer}/${i}`));
    const name = keyAt(keys, pointer);
    const ids = value.map((m) => (m as Record<string, unknown> | null)?.[name]);
    if (ids.every((id) => typeof id === 'string' && id) && new Set(ids).size === ids.length)
      return items
        .map((v, i) => [ids[i] as string, v] as const)
        .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
        .map(([, v]) => v);
    return items;
  }
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([k, v]) => [
      k,
      orderFree(v, keys, `${pointer}/${k.replace(/~/g, '~0').replace(/\//g, '~1')}`),
    ]),
  );
}
/**
 * What happened to each member of the declared collections, read from the two contents
 * themselves: present only after (added), only before (removed), in both and different (changed),
 * or the same. Members are named as the kind names them (`id`, `memberKey`, or the object key).
 */
function memberFacts(
  display: KindDisplay | undefined,
  contents: { before: unknown; after: unknown },
): Map<string, Fact> {
  const keys = declaredKeys(display);
  type Entry = { where: string; exact: string; loose: string };
  const sides = [new Map<string, Entry[]>(), new Map<string, Entry[]>()];
  // Entries beside a member (its layout, `sameMembersAs`) change that member; they are not members.
  const beside = [new Map<string, Entry[]>(), new Map<string, Entry[]>()];
  // Each entry is kept with the collection it is in, so a member moved to another parent changes.
  // Each entry is kept twice: as it is, and with keyed members in key order (an entry that
  // differs only in the order of members nested in it is reordered, not edited).
  const add = (
    into: Map<string, Entry[]>,
    id: string,
    where: string,
    value: unknown,
    pointer: string,
  ) => {
    const seen = into.get(id) ?? [];
    seen.push({
      where,
      exact: canonicalJson(value),
      loose: canonicalJson(orderFree(value, keys, pointer)),
    });
    into.set(id, seen);
  };
  for (const unit of display?.units ?? []) {
    if (!unit.at) continue;
    for (const [side, content] of [contents.before, contents.after].entries())
      for (const { where, pointer, list } of collectionsWhere(content, unit.at, keys)) {
        const at = Object.keys(list);
        for (const [i, [id, value]] of membersOf(list, unit.memberKey).entries())
          add(
            (unit.sameMembersAs ? beside : sides)[side],
            id,
            `${unit.id}${where}`,
            value,
            `${pointer}/${at[i].replace(/~/g, '~0').replace(/\//g, '~1')}`,
          );
      }
  }
  const as = (values: Entry[] | undefined, what: 'exact' | 'loose') =>
    (values ?? [])
      .map((v) => JSON.stringify([v.where, v[what]]))
      .sort()
      .join(',');
  const key = (values: Entry[] | undefined) => as(values, 'exact');
  const loose = (values: Entry[] | undefined) => as(values, 'loose');
  const [before, after] = sides;
  const facts = new Map<string, Fact>();
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const b = before.get(id);
    const a = after.get(id);
    const same =
      !!b && !!a && key(b) === key(a) && key(beside[0].get(id)) === key(beside[1].get(id));
    const sameButOrder =
      !!b && !!a && loose(b) === loose(a) && loose(beside[0].get(id)) === loose(beside[1].get(id));
    facts.set(
      id,
      (b?.length ?? 0) > 1 || (a?.length ?? 0) > 1
        ? same
          ? 'ambiguous'
          : 'ambiguous-changed'
        : !b
          ? 'added'
          : !a
            ? 'removed'
            : same
              ? 'unchanged'
              : sameButOrder
                ? 'reordered'
                : 'changed',
    );
  }
  return facts;
}

/**
 * Check an external Editor's diff against the two contents and OEP's structural diff of them. The
 * two diffs may count differently (a semantic diff may group or name changes its own way), so
 * counts are never required to match. What is checked, for members of the declared collections:
 * each change the module reports matches what happened to that member (an added member was
 * added, a removed one removed, any other change names a member that differs), and every member
 * that differs is named. A change naming anything else must name an element the structural diff
 * changes (or, with no element, a change the structural diff has outside any element). Refused:
 * no change where the contents differ (`hides-changes`), changes where they do not
 * (`invents-changes`), a reported change that is not what happened (`misreports-changes`), and
 * an element found in neither content (`unknown-members`).
 */
function verify(
  display: KindDisplay | undefined,
  structural: DomainDiff,
  semantic: DomainDiff,
  contents: { before: unknown; after: unknown },
): SemanticUnverified | undefined {
  const any = (d: DomainDiff) => d.changes.length + d.view.length + d.fallback.length > 0;
  if (any(structural) && !any(semantic)) return 'hides-changes';
  if (!any(structural) && any(semantic)) return 'invents-changes';
  const facts = memberFacts(display, contents);
  const changedElements = new Set(structural.changes.map((c) => c.elementId));
  let inBefore: Set<string> | undefined;
  let inAfter: Set<string> | undefined;
  const named = new Set<string>();
  const orders = structural.changes.filter((c) => c.kind === 'order');
  const reordered = orders.length > 0;
  // What a reorder names: the element holding the reordered members, and those members.
  const inReorder = new Set(
    orders.flatMap((c) => [
      c.elementId,
      ...[c.before, c.after].flatMap((ids) =>
        Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [],
      ),
    ]),
  );
  // A member's own edits may be listed beside its addition or removal, never instead of it.
  const whole = new Set(
    [...semantic.changes, ...semantic.view]
      .filter((c) => c.kind === 'added' || c.kind === 'removed')
      .map((c) => c.elementId),
  );
  for (const c of [...semantic.changes, ...semantic.view]) {
    const fact = facts.get(c.elementId);
    // An order claim needs an order change in the contents, and never covers a member's edit:
    // it names a member only when the member differs in nothing but the order of what it holds.
    if (c.kind === 'order') {
      if (!reordered) return 'misreports-changes';
      // A whole-document reorder names no element; any other must name one the contents hold
      // that a reorder found in them involves.
      if (!c.elementId) continue;
      if (fact === 'ambiguous' || fact === 'ambiguous-changed') return 'ambiguous-members';
      if (fact === 'reordered') {
        named.add(c.elementId);
        continue;
      }
      inBefore ??= idsIn(contents.before, new Set());
      inAfter ??= idsIn(contents.after, new Set());
      if (!fact && !inBefore.has(c.elementId) && !inAfter.has(c.elementId))
        return 'unknown-members';
      if (!inReorder.has(c.elementId)) return 'misreports-changes';
      continue;
    }
    if (fact === 'ambiguous' || fact === 'ambiguous-changed') return 'ambiguous-members';
    if (fact) {
      const holds =
        c.kind === 'added'
          ? fact === 'added'
          : c.kind === 'removed'
            ? fact === 'removed'
            : fact === 'changed' ||
              fact === 'reordered' ||
              (fact !== 'unchanged' && whole.has(c.elementId));
      if (!holds) return 'misreports-changes';
      named.add(c.elementId);
      continue;
    }
    // Outside the declared collections: an element the structural diff changes, in the direction
    // the two contents show (added only after, removed only before, any other change in both).
    inBefore ??= idsIn(contents.before, new Set());
    inAfter ??= idsIn(contents.after, new Set());
    const was = inBefore.has(c.elementId);
    const is = inAfter.has(c.elementId);
    if (c.elementId && !was && !is) return 'unknown-members';
    if (!changedElements.has(c.elementId)) return 'misreports-changes';
    const direction =
      !c.elementId ||
      (c.kind === 'added' ? !was && is : c.kind === 'removed' ? was && !is : was && is);
    if (!direction) return 'misreports-changes';
  }
  for (const [id, fact] of facts) {
    if (fact === 'ambiguous-changed') return 'ambiguous-members';
    if (fact !== 'unchanged' && fact !== 'ambiguous' && !named.has(id)) return 'hides-changes';
  }
  return undefined;
}

/**
 * The change summary of an external Editor's kind. OEP always counts its own shared structural
 * diff of one owned snapshot of the two contents; that is `summary`. With a `review` export, the
 * module's diff runs isolated on the same snapshot, is checked for shape and against the
 * structural diff, and comes back apart as `semantic`. Never throws.
 */
export async function summarizeExternal(
  kind: { kind: string; display?: KindDisplay },
  module: ExternalDisplayModule | undefined,
  givenBefore: unknown,
  givenAfter: unknown,
  limits?: Partial<DisplayIsolationLimits>,
): Promise<ExternalSummary> {
  let before: unknown, after: unknown;
  let structural: DomainDiff;
  let summary: ChangeSummary;
  try {
    const b = JSON.stringify(givenBefore);
    const a = JSON.stringify(givenAfter);
    // OEP's own count has a budget too: the same input size the isolated runtime accepts, and a
    // nesting depth the structural diff walks without running out of stack.
    const budget = Math.min(
      limits?.inputBytes ?? DISPLAY_ISOLATION_LIMITS.inputBytes,
      DISPLAY_ISOLATION_LIMITS.inputBytes,
    );
    if (Buffer.byteLength(b, 'utf8') + Buffer.byteLength(a, 'utf8') > budget)
      return Object.freeze({ ok: false, reason: 'too-large' });
    before = JSON.parse(b);
    after = JSON.parse(a);
    if (depthOf(before) > MAX_DEPTH || depthOf(after) > MAX_DEPTH)
      return Object.freeze({ ok: false, reason: 'too-large' });
    // Members of a collection declared with a member key are matched by that key. Where one of
    // them has no key, or two share one, OEP cannot tell which member is which, so it gives no
    // count rather than a wrong one.
    const keyed = (kind.display?.units ?? []).filter(
      (u): u is DisplayUnit & { at: string; memberKey: string } => !!u.at && !!u.memberKey,
    );
    const keyedAt = declaredKeys(kind.display);
    for (const unit of keyed)
      for (const content of [before, after])
        for (const list of collectionsWhere(content, unit.at, keyedAt).map((c) => c.list))
          if (Array.isArray(list)) {
            const ids = list.map((m) => (m as Record<string, unknown> | null)?.[unit.memberKey]);
            if (ids.some((id) => typeof id !== 'string' || !id) || new Set(ids).size !== ids.length)
              return Object.freeze({ ok: false, reason: 'unkeyed-members' });
          }
    // Always the shared structural diff itself: no review adapter the caller's kind carries runs.
    const diff = structuralDiff<unknown>(keyedAt);
    structural = diff.diff(before, after);
    summary = summarizeDiff(kind, diff.domain, structural, { before, after });
  } catch {
    return Object.freeze({ ok: false, reason: 'invalid-input' });
  }
  const contents = { before, after };
  if (!module?.exports.includes('review')) return Object.freeze({ ok: true, summary });
  let semantic: ExternalSemantic;
  try {
    const raw = await call(module, 'review', [before, after], limits);
    const checked = checkedExternalDiff(raw);
    if (!checked) semantic = Object.freeze({ status: 'failed', reason: 'invalid-output' });
    else {
      const counted = summarizeDiff(kind, `ext:${kind.kind}`, checked, contents);
      const problem = verify(kind.display, structural, checked, contents);
      semantic = Object.freeze(
        problem
          ? { status: 'unverified', reason: problem, summary: counted }
          : { status: 'verified', summary: counted },
      );
    }
  } catch (error) {
    semantic = Object.freeze({
      status: 'failed',
      reason: error instanceof PreviewFailed ? error.reason : 'threw',
    });
  }
  return Object.freeze({ ok: true, summary, semantic });
}

const bytesOf = (s: string | Uint8Array) =>
  typeof s === 'string'
    ? Buffer.from(s, 'utf8')
    : Buffer.from(s.buffer, s.byteOffset, s.byteLength);
const sameBytes = (a: string | Uint8Array, b: string | Uint8Array) => bytesOf(a).equals(bytesOf(b));

/**
 * The display of a verified external package that declares `display@0-draft`: its declaration,
 * checked with the same rules as a built-in kind, and its display module (pinned by the package and
 * by its own hash) running only in the isolated runtime. Undefined when the package declares no
 * display; a Host then shows the kind as `other` with structural counts.
 */
export async function externalKindDisplay(
  verified: VerifiedPackage,
  limits?: Partial<DisplayIsolationLimits>,
): Promise<{ display: KindDisplay; module?: ExternalDisplayModule } | undefined> {
  const addon = verified.manifest.addons?.display;
  if (!addon) return undefined;
  // Checked once now (a package that is already revoked or whose module was swapped is refused
  // here), and again before every call: the module object holds no bytes, only the right to load
  // them from the verified package while its pin still stands.
  const first = await admittedDisplayModule(verified);
  const module: ExternalDisplayModule | undefined = first
    ? Object.freeze({
        exports: Object.freeze([...first.exports]),
        load: async () => {
          const current = await admittedDisplayModule(verified);
          if (!current) throw new Error('Untrusted display module');
          return current.source;
        },
        // The pin still stands and the module's bytes are still the ones this call loaded.
        stillTrusted: async (loaded: string | Uint8Array) => {
          const current = await admittedDisplayModule(verified);
          return !!current && sameBytes(current.source, loaded);
        },
      })
    : undefined;
  const { version: _version, module: _module, ...declaration } = addon;
  const display = isolatedKindDisplay(
    declaration as ExternalDisplayDeclaration,
    module ?? displayModule('', []),
    limits,
  );
  return Object.freeze(module ? { display, module } : { display });
}
