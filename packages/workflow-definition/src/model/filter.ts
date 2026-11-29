import { canonicalJson } from '@editor-platform/artifact-core';
import type { GraphDocument } from '@editor-platform/structured-graph/model';
import { owdElementKey, owdElements } from './ids';
import { type OwdDefinition } from './types';
import type { WorkflowDefinitionIntent } from './commands';

/** The element kinds the flow view draws as nodes. */
export type OwdFlowKind = 'phase' | 'deliverable' | 'acceptance' | 'role';
export const owdFlowKinds: readonly OwdFlowKind[] = ['phase', 'deliverable', 'acceptance', 'role'];

/**
 * What the flow view shows. Every part narrows at once: a node is shown only when it passes all of
 * them. The filter is view state only; it never changes the definition and is not saved.
 */
export interface OwdFlowFilter {
  /** Kinds shown (true) or hidden (false). */
  kinds: Record<OwdFlowKind, boolean>;
  /**
   * A phase ID, or '' for all phases (a phase ID that is not in the definition counts as ''). Shows the phase, the phases right before and after it, its
   * deliverables and the deliverables they use, and its acceptance.
   */
  phase: string;
  /** Only the selected node and the nodes one edge away (no narrowing without a selected node). */
  around: boolean;
  /** Text in a name (phase, deliverable, role) or acceptance text; matches and their neighbours. */
  text: string;
}
/** Everything shown. */
export const OWD_NO_FILTER: OwdFlowFilter = {
  kinds: { phase: true, deliverable: true, acceptance: true, role: true },
  phase: '',
  around: false,
  text: '',
};
/** The flow view's default: the phase order alone. */
export const OWD_PHASES_ONLY: OwdFlowFilter = {
  ...OWD_NO_FILTER,
  kinds: { phase: true, deliverable: false, acceptance: false, role: false },
};

/**
 * The node IDs of the projected graph (`projectOwdGraph`) to show, in graph order. `selected` is
 * the selected node ID for `around`; `added` are nodes added since the view opened, shown whatever
 * the filter says so a new element never disappears as it is made.
 */
export function owdVisibleNodes(
  definition: OwdDefinition,
  graph: Pick<GraphDocument, 'nodes' | 'edges'>,
  filter: OwdFlowFilter,
  context: { selected?: string; added?: readonly string[] } = {},
): string[] {
  const all = graph.nodes.map((n) => n.id);
  const kindOf = new Map(graph.nodes.map((n) => [n.id, n.type]));
  const neighbours = new Map<string, Set<string>>();
  const link = (a: string, b: string) => {
    if (!neighbours.has(a)) neighbours.set(a, new Set());
    neighbours.get(a)!.add(b);
  };
  for (const e of graph.edges) {
    link(e.from, e.to);
    link(e.to, e.from);
  }
  const around = (keys: Iterable<string>) => {
    const out = new Set<string>();
    for (const k of keys) {
      out.add(k);
      for (const n of neighbours.get(k) ?? []) out.add(n);
    }
    return out;
  };
  const sets: Set<string>[] = [
    new Set(all.filter((k) => filter.kinds[kindOf.get(k) as OwdFlowKind] === true)),
  ];
  const phases = owdElements(definition, 'phase');
  const p = filter.phase ? phases.find((x) => x.id === filter.phase) : undefined;
  // A phase that is gone (deleted, renamed, undone) narrows nothing, as the band shows "all".
  if (p) {
    const keys = new Set<string>();
    const str = (v: unknown) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
    const phase = (id: string) => keys.add(owdElementKey({ kind: 'phase', id }));
    phase(filter.phase);
    for (const a of str(p.after)) phase(a);
    for (const q of phases) if (str(q.after).includes(filter.phase)) phase(q.id as string);
    for (const d of str(p.deliverables)) {
      keys.add(owdElementKey({ kind: 'deliverable', id: d }));
      const made = owdElements(definition, 'deliverable').find((x) => x.id === d);
      for (const u of str(made?.uses)) keys.add(owdElementKey({ kind: 'deliverable', id: u }));
    }
    for (const a of str(p.acceptance)) keys.add(owdElementKey({ kind: 'acceptance', id: a }));
    sets.push(keys);
  }
  // Only a selected node narrows; a selected section (a frame, not a node) does not.
  if (filter.around && context.selected && all.includes(context.selected))
    sets.push(around([context.selected]));
  const text = filter.text.trim().toLowerCase();
  if (text) {
    const hits: string[] = [];
    for (const kind of owdFlowKinds)
      for (const e of owdElements(definition, kind)) {
        const words = kind === 'acceptance' ? e.text : e.name;
        if (typeof words === 'string' && words.toLowerCase().includes(text))
          hits.push(owdElementKey({ kind, id: e.id as string }));
      }
    sets.push(around(hits));
  }
  const added = new Set(context.added ?? []);
  return all.filter((k) => added.has(k) || sets.every((s) => s.has(k)));
}

