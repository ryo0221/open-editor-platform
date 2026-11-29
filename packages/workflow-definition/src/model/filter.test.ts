import { describe, expect, it } from 'vitest';
import { sampleDefinition } from './fixtures';
import {
  OWD_NO_FILTER,
  OWD_PHASES_ONLY,
  owdFlowView,
  owdFlowViewAfterEdit,
  owdFlowViewWithFilter,
  owdReconcileFlowView,
  applyWorkflowDefinitionIntents,
  type OwdDefinition,
  type WorkflowDefinitionIntent,
  owdVisibleNodes,
  projectOwdGraph,
  type OwdFlowFilter,
} from './index';

const def = sampleDefinition();
const graph = projectOwdGraph(def);
const shown = (filter: OwdFlowFilter, context?: Parameters<typeof owdVisibleNodes>[3]) =>
  owdVisibleNodes(def, graph, filter, context).sort();

describe('flow filter (the view state of the flow tab)', () => {
  it('shows the phase order alone by default, and everything without a filter', () => {
    expect(shown(OWD_PHASES_ONLY)).toEqual(['phase:plan', 'phase:research', 'phase:review']);
    expect(shown(OWD_NO_FILTER)).toEqual(graph.nodes.map((n) => n.id).sort());
    expect(shown(OWD_NO_FILTER)).toHaveLength(8);
  });
  it('narrows to a phase: the phases next to it, its deliverables and what they use, its acceptance', () => {
    expect(shown({ ...OWD_NO_FILTER, phase: 'plan' })).toEqual([
      'acceptance:plan.ok',
      'deliverable:notes',
      'deliverable:plan-doc',
      'phase:plan',
      'phase:research',
      'phase:review',
    ]);
    // Every part narrows at once: with the phase order alone, only the phases stay
    expect(shown({ ...OWD_PHASES_ONLY, phase: 'plan' })).toEqual([
      'phase:plan',
      'phase:research',
      'phase:review',
    ]);
    expect(shown({ ...OWD_NO_FILTER, phase: 'missing' })).toHaveLength(graph.nodes.length);
  });
  it('narrows to the selected node and the nodes one edge away, only with a selection', () => {
    const around = { ...OWD_NO_FILTER, around: true };
    expect(shown(around, { selected: 'deliverable:notes' })).toEqual([
      'acceptance:notes.ok',
      'deliverable:notes',
      'deliverable:plan-doc',
      'phase:research',
    ]);
    expect(shown(around)).toHaveLength(8);
  });
  it('finds text in names and acceptance text, with the neighbours of each match', () => {
    expect(shown({ ...OWD_NO_FILTER, text: ' 計画 ' })).toEqual([
      'acceptance:plan.ok',
      'deliverable:notes',
      'deliverable:plan-doc',
      'phase:plan',
      'phase:research',
      'phase:review',
    ]);
    expect(shown({ ...OWD_NO_FILTER, text: '事実がある' })).toEqual([
      'acceptance:notes.ok',
      'deliverable:notes',
      'phase:research',
    ]);
  });
  it('always shows a node added while filtered, and never changes the definition', () => {
    const before = JSON.stringify(def);
    expect(shown(OWD_PHASES_ONLY, { added: ['deliverable:notes', 'phase:gone'] })).toEqual([
      'deliverable:notes',
      'phase:plan',
      'phase:research',
      'phase:review',
    ]);
    expect(JSON.stringify(def)).toBe(before);
  });
  it('narrows nothing for a phase that is gone or a selected section', () => {
    const all = graph.nodes.map((n) => n.id).sort();
    expect(shown({ ...OWD_NO_FILTER, phase: 'gone' })).toEqual(all);
    expect(shown({ ...OWD_NO_FILTER, around: true }, { selected: 'section:early' })).toEqual(all);
  });
});

/** A Host with snapshot Undo/Redo, and the Surface's view state matched once per revision. */
function flowHost(filter: OwdFlowFilter) {
  const past: OwdDefinition[] = [],
    future: OwdDefinition[] = [];
  let d = def;
  let view = owdReconcileFlowView(d, owdFlowView(filter));
  return {
    edit(intents: WorkflowDefinitionIntent[]) {
      past.push(d);
      future.length = 0;
      d = applyWorkflowDefinitionIntents(d, intents);
      view = owdReconcileFlowView(d, owdFlowViewAfterEdit(view, intents));
    },
    undo() {
      future.push(d);
      d = past.pop()!;
      view = owdReconcileFlowView(d, view);
    },
    redo() {
      past.push(d);
      d = future.pop()!;
      view = owdReconcileFlowView(d, view);
    },
    setFilter(f: OwdFlowFilter) {
      view = owdFlowViewWithFilter(view, f, d);
    },
    get view() {
      return view;
    },
    get shown() {
      return owdVisibleNodes(d, projectOwdGraph(d), view.filter, view);
    },
  };
}
const renamePhase = (id: string, to: string): WorkflowDefinitionIntent => ({
  type: 'rename-id',
  kind: 'phase',
  id,
  to,
});
const addNew: WorkflowDefinitionIntent = {
  type: 'add',
  kind: 'deliverable',
  id: 'new',
  fields: { name: '新しい' },
};

