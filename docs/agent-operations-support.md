# Agent operations: every kind

Written by `apps/playground/src/kinds/operations-coverage.test.ts` from the kind registry; do not edit by hand.
Design: [agent-operations-design.md](agent-operations-design.md). 29 of 31 kinds declare operations.
Every kind that declares operations runs the shared conformance check (the 6 rules of §2.5) on its own samples with the diff Hosts review it with; a rule a kind is exempt from is not run and is shown as exempt, not as passed. `content.patch` is offered only where a kind names writable places.
A kind without operations is **NOT RUN**, never counted as passing.

| Kind | Area | Operations | content.patch | Review diff | Conformance | Demo example | Stage |
| --- | --- | --- | --- | --- | --- | --- | --- |
| estimate | office | — (content.patch only) | `/title`, `/description`, `/quantities/**`, `/rates/**`, `/lines/**`, `/adjustments/**`, `/scenarios/**` | structure | PASS 6/6 run | yes | declared |
| analysis | office | — (content.patch only) | `/title`, `/blocks/**`, `/parameters/**`, `/steps/**`, `/scenarios/**`, `/outputs/**` | structure | PASS 6/6 run | yes | declared |
| business-process | office | `process.edits@1.0.0` | not offered | business-process | PASS 5/6 run, rule 2 (outside refused) exempt: 業務プロセス offers no content.patch; every change goes through its edit batch | yes | declared |
| business-finance | office | `finance.edits@1.0.0` | not offered | business-finance | PASS 5/6 run, rule 2 (outside refused) exempt: 事業収支 offers no content.patch; every change goes through its edit batch | yes | declared |
| kpi-tree | office | `kpi.edits@1.0.0` | not offered | kpi-tree | PASS 5/6 run, rule 2 (outside refused) exempt: KPIツリー offers no content.patch; every change goes through its edit batch | yes | declared |
| animation | office | `animation.edits@1.0.0` | not offered | structure | PASS 6/6 run | yes | declared |
| fiction-map | office | `map.change@1.0.0` | not offered | structure | PASS 5/6 run, rule 2 (outside refused) exempt: Fiction Map offers no content.patch; every change goes through map.change | yes | declared |
| geo | office | `geo.edits@1.0.0` | not offered | structure | PASS 6/6 run | yes | declared |
| structured-graph | office | `graph.intents@1.0.0` | not offered | structure | PASS 5/6 run, rule 2 (outside refused) exempt: Structured Graph offers no content.patch; every change goes through Graph intents | yes | declared |
| react-ui | office | `ui.edits@1.0.0` | not offered | structure | PASS 5/6 run, rule 2 (outside refused) exempt: React UI offers no content.patch; every change goes through its edit batch | yes | declared |
| document | office | `text.replace@1.0.0`, `block.insert@1.0.0`, `block.delete@1.0.0`, `block.move@1.0.0` | not offered | document | PASS 5/6 run, rule 2 (outside refused) exempt: Document offers no content.patch; every change goes through the engine operations | yes | declared |
| data | office | `record.add@1.0.0`, `record.set-field@1.0.0`, `record.delete@1.0.0`, `column.add@1.0.0` | not offered | data | PASS 5/6 run, rule 2 (outside refused) exempt: Structured Data offers no content.patch; every change goes through its operations | yes | declared |
| review | office | — | — | — | NOT RUN (no operations) | — | none by design: the compared texts are revisions read from their sources; an agent comments through annotations |
| file | office | — | — | — | NOT RUN (no operations) | — | none by design: the bytes are an upload (images, PDF, text with its original bytes), not JSON content an agent could patch |
| whiteboard | office | `node.add@1.0.0`, `node.move@1.0.0`, `node.set-text@1.0.0`, `node.delete@1.0.0`, `edge.add@1.0.0` | not offered | whiteboard | PASS 5/6 run, rule 2 (outside refused) exempt: Whiteboard offers no content.patch; every change goes through its operations | yes | declared |
| mindmap | office | `edit-branch@1.1.0` | not offered | structure | PASS 5/6 run, rule 2 (outside refused) exempt: Mind Map offers no content.patch; every change goes through edit-branch | yes | declared |
| design | office | `design.intents@1.0.0` | not offered | design | PASS 5/6 run, rule 2 (outside refused) exempt: Design offers no content.patch; every change goes through Design intents | yes | declared |
| slide | office | `slide.add@1.0.0`, `slide.set-title@1.0.0`, `object.add@1.0.0`, `object.set-text@1.0.0`, `object.move@1.0.0`, `object.delete@1.0.0` | not offered | structure | PASS 5/6 run, rule 2 (outside refused) exempt: Slide Deck offers no content.patch; every change goes through its operations | yes | declared |
| schedule | office | `event.add@1.0.0`, `event.move@1.0.0`, `event.set-text@1.0.0`, `event.delete@1.0.0` | not offered | schedule | PASS 5/6 run, rule 2 (outside refused) exempt: Schedule offers no content.patch; every change goes through its event operations | yes | declared |
| cad | engineering | `cad.edits@1.0.0` | not offered | structure | PASS 6/6 run | yes | declared |
| bim | engineering | `bim.edits@1.0.0` | not offered | structure | PASS 6/6 run | yes | declared |
| character | engineering | `character.edits@1.0.0` | not offered | structure | PASS 6/6 run | yes | declared |
| simulation | engineering | `simulation.edits@1.0.0` | not offered | structure | PASS 6/6 run | yes | declared |
| construction | engineering | `construction.edits@1.0.0` | not offered | structure | PASS 6/6 run | yes | declared |
| pcb | engineering | `pcb.edits@1.0.0` | not offered | structure | PASS 6/6 run | yes | declared |
| schematic | engineering | `schematic.edits@1.0.0` | not offered | structure | PASS 6/6 run | yes | declared |
| ladder | engineering | `ladder.edits@1.0.0` | not offered | structure | PASS 6/6 run | yes | declared |
| cosim | engineering | — (content.patch only) | `/name`, `/bindings/**` | structure | PASS 6/6 run | yes | declared |
| drawing | engineering | `drawing.edits@1.0.0` | not offered | structure | PASS 6/6 run | yes | declared |
| factory | engineering | `factory.edits@1.0.0` | not offered | structure | PASS 6/6 run | yes | declared |
| workflow-definition | office | `definition.intents@1.0.0` | not offered | structure | PASS 5/6 run, rule 2 (outside refused) exempt: Workflow Definition offers no content.patch; every change goes through intents | yes | declared |