/**
 * The flow view's state: the filter, the nodes added since the filter last changed (shown whatever
 * it says, so a new element never disappears as it is made), and what the ID-bound parts (the
 * phase filter and the exemptions) were for each definition seen while open.
 *
 * Contract with the Host's revisions (its Undo and Redo arrive only as a new definition):
 * - An explicit filter change (the band, clearing) drops the exemptions and what was seen.
 * - This Editor's rename of the filtered phase or an exempt element follows the new ID.
 * - A definition seen before (Undo and Redo return earlier definitions) brings back its phase
 *   filter and exemptions, so a rename that is undone or redone keeps them by identity, also
 *   when an ID was used again in between.
 * - Deleting the filtered phase clears the phase filter for good (Undo does not filter again);
 *   a phase filter or exemption whose element is otherwise gone is cleared or dropped.
 */
export interface OwdFlowView {
  filter: OwdFlowFilter;
  added: readonly string[];
  /** Definition (canonical JSON) → its phase filter and exemptions. */
  seen: ReadonlyMap<string, { phase: string; added: readonly string[] }>;
  /** Set by this Editor's edit until its revision is matched: that state is new, not a return. */
  edited?: boolean;
}
const SEEN_MAX = 200;
export const owdFlowView = (filter: OwdFlowFilter): OwdFlowView => ({
  filter,
  added: [],
  seen: new Map(),
});
/**
 * The view after the person changed the filter: the exemptions and what was seen end, and the
 * definition shown now (`definition`) is recorded with the new filter, so Undo can come back to it.
 */
export function owdFlowViewWithFilter(
  _view: OwdFlowView,
  filter: OwdFlowFilter,
  definition?: OwdDefinition,
): OwdFlowView {
  const view = owdFlowView(filter);
  return definition
    ? { ...view, seen: new Map([[canonicalJson(definition), { phase: filter.phase, added: [] }]]) }
    : view;
}
/** The view after this Editor applied `intents`: added nodes are exempt; renames are followed. */
export function owdFlowViewAfterEdit(
  view: OwdFlowView,
  intents: readonly WorkflowDefinitionIntent[],
): OwdFlowView {
  let { filter, seen } = view;
  let added = [...view.added];
  for (const i of intents) {
    if (!('kind' in i) || !('id' in i)) continue;
    const key = owdElementKey({ kind: i.kind, id: i.id });
    if (i.type === 'add' && (owdFlowKinds as readonly string[]).includes(i.kind)) added.push(key);
    if (i.type === 'delete') {
      added = added.filter((k) => k !== key);
      if (i.kind === 'phase' && filter.phase === i.id) {
        filter = { ...filter, phase: '' };
        // Undo must not filter to it again; the exemptions seen stay.
        seen = new Map([...seen].map(([k, v]) => [k, { ...v, phase: '' }]));
      }
    }
    if (i.type === 'rename-id') {
      const to = owdElementKey({ kind: i.kind, id: i.to });
      if (i.kind === 'phase' && filter.phase === i.id) filter = { ...filter, phase: i.to };
      added = added.map((k) => (k === key ? to : k));
    }
  }
  return { filter, added: [...new Set(added)], seen, edited: true };
}
/**
 * The view matched to the definition as it is now (after this Editor's edit or a Host revision),
 * recording it as seen. Returns `view` itself when nothing changes.
 */
export function owdReconcileFlowView(definition: OwdDefinition, view: OwdFlowView): OwdFlowView {
  const id = canonicalJson(definition);
  const present = new Set(
    owdFlowKinds.flatMap((kind) =>
      owdElements(definition, kind).map((e) => owdElementKey({ kind, id: e.id as string })),
    ),
  );
  // Only a revision this Editor did not make (the Host's Undo and Redo) returns to a seen state.
  const before = view.edited ? undefined : view.seen.get(id);
  let phase = before ? before.phase : view.filter.phase;
  let added = before ? [...before.added] : [...view.added];
  if (phase && !present.has(owdElementKey({ kind: 'phase', id: phase }))) phase = '';
  added = added.filter((k) => present.has(k));
  const same =
    phase === view.filter.phase &&
    added.length === view.added.length &&
    added.every((k, n) => k === view.added[n]);
  const recorded = view.seen.get(id);
  if (
    !view.edited &&
    same &&
    recorded?.phase === phase &&
    recorded.added.length === added.length &&
    recorded.added.every((k, n) => k === added[n])
  )
    return view;
  const seen = new Map(view.seen);
  seen.delete(id);
  seen.set(id, { phase, added });
  while (seen.size > SEEN_MAX) seen.delete(seen.keys().next().value!);
  // `edited` is left out: the edit's revision is matched.
  return {
    filter: same ? view.filter : { ...view.filter, phase },
    added: same ? view.added : added,
    seen,
  };
}