describe('flow view state over Host revisions', () => {
  it('follows renames of the filtered phase and an added element through Undo and Redo', () => {
    const h = flowHost({ ...OWD_PHASES_ONLY, phase: 'research' });
    h.edit([addNew]);
    h.edit([
      renamePhase('research', 'survey'),
      { type: 'rename-id', kind: 'deliverable', id: 'new', to: 'brief' },
    ]);
    expect([h.view.filter.phase, h.view.added]).toEqual(['survey', ['deliverable:brief']]);
    h.undo();
    expect([h.view.filter.phase, h.view.added]).toEqual(['research', ['deliverable:new']]);
    expect(h.shown).toContain('deliverable:new');
    h.redo();
    expect([h.view.filter.phase, h.view.added]).toEqual(['survey', ['deliverable:brief']]);
  });
  it('follows a chain of renames that one Undo or Redo reverses at once', () => {
    const h = flowHost({ ...OWD_PHASES_ONLY, phase: 'research' });
    h.edit([renamePhase('research', 'survey'), renamePhase('survey', 'discovery')]);
    expect(h.view.filter.phase).toBe('discovery');
    h.undo();
    expect(h.view.filter.phase).toBe('research');
    h.redo();
    expect(h.view.filter.phase).toBe('discovery');
  });
  it('keeps the identity of a renamed phase when its old ID is used again, also after undoing both', () => {
    const h = flowHost({ ...OWD_PHASES_ONLY, phase: 'research' });
    h.edit([renamePhase('research', 'survey')]);
    h.edit([{ type: 'add', kind: 'phase', id: 'research', fields: { name: '別の工程' } }]);
    expect(h.view.filter.phase).toBe('survey');
    h.edit([{ type: 'delete', kind: 'phase', id: 'survey', cascade: true }]);
    expect(h.view.filter.phase).toBe('');
    // Undo of the delete does not filter again
    h.undo();
    expect(h.view.filter.phase).toBe('');
    const g = flowHost({ ...OWD_PHASES_ONLY, phase: 'research' });
    g.edit([renamePhase('research', 'survey')]);
    g.edit([{ type: 'add', kind: 'phase', id: 'research', fields: { name: '別の工程' } }]);
    g.undo();
    g.undo();
    expect(g.view.filter.phase).toBe('research');
  });
  it('ends the exemptions when the person changes the filter, and drops exemptions of gone elements', () => {
    const h = flowHost(OWD_NO_FILTER);
    h.edit([addNew]);
    expect(h.view.added).toEqual(['deliverable:new']);
    h.setFilter({ ...OWD_NO_FILTER, kinds: { ...OWD_NO_FILTER.kinds, deliverable: false } });
    expect(h.view.added).toEqual([]);
    expect(h.shown).not.toContain('deliverable:new');
    const g = flowHost(OWD_PHASES_ONLY);
    g.edit([addNew]);
    g.edit([{ type: 'delete', kind: 'deliverable', id: 'new' }]);
    expect(g.view.added).toEqual([]);
    g.edit([addNew]);
    expect(g.shown).toContain('deliverable:new');
  });
  it('comes back to a phase chosen in the band when a rename right after it is undone', () => {
    const h = flowHost(OWD_PHASES_ONLY);
    h.setFilter({ ...OWD_PHASES_ONLY, phase: 'research' });
    h.edit([renamePhase('research', 'survey')]);
    h.undo();
    expect(h.view.filter.phase).toBe('research');
  });
  it('keeps the exemption of an element made again by an edit, even when the definition looks as before', () => {
    const h = flowHost(OWD_PHASES_ONLY);
    h.edit([addNew]);
    h.setFilter(OWD_PHASES_ONLY);
    h.edit([{ type: 'delete', kind: 'deliverable', id: 'new' }]);
    h.edit([addNew]);
    expect(h.view.added).toEqual(['deliverable:new']);
    expect(h.shown).toContain('deliverable:new');
  });
  it('keeps the exemptions seen when deleting the filtered phase clears it', () => {
    const h = flowHost({ ...OWD_PHASES_ONLY, phase: 'research' });
    h.edit([addNew]);
    h.edit([{ type: 'rename-id', kind: 'deliverable', id: 'new', to: 'brief' }]);
    h.edit([{ type: 'delete', kind: 'phase', id: 'research', cascade: true }]);
    h.undo();
    h.undo();
    expect([h.view.filter.phase, h.view.added]).toEqual(['', ['deliverable:new']]);
    expect(h.shown).toContain('deliverable:new');
  });
});
