# Deliverable display: every kind

Written by `apps/playground/src/kinds/display-coverage.test.ts` from the kind registry; do not edit by hand. The same run writes the machine-readable [deliverable-display-catalog.json](deliverable-display-catalog.json).
Design: [deliverable-display-design.md](deliverable-display-design.md). 7 of 31 kinds declare a display.
**Sample summary**: the kind's own conformance sample (the same operations the agent-operations check runs), counted from the review diff Hosts review it with. **Check**: the shared display check on that sample (declaration valid, every change counted once, the same input gives the same summary, no change gives none). A kind without a display is still shown (family other, changes counted as elements and settings); **NOT RUN** is never counted as passing.

| Kind | Family | Icon | Units | Review diff | Sample summary | Check | Stage |
| --- | --- | --- | --- | --- | --- | --- | --- |
| estimate | — | — | — | structure | — | NOT RUN (no display yet; shown as other with element counts) | D2 |
| analysis | — | — | — | structure | — | NOT RUN (no display yet; shown as other with element counts) | D2 |
| business-process | — | — | — | business-process | — | NOT RUN (no display yet; shown as other with element counts) | D2 |
| business-finance | — | — | — | business-finance | — | NOT RUN (no display yet; shown as other with element counts) | D2 |
| kpi-tree | — | — | — | kpi-tree | — | NOT RUN (no display yet; shown as other with element counts) | D2 |
| animation | — | — | — | structure | — | NOT RUN (no display yet; shown as other with element counts) | D2 |
| fiction-map | — | — | — | structure | — | NOT RUN (no display yet; shown as other with element counts) | D2 |
| geo | — | — | — | structure | — | NOT RUN (no display yet; shown as other with element counts) | D2 |
| structured-graph | diagram | diagram | node (ノード / node, `/nodes`), edge (線 / edge, `/edges`), section (区画 / section, `/sections`), node-layout (ノードの配置 / node layout, `/presentation/nodes`), section-layout (区画の配置 / section layout, `/presentation/sections`) | structure | 1ノードを追加 | PASS 4/4 | declared |
| react-ui | — | — | — | structure | — | NOT RUN (no display yet; shown as other with element counts) | D2 |
| document | document | document | block (段落 / paragraph) | document | 1段落を追加・1段落を修正 | PASS 4/4 | declared |
| data | sheet | sheet | row (行 / row), column (列 / column) | data | 1行を追加・1行を修正 | PASS 4/4 | declared |
| review | — | — | — | structure | — | NOT RUN (no display yet; shown as other with element counts) | D2 |
| file | — | — | — | structure | — | NOT RUN (no display yet; shown as other with element counts) | D2 |
| whiteboard | whiteboard | whiteboard | item (要素 / item), connector (線 / connector) | whiteboard | 1要素を追加・1要素を修正・1線を追加 | PASS 4/4 | declared |
| mindmap | diagram | mindmap | node (ノード / node, `/nodes`) | structure | 1ノードを追加・1ノードを修正 | PASS 4/4 | declared |
| design | — | — | — | design | — | NOT RUN (no display yet; shown as other with element counts) | D2 |
| slide | slide | slide | slide (枚 / slide, `/slides`) | structure | 1枚を追加・1枚を修正 | PASS 4/4 | declared |
| schedule | data | schedule | event (予定 / event) | schedule | 1予定を追加・1予定を修正 | PASS 4/4 | declared |
| cad | — | — | — | structure | — | NOT RUN (no display yet; shown as other with element counts) | D2 |
| bim | — | — | — | structure | — | NOT RUN (no display yet; shown as other with element counts) | D2 |
| character | — | — | — | structure | — | NOT RUN (no display yet; shown as other with element counts) | D2 |
| simulation | — | — | — | structure | — | NOT RUN (no display yet; shown as other with element counts) | D2 |
| construction | — | — | — | structure | — | NOT RUN (no display yet; shown as other with element counts) | D2 |
| pcb | — | — | — | structure | — | NOT RUN (no display yet; shown as other with element counts) | D2 |
| schematic | — | — | — | structure | — | NOT RUN (no display yet; shown as other with element counts) | D2 |
| ladder | — | — | — | structure | — | NOT RUN (no display yet; shown as other with element counts) | D2 |
| cosim | — | — | — | structure | — | NOT RUN (no display yet; shown as other with element counts) | D2 |
| drawing | — | — | — | structure | — | NOT RUN (no display yet; shown as other with element counts) | D2 |
| factory | — | — | — | structure | — | NOT RUN (no display yet; shown as other with element counts) | D2 |
| workflow-definition | — | — | — | structure | — | NOT RUN (no display yet; shown as other with element counts) | D2 |
