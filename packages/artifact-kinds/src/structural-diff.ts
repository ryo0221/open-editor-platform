// The structural diff (docs/agent-operations-design.md K4): a ProposalDiffAdapter for kinds that
// have no domain diff yet. It compares the native JSON and matches array members by a stable `id`
// field when every member has a distinct one. `property` names each change by a path that is the
// same in before and after (members matched by id appear as `[<id as JSON>]`), and
// `propertyLabel` gives the JSON Pointers of the place before and after. Any change holding a
// number carries `units: 'unknown'`: the structure cannot say what unit or coordinate system it is.
import { canonicalJson } from '@editor-platform/artifact-core';
import type { ProposalDiffAdapter, SemanticChange } from '@editor-platform/editor-core';

export const STRUCTURAL_DOMAIN = 'structure';
type Json = unknown;
const plain = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const escape = (k: string) => k.replace(/~/g, '~0').replace(/\//g, '~1');
const idOf = (v: unknown, key = 'id') =>
  plain(v) && typeof v[key] === 'string' && v[key] ? (v[key] as string) : undefined;
/** Members matched by their key (`id` unless declared otherwise) when all have distinct keys. */
function idsOf(list: readonly unknown[], key = 'id'): string[] | undefined {
  const ids = list.map((v) => idOf(v, key));
  if (ids.some((id) => id === undefined)) return undefined;
  return new Set(ids).size === ids.length ? (ids as string[]) : undefined;
}
const ABSENT = Symbol('absent');
/** Whether a value holds a number anywhere inside it. */
function holdsNumber(value: unknown): boolean {
  if (typeof value === 'number') return true;
  if (Array.isArray(value)) return value.some(holdsNumber);
  return plain(value) && Object.values(value).some(holdsNumber);
}
/**
 * Where a change is. `key` is the same in before and after: an array member matched by `id` is
 * named by that id (`[<id as JSON>]`), so two changes never share a key. `before` and `after` are
 * the JSON Pointers of the place in each content (absent on the side where it does not exist).
 */
interface Place {
  key: string;
  before?: string;
  after?: string;
}
const into = (place: Place, segment: string, beforeAt?: string, afterAt?: string): Place => ({
  key: `${place.key}/${segment}`,
  ...(place.before !== undefined && beforeAt !== undefined
    ? { before: `${place.before}/${beforeAt}` }
    : {}),
  ...(place.after !== undefined && afterAt !== undefined
    ? { after: `${place.after}/${afterAt}` }
    : {}),
});

/**
 * A declared member key: arrays at `at` (a JSON Pointer where `*` matches any one segment) match
 * their members by `key` instead of `id`.
 */
export interface StructuralKey {
  at: string;
  key: string;
}
const segments = (pointer: string) => (pointer === '' ? [] : pointer.split('/').slice(1));
/** The member key of the array at `pointer` (a JSON Pointer with indices): declared, else `id`. */
export function keyAt(keys: readonly StructuralKey[], pointer: string | undefined): string {
  if (pointer === undefined || !keys.length) return 'id';
  const path = segments(pointer);
  for (const { at, key } of keys) {
    const pattern = segments(at);
    if (pattern.length === path.length && pattern.every((p, i) => p === '*' || p === path[i]))
      return key;
  }
  return 'id';
}

function compare(
  before: Json | typeof ABSENT,
  after: Json | typeof ABSENT,
  place: Place,
  element: string,
  out: SemanticChange[],
  keys: readonly StructuralKey[] = [],
) {
  const change = (kind: SemanticChange['kind'], b: unknown, a: unknown, id = element) => {
    const at = [
      ...(place.before !== undefined && b !== ABSENT
        ? [`before ${place.before === '' ? '(root)' : place.before}`]
        : []),
      ...(place.after !== undefined && a !== ABSENT
        ? [`after ${place.after === '' ? '(root)' : place.after}`]
        : []),
    ];
    out.push({
      domain: STRUCTURAL_DOMAIN,
      kind,
      elementId: id,
      property: place.key,
      propertyLabel: at.join(', '),
      ...(b === ABSENT ? {} : { before: b }),
      ...(a === ABSENT ? {} : { after: a }),
      // The structure cannot say what unit or coordinate system a number (also inside an added
      // or removed object) is in.
      ...(holdsNumber(b === ABSENT ? undefined : b) || holdsNumber(a === ABSENT ? undefined : a)
        ? { units: 'unknown' }
        : {}),
    });
  };
  if (before === ABSENT || after === ABSENT) {
    const value = before === ABSENT ? after : before;
    return change(before === ABSENT ? 'added' : 'removed', before, after, idOf(value) ?? element);
  }
  if (canonicalJson(before) === canonicalJson(after)) return;
  if (Array.isArray(before) && Array.isArray(after)) {
    const key = keyAt(keys, place.after ?? place.before);
    const beforeIds = idsOf(before, key);
    const afterIds = idsOf(after, key);
    if (beforeIds && afterIds) {
      const seg = (id: string) => escape(`[${JSON.stringify(id)}]`);
      // Indexed once, so matching members is linear in the number of members.
      const beforeAt = new Map(beforeIds.map((id, i) => [id, i]));
      const afterHas = new Set(afterIds);
      for (const [i, id] of beforeIds.entries())
        if (!afterHas.has(id))
          compare(before[i], ABSENT, into(place, seg(id), String(i)), id, out, keys);
      for (const [i, id] of afterIds.entries()) {
        const at = beforeAt.get(id) ?? -1;
        compare(
          at < 0 ? ABSENT : before[at],
          after[i],
          into(place, seg(id), at < 0 ? undefined : String(at), String(i)),
          id,
          out,
          keys,
        );
      }
      const kept = afterIds.filter((id) => beforeAt.has(id));
      const keptBefore = beforeIds.filter((id) => afterHas.has(id));
      if (kept.some((id, i) => id !== keptBefore[i])) change('order', beforeIds, afterIds);
      return;
    }
    const n = Math.max(before.length, after.length);
    for (let i = 0; i < n; i++)
      compare(
        i < before.length ? before[i] : ABSENT,
        i < after.length ? after[i] : ABSENT,
        into(place, String(i), String(i), String(i)),
        element,
        out,
        keys,
      );
    return;
  }
  if (plain(before) && plain(after)) {
    const id = idOf(after) ?? element;
    const names = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    for (const k of names)
      compare(
        Object.hasOwn(before, k) ? before[k] : ABSENT,
        Object.hasOwn(after, k) ? after[k] : ABSENT,
        into(place, escape(k), escape(k), escape(k)),
        id,
        out,
        keys,
      );
    return;
  }
  change('property', before, after);
}

function hasId(value: unknown, id: string): boolean {
  if (Array.isArray(value)) return value.some((v) => hasId(v, id));
  if (!plain(value)) return false;
  return value.id === id || Object.values(value).some((v) => hasId(v, id));
}

/** The structural diff adapter for any JSON content. */
export function structuralDiff<C>(keys: readonly StructuralKey[] = []): ProposalDiffAdapter<C> {
  return {
    domain: STRUCTURAL_DOMAIN,
    has: (content, id) => hasId(content, id),
    diff: (before, after) => {
      const changes: SemanticChange[] = [];
      compare(before, after, { key: '', before: '', after: '' }, '', changes, keys);
      return { changes, view: [], fallback: [] };
    },
  };
}
