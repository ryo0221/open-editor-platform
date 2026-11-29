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
 * The filter and the added-node list after successful edits: a renamed phase stays the phase
 * filter, and a renamed added element stays shown.
 */
export function owdFilterAfterRenames(
  filter: OwdFlowFilter,
  added: readonly string[],
  intents: readonly WorkflowDefinitionIntent[],
): { filter: OwdFlowFilter; added: string[] } {
  let next = filter;
  let keys = [...added];
  for (const i of intents) {
    if (i.type !== 'rename-id') continue;
    if (i.kind === 'phase' && next.phase === i.id) next = { ...next, phase: i.to };
    const from = owdElementKey({ kind: i.kind, id: i.id });
    keys = keys.map((k) => (k === from ? owdElementKey({ kind: i.kind, id: i.to }) : k));
  }
  return { filter: next, added: keys };
}
