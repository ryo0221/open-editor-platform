# Deliverable display: previews

Written by `apps/playground/src/kinds/display-coverage.test.ts` from the kind registry; do not edit by hand.
Design: [deliverable-display-design.md](deliverable-display-design.md), section 3. **Preview**: what `renderPreview` makes for the kind (`outline` is the default from its units unless it declares its own). **On the sample**: the preview of the kind's own conformance sample content (a newly created one for a kind without operations). **Check**: a kind with a preview returns it ready, from the same content hash, and the same each time; a kind without one says unsupported.

| Kind | Preview | On the sample | Check |
| --- | --- | --- | --- |
| estimate | outline | 3 lines: 明細 2件：パネル、ボルト | PASS |
| analysis | outline | 6 lines: 手順 1件：revenue | PASS |
| business-process | outline | 6 lines: 案 2件：As-Is、To-Be | PASS |
| business-finance | outline | 5 lines: 前提 5件：opening、price、quantity ほか | PASS |
| kpi-tree | outline | 8 lines: 指標 11件：営業利益率、営業利益、売上 ほか | PASS |
| research | outline | 12 lines (+3): 質問票 1件：申請業務の質問票 v1 | PASS |
| animation | outline | 2 lines: コンポジション 1件：Main | PASS |
| fiction-map | outline | 2 lines: 地物 2件：港、街道 | PASS |
| geo | outline | 2 lines: 地物 2件：p1、p2 | PASS |
| structured-graph | outline | 2 lines: ノード 2件：resource-a、resource-b | PASS |
| react-ui | outline | 4 lines: 画面の部品 5件：card、title、buy ほか | PASS |
| document | outline | 1 line: 段落 2件：Plan、Draft the plan. | PASS |
| data | outline | 2 lines: 行 1件：r1 | PASS |
| review | outline | 1 line: ファイル 2件：example.ts、notes.md | PASS |
| file | none | unsupported (no-preview) | PASS |
| whiteboard | outline | 1 line: 要素 1件：Idea | PASS |
| mindmap | outline | 1 line: ノード 1件：Plan | PASS |
| design | none | unsupported (no-preview) | PASS |
| slide | outline | 1 line: 枚 1件：Intro | PASS |
| schedule | outline | 1 line: 予定 1件：Kickoff | PASS |
| cad | outline | 4 lines: 形状操作 6件：Plate、Hole tool、plate placement ほか | PASS |
| bim | outline | 5 lines: 部材 13件：w-south、w-east、w-north ほか | PASS |
| character | outline | 7 lines: パーツ 1件：Body | PASS |
| simulation | outline | 4 lines: 荷重 1件：Tip load | PASS |
| construction | outline | 5 lines: 作業 28件：Site preparation、Ground slab、Columns 1F ほか | PASS |
| pcb | outline | 8 lines: 部品 12件：j1、u1、u2 ほか | PASS |
| schematic | outline | 6 lines: 部品 3件：r1、d1、sw1 | PASS |
| ladder | outline | 2 lines: ラング 1件：r1 | PASS |
| cosim | outline | 1 line: 結び付け 2件：0、1 | PASS |
| drawing | outline | 2 lines: 図面 2件：地板、注記 | PASS |
| factory | outline | 3 lines: 設備 9件：Housing supply、Machining cell、Buffer ほか | PASS |
| workflow-definition | outline | 0 lines: — | PASS |

External Editors (from their package alone; display module run in the isolated runtime):

| Kind | Preview | On the sample | Check |
| --- | --- | --- | --- |
| example.tasks (extension-sample) | image | svg 339 bytes | PASS |
