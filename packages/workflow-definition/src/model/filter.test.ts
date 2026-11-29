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
  it('follows renamed IDs in the phase filter and the added nodes, also when the Host undoes and redoes the rename', () => {
    const add = {
      type: 'add',
      kind: 'deliverable',
      id: 'new',
      fields: { name: '新しい' },
    } as const;
    const rename = [
      { type: 'rename-id', kind: 'phase', id: 'research', to: 'survey' },
      { type: 'rename-id', kind: 'deliverable', id: 'new', to: 'brief' },
    ] as const;
    const added = applyWorkflowDefinitionIntents(def, [add]);
    const renamed = applyWorkflowDefinitionIntents(added, [...rename]);
    let view = owdFlowViewAfterEdit(owdFlowView({ ...OWD_PHASES_ONLY, phase: 'research' }), [add]);
    view = owdFlowViewAfterEdit(view, rename);
    expect([view.filter.phase, view.added]).toEqual(['survey', ['deliverable:brief']]);
    expect(owdReconcileFlowView(renamed, view)).toBe(view);
    // Host Undo: the old IDs come back
    const undone = owdReconcileFlowView(added, view);
    expect([undone.filter.phase, undone.added]).toEqual(['research', ['deliverable:new']]);
    expect(owdVisibleNodes(added, projectOwdGraph(added), undone.filter, undone)).toContain(
      'deliverable:new',
    );
    // Host Redo: the new IDs again
    const redone = owdReconcileFlowView(renamed, undone);
    expect([redone.filter.phase, redone.added]).toEqual(['survey', ['deliverable:brief']]);
  });
  it('clears a phase filter whose phase is gone and drops exemptions of gone elements, so they never come back on their own', () => {
    const gone = applyWorkflowDefinitionIntents(def, [
      { type: 'delete', kind: 'phase', id: 'review', cascade: true },
    ]);
    const view = {
      ...owdFlowView({ ...OWD_PHASES_ONLY, phase: 'review' }),
      added: ['phase:review'],
    };
    const cleared = owdReconcileFlowView(gone, view);
    expect([cleared.filter.phase, cleared.added]).toEqual(['', []]);
    // Undo brings the phase back; the filter stays cleared
    expect(owdReconcileFlowView(def, cleared)).toBe(cleared);
  });
  it('ends the exemptions when the person changes the filter', () => {
    const add = {
      type: 'add',
      kind: 'deliverable',
      id: 'new',
      fields: { name: '新しい' },
    } as const;
    const next = applyWorkflowDefinitionIntents(def, [add]);
    const view = owdFlowViewAfterEdit(owdFlowView(OWD_NO_FILTER), [add]);
    expect(view.added).toEqual(['deliverable:new']);
    const off = owdFlowViewWithFilter(view, {
      ...OWD_NO_FILTER,
      kinds: { ...OWD_NO_FILTER.kinds, deliverable: false },
    });
    expect(off.added).toEqual([]);
    expect(owdVisibleNodes(next, projectOwdGraph(next), off.filter, off)).not.toContain(
      'deliverable:new',
    );
  });
  it('follows a chain of renames that one Undo or Redo reverses at once', () => {
    const chain = [
      { type: 'rename-id', kind: 'phase', id: 'research', to: 'survey' },
      { type: 'rename-id', kind: 'phase', id: 'survey', to: 'discovery' },
    ] as const;
    const after = applyWorkflowDefinitionIntents(def, [...chain]);
    const view = owdFlowViewAfterEdit(
      owdFlowView({ ...OWD_PHASES_ONLY, phase: 'research' }),
      chain,
    );
    expect(view.filter.phase).toBe('discovery');
    const undone = owdReconcileFlowView(def, view);
    expect(undone.filter.phase).toBe('research');
    expect(owdReconcileFlowView(after, undone).filter.phase).toBe('discovery');
  });
  it('does not take a new element with a reused ID for a renamed one, and a deleted filtered phase clears the filter', () => {
    const steps = [
      [{ type: 'rename-id', kind: 'phase', id: 'research', to: 'survey' }],
      [{ type: 'add', kind: 'phase', id: 'research', fields: { name: '別の工程' } }],
      [{ type: 'delete', kind: 'phase', id: 'survey', cascade: true }],
    ] as const;
    let d = def;
    let view = owdFlowView({ ...OWD_PHASES_ONLY, phase: 'research' });
    for (const step of steps) {
      d = applyWorkflowDefinitionIntents(d, [...step]);
      view = owdReconcileFlowView(d, owdFlowViewAfterEdit(view, step));
    }
    expect(view.filter.phase).toBe('');
    expect(view.renames).toEqual([]);
  });
});
