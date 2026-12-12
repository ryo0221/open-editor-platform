// The structural diff (docs/agent-operations-design.md K4): a ProposalDiffAdapter for kinds that
// have no domain diff yet. It compares the native JSON, matches array members by a stable `id`
// field when every member has a distinct one, and names each change by its JSON Pointer. Numbers
// carry `units: 'unknown'`: the structure cannot say what unit or coordinate system they are in.
import { canonicalJson } from '@editor-platform/artifact-core';
import type { ProposalDiffAdapter, SemanticChange } from '@editor-platform/editor-core';

export const STRUCTURAL_DOMAIN = 'structure';
type Json = unknown;
const plain = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const escape = (k: string) => k.replace(/~/g, '~0').replace(/\//g, '~1');
const idOf = (v: unknown) => (plain(v) && typeof v.id === 'string' && v.id ? v.id : undefined);
/** Members matched by `id` when all of them have distinct IDs. */
function idsOf(list: readonly unknown[]): string[] | undefined {
  const ids = list.map(idOf);
  if (ids.some((id) => id === undefined)) return undefined;
  return new Set(ids).size === ids.length ? (ids as string[]) : undefined;
}
const ABSENT = Symbol('absent');

function compare(
  before: Json | typeof ABSENT,
  after: Json | typeof ABSENT,
  path: string,
  element: string,
  out: SemanticChange[],
) {
  const change = (kind: SemanticChange['kind'], b: unknown, a: unknown, id = element) => {
    const number = typeof b === 'number' || typeof a === 'number';
    out.push({
      domain: STRUCTURAL_DOMAIN,
      kind,
      elementId: id,
      property: path,
      ...(b === ABSENT ? {} : { before: b }),
      ...(a === ABSENT ? {} : { after: a }),
      ...(number ? { units: 'unknown' } : {}),
    });
  };
  if (before === ABSENT || after === ABSENT) {
    const value = before === ABSENT ? after : before;
    return change(before === ABSENT ? 'added' : 'removed', before, after, idOf(value) ?? element);
  }
  if (canonicalJson(before) === canonicalJson(after)) return;
  if (Array.isArray(before) && Array.isArray(after)) {
    const beforeIds = idsOf(before);
    const afterIds = idsOf(after);
    if (beforeIds && afterIds) {
      for (const [i, id] of beforeIds.entries())
        if (!afterIds.includes(id)) compare(before[i], ABSENT, `${path}/${i}`, id, out);
      for (const [i, id] of afterIds.entries()) {
        const at = beforeIds.indexOf(id);
        compare(at < 0 ? ABSENT : before[at], after[i], `${path}/${i}`, id, out);
      }
      const kept = afterIds.filter((id) => beforeIds.includes(id));
      const keptBefore = beforeIds.filter((id) => afterIds.includes(id));
      if (kept.some((id, i) => id !== keptBefore[i])) change('order', beforeIds, afterIds);
      return;
    }
    const n = Math.max(before.length, after.length);
    for (let i = 0; i < n; i++)
      compare(
        i < before.length ? before[i] : ABSENT,
        i < after.length ? after[i] : ABSENT,
        `${path}/${i}`,
        element,
        out,
      );
    return;
  }
  if (plain(before) && plain(after)) {
    const id = idOf(after) ?? element;
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    for (const k of keys)
      compare(
        Object.hasOwn(before, k) ? before[k] : ABSENT,
        Object.hasOwn(after, k) ? after[k] : ABSENT,
        `${path}/${escape(k)}`,
        id,
        out,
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
export function structuralDiff<C>(): ProposalDiffAdapter<C> {
  return {
    domain: STRUCTURAL_DOMAIN,
    has: (content, id) => hasId(content, id),
    diff: (before, after) => {
      const changes: SemanticChange[] = [];
      compare(before, after, '', '', changes);
      return { changes, view: [], fallback: [] };
    },
  };
}
