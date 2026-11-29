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
 * it says, so a new element never disappears as it is made) and the ID changes seen while open.
 *
 * Contract with the Host's revisions (its Undo and Redo arrive only as a new definition):
 * - An explicit filter change (the band, clearing) drops the added-node exemptions.
 * - A phase filter or an exemption whose element is renamed follows the new ID, by this Editor's
 *   edit and by the Host undoing or redoing that rename (`renames` maps the IDs both ways).
 * - A phase filter whose phase is gone (deleted, or undone away) is cleared, so it never comes
 *   back on its own when that ID returns; an exemption whose element is gone is dropped.
 */
export interface OwdFlowView {
  filter: OwdFlowFilter;
  added: readonly string[];
  renames: readonly { from: string; to: string }[];
}
export const owdFlowView = (filter: OwdFlowFilter): OwdFlowView => ({
  filter,
  added: [],
  renames: [],
});
/** The view after the person changed the filter: the exemptions end. */
export const owdFlowViewWithFilter = (view: OwdFlowView, filter: OwdFlowFilter): OwdFlowView => ({
  ...view,
  filter,
  added: [],
});
/** The view after this Editor applied `intents`: added nodes are exempt; renames are followed. */
export function owdFlowViewAfterEdit(
  view: OwdFlowView,
  intents: readonly WorkflowDefinitionIntent[],
): OwdFlowView {
  let { filter } = view;
  let added = [...view.added];
  let renames = [...view.renames];
  const forget = (key: string) => {
    renames = renames.filter((r) => r.from !== key && r.to !== key);
  };
  for (const i of intents) {
    const key = 'id' in i && 'kind' in i ? owdElementKey({ kind: i.kind, id: i.id }) : undefined;
    // An added or deleted element is not the one a rename history names: a reused ID is new.
    if (i.type === 'add' && key) {
      forget(key);
      if ((owdFlowKinds as readonly string[]).includes(i.kind)) added.push(key);
    }
    if (i.type === 'delete' && key) {
      forget(key);
      added = added.filter((k) => k !== key);
      if (i.kind === 'phase' && filter.phase === i.id) filter = { ...filter, phase: '' };
    }
    if (i.type !== 'rename-id') continue;
    const from = owdElementKey({ kind: i.kind, id: i.id });
    const to = owdElementKey({ kind: i.kind, id: i.to });
    renames.push({ from, to });
    if (i.kind === 'phase' && filter.phase === i.id) filter = { ...filter, phase: i.to };
    added = added.map((k) => (k === from ? to : k));
  }
  return { filter, added, renames };
}
/**
 * The view matched to the definition as it is now (after any Host revision). Returns `view` itself
 * when nothing changes.
 */
export function owdReconcileFlowView(definition: OwdDefinition, view: OwdFlowView): OwdFlowView {
  const present = new Set(
    owdFlowKinds.flatMap((kind) =>
      owdElements(definition, kind).map((e) => owdElementKey({ kind, id: e.id as string })),
    ),
  );
  // A key that is gone: the nearest ID it was renamed from or to that is here (Undo/Redo), through
  // IDs that are gone too, so one Undo of several renames in a row (a → b → c) still finds it.
  const follow = (key: string): string | undefined => {
    const seen = new Set([key]);
    let frontier = [key];
    while (frontier.length) {
      const next: string[] = [];
      for (const k of frontier)
        for (let n = view.renames.length - 1; n >= 0; n--) {
          const r = view.renames[n]!;
          const other = r.to === k ? r.from : r.from === k ? r.to : undefined;
          if (other === undefined || seen.has(other)) continue;
          if (present.has(other)) return other;
          seen.add(other);
          next.push(other);
        }
      frontier = next;
    }
    return undefined;
  };
  let changed = false;
  let { filter } = view;
  if (filter.phase) {
    const key = owdElementKey({ kind: 'phase', id: filter.phase });
    if (!present.has(key)) {
      const to = follow(key);
      filter = { ...filter, phase: to ? to.slice('phase:'.length) : '' };
      changed = true;
    }
  }
  const added = view.added.flatMap((k) => {
    if (present.has(k)) return [k];
    changed = true;
    const to = follow(k);
    return to ? [to] : [];
  });
  return changed ? { ...view, filter, added: [...new Set(added)] } : view;
}
