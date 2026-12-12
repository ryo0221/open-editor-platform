# @editor-platform/workflow-definition

The workflow-definition Editor (#99): it edits an
[open-workflow-definitions](https://github.com/ryo0221/open-workflow-definitions) (OWD) format 1 or 2
JSON definition that a Host owns. It adds no artifact kind. The design is
[docs/workflow-definition-editor-design.md](../../docs/workflow-definition-editor-design.md).

## `./model` (no React)

- `readOwdDefinition`: opens a format 1 or 2 definition when it can be projected and edited; fields it
  does not edit (gates, placements, views, later fields) are kept as they are.
- `WorkflowDefinitionIntent`, `applyWorkflowDefinitionIntents`, `workflowDefinitionCommand`: every
  edit (add, set fields, delete with `cascade`, change an ID everywhere, reorder, `set-rule`) as one
  command for the Host's Undo. A batch that adds a structure problem is refused as a whole.
  `add-gate`／`set-gate`／`delete-gate` change gates by name (the definition's own or a
  placement's) for headless proposals only; the Editor views keep gates read only.
- `workflowDefinitionGateChanges`: each gate change of a proposal with the full command, the record
  before and after, the phases it affects and how it checks less (`removed`, `phases-narrowed`,
  `timing-narrowed`, `command-changed`, `fields-removed`, `limit-raised`). Placements compare the
  gates they run: giving a placement its own list shows the definition's gates it stops running
  (`inheritedBefore`). A Host shows these and runs no changed gate until a person adopts the proposal.
- `structureDiagnostics`, `cycleDiagnostics`, `mapCheckResults`, `workflowDefinitionDiagnostics`:
  this Editor's checks and the Host's injected OWD `check`, mapped to elements by leading word and
  ID or JSON Pointer. Without a check the diagnostics say that the Host does not check.
- `createOwdGraphAdapter({ check })`, `owdGraphAdapter`, `owdGraphProfile`, `projectOwdGraph`: the
  flow view for `GraphBinding`. Node and Section IDs carry the kind (`phase:concept`); presentation,
  including Section frames, is kept in the Host's sidecar (schema 3). With
  `commitWithPresentation`, dropping a phase into a section moves it and changes its section in one
  edit; without it, pass `binding.sectionDrop` to the Surface.
- `createOwdGraphAdapter({ check, appearance })`, `owdGraphProfileWith(appearance)`: the Host's
  look of the flow view (`OwdGraphAppearance`): node paint, shape and icons (`iconBy` may name a
  deliverable's `form` or acceptance's `checkedBy`) and edge line styles. Schema, labels and
  connection rules stay this Editor's.

ID namespaces follow OWD's check: phases, sections, deliverables and acceptance share one (format 2
separations too); item kinds, rules and roles each have their own.

### Format 1 and format 2 (#164)

|                                                                                                                                     | format 1                                                                                 | format 2                                                                                                                                      |
| ----------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| acceptance `kind`, `performers`; `separations`                                                                                      | unknown fields: kept, never read or rewritten (OWD check reports them)                   | read; `kind` and `performers` editable in the lists; separations shown read only                                                              |
| a change that makes a condition disagree with its kind (checker, approvers, performers, a separation needing confirmation/approval) | —                                                                                        | refused as a structure problem; the lists ask first and remove the stray field in the same edit; existing disagreements open and can be fixed |
| deleting an acceptance a separation names                                                                                           | as before                                                                                | refused, also with cascade (change the separation first)                                                                                      |
| phase `per: { item, from }`                                                                                                         | followed by renames; deleting the item kind or deliverable is refused, also with cascade | same                                                                                                                                          |
| phase `work` (`host`, `external`; absent = unclassified, OWD #47)                                                                   | unknown field: kept, never read or rewritten (OWD check reports it)                      | read; a 仕事の場 select in the lists (未分類 removes the field); an unknown value is shown as is                                              |
| unknown `kind`                                                                                                                      | —                                                                                        | opens, shown as is, reported by the OWD check, never rewritten                                                                                |

- `owdVisibleNodes`, `OWD_NO_FILTER`, `OWD_PHASES_ONLY`: the flow view's filter (kinds, a phase and
  its neighbours, the selected node and its neighbours, text). It is view state only: it never
  changes the definition. `OwdFlowView` (`owdFlowViewAfterEdit`, `owdFlowViewWithFilter`,
  `owdReconcileFlowView`) is its state over the Host's revisions: elements added since the filter
  last changed stay shown until the person changes the filter; this Editor's renames are followed,
  and a definition seen before (the Host's Undo and Redo) brings back its phase filter and
  exemptions, so they keep their element's identity even when an ID is used again. Deleting the
  filtered phase clears the phase filter for good; exemptions of gone elements are dropped.
- `workflowDefinitionDiff`: what changed from a version to the draft, by element ID.
- `owdMindmapLink`, `owdBranchStatus`, `owdLinkedBranches`, `owdRenameLinkRequests`: the Mind Map
  branch link (`owd:<definition id>` / `<kind>:<id>`), its state against the definition (linked,
  missing, other, unlinked) and the link requests that follow an ID change.

## `.` (React views)

`WorkflowDefinitionSurface({ binding, revision, check?, baseline?, initialTab?, initialFlowFilter? })`
shows the definition as tabs over the same JSON: flow (`GraphSurface`, phases and sections, with a
filter band over kinds, a phase, the selected node's neighbours and text; the phase order alone by
default, or the Host's `initialFlowFilter`), lists (phases, sections, deliverables with their outline, acceptance,
roles), matrices (item kinds, rules, phases × deliverables, citations, coverage, acceptance ×
rules), the definition's own fields (gates and placements read only), and the changes from
`baseline`. Every edit goes through `binding.options.execute` as one `workflowDefinitionCommand`,
so the Host's one Undo covers all views. Elements are added with a shared form that asks for the ID.

With `mindmap: {branches, requestLinks}`, a Mind Map tab lists the Host's branches: an unlinked
branch becomes an element (its title as the name, the ID typed), then the Surface asks the Host to
link the branch; an ID change asks the linked branches to follow. The two are separate edits with
separate Undo, so the tab shows drift (a link to a missing element) instead of fixing it. With
`proposal: {label, intents}` and `onProposal`, an outside draft is previewed as changes and enters
the definition only when the person applies it, as one command.
The Surface imports its own stylesheet, also exported as `./styles.css`.

The reference Host is `apps/workflow-definition-reference` (Playground
`/workflow-definition-host.html`): in-memory source and sidecar, one Undo, a saved version for the
changes tab, read only, with or without `commitWithPresentation`, and the pinned OWD check injected.

## Tests

`fixtures/owd-2b837f5` (format 2 check, used by the reference Host and the format 2 tests) and
`fixtures/owd-446706b` are test-only copies of OWD at a pinned commit (MIT): schema, `check.mjs`,
the generated validator and four published definitions. OEP does not depend on OWD at run time;
the reference Host imports the copy only to show a Host-injected check.

Browser flows: `tests/e2e/workflow-definition.spec.ts`, `workflow-definition-mobile.spec.ts` and
`workflow-definition-format2.spec.ts` (format 2 import, edit, Save, re-read).
