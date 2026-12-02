# Issue #111：拡大後もスクロールで図の四辺へ届く

日付：2026-12-02。[Issue #111](https://github.com/ryo0221/open-editor-platform/issues/111) の修正の検証記録。

## source と環境

- ベース：main `49b52b520fc7a56f217b4ea599d06b628d22b4c3`（調査基準と同じ。作業開始時の main も同じ）。
- 実装と試験の source：`cefe3fc3fa2f77a90d6069c15811f77a93735552`。それ以後の commit はこの記録だけ。
- Linux、Node 22.23.5、TypeScript 5.9.2、Playwright 1.63.0、Chromium（同梱）、既定の suite（開発サーバ）の desktop 1280×900 と mobile。
- Safari／iOS 実機、PaoBub に組み込んだ状態は未実施（PaoBub は参照更新の PR で確かめる）。

## 原因と修正

`wheelGraphCamera` はポインター位置を保つ pan を計算し、`useGraphCamera.show()` は pan/zoom を適用して scroll を 0 に戻していた。
plane は `translate(pan) scale(zoom)` で描くため、拡大や pan、負の座標（工程定義の空の Section は `y=-200`）で図の一部が camera pixel 0 より左・上に出ると、
ネイティブ scroll の最小値 0 から届かなかった。

`structured-graph` の共通層で次のようにした。

- `graphCanvasExtent`（`view-model.ts`）：camera と図の範囲から scroll 領域を求める。camera pixel 0 より左・上に描かれる量（＋余白 20px）を `origin` とし、
  plane を `left/top: origin` でずらす。幅・高さは図の右端・下端まで、ずらしたときは camera pixel 0 から 1 画面分以上。
- `useGraphCamera`（`view-hooks.ts`）：Fit・wheel 拡大などの `show` の後は scroll を `origin`（camera pixel 0）へ、それ以外で `origin` が変わったときは scroll を同じだけ動かす。
  ctrl/⌘ + wheel は `scroll - origin` を camera の scroll として畳み込み、まだ描いていない wheel の段はその camera から続ける。
- plane の `transform` は従来どおり `translate(pan) scale(zoom)`。選択・ドラッグ・接続端点・Section 操作は plane の画面上の矩形と `clientX` の差分を使うので変更不要。
- 保存されたノード・Section の座標は変えない。表示操作は成果物・版・Undo を変えない。

## 試験

修正前（ベースの source に試験だけを置いた状態）と修正後で同じ試験を流した。

| 試験                                                                               | 確かめること                                                                                                                                                                                            | ベース                      | 修正後 |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- | ------ |
| e2e `structured-graph-scroll-reach.spec.ts`「workflow: Fit → ctrl+wheel to 200%…」 | 工程＋成果物で Fit→ctrl+wheel 200%、ポインター位置の保持、四辺・左上の「進め方」、scroll 済みからの縮小・拡大でのポインター保持と到達、方向ボタン・フィルター変更・リサイズ・表示を戻す、定義 JSON 不変 | 失敗（左 504px 届かない）   | 通過   |
| 同「workflow: an empty Section above the drawing…」                                | 空の Section を足し Fit→「＋」で 200%、上端と Section 枠へ到達、「−」の後、定義 JSON 不変                                                                                                               | 失敗（上 116px 届かない）   | 通過   |
| 同「GraphSurface: ctrl+wheel to 200%…」                                            | 通常の GraphSurface（reading Host）、文書不変                                                                                                                                                           | 失敗（左 890px・上 1193px） | 通過   |
| 同「DataGraphSurface: ctrl+wheel…」                                                | データのグラフ表示、Data 不変                                                                                                                                                                           | 失敗（左 400px）            | 通過   |
| 同「after zooming past the scroll origin, a node drag…」                           | 原点をずらした状態でのドラッグが Section へ入る（edits 1 件）                                                                                                                                           | 失敗（左 360px・上 139px）  | 通過   |
| e2e `structured-graph-scroll-reach-mobile.spec.ts` GraphSurface                    | mobile で Fit→「＋」200%、到達、文書不変                                                                                                                                                                | 失敗（左 134px）            | 通過   |
| 同 workflow                                                                        | mobile の工程定義で「＋」200%（正の座標だけなので基準版でも届く。回帰の確認）                                                                                                                           | 通過                        | 通過   |
| vitest `display.test.ts`「#111 the scrollable extent…」                            | Fit では原点をずらさない、Issue の実測 camera を含む 5 つの camera で四辺が scroll 領域に入り、camera pixel 0 へ scroll できる                                                                          | —                           | 通過   |

到達は scroll 値でなく、scroll を両端へ動かしたときに `.ep-graph-node`・`.ep-graph-section`・線（`path`）・線のラベルの画面上の矩形が canvas の表示領域に入るかで測る（1px 以内）。

既存試験の変更：`structured-graph-reading-fixtures.ts` の `checkGraphSwitchCamera` は、Graph 切替後の scroll が `[0, 0]` であることを確かめていた。
reading fixture の図は origin camera で x=-100 付近まで描かれ、ベースではそこへ届かなかった。切替後に camera pixel 0 が見えること（`scroll - plane のずれ = [0, 0]`）を確かめる形に直した。
plane の `transform` を確かめる試験（initial camera）は変更なしで通る。

## 実行結果

- `npm test`（vitest 全体）：921 files／8,349 件通過、401 件 skip（実装途中の source で実行。その後の変更は `structured-graph` だけで、`structured-graph`・`structured-data-graph`・`workflow-definition` の 337 件を最終 source で再実行して通過）。
- `tsc --noEmit`、`eslint .`、`prettier --check`（変えたファイル）、`npm run check:files`、`npm run test:tooling`（213 件）、`npm run build`：通過。
- e2e：`structured-graph*`・`workflow-definition*` の spec 12 本（desktop／mobile、104 件）で 103 件通過。
  `structured-graph.spec.ts:100`「ordinary native: keyboard selection…」の 1 件はベースでも同じく失敗する既存の失敗。
  追加の `structured-graph-scroll-reach-mobile.spec.ts` 2 件は別に実行して通過。
- 画面写真（拡大後の左上、空の Section、mobile）を見て、端のノード・Section 枠・線・ラベルが表示領域に入ることを確かめた。ブラウザのエラーは fixtures の監視で 0 件。
- 全 e2e は流していない（自動の Actions と manual dispatch は止めてある。プロジェクトの方針で全体は別の場で流す）。

## レビューでの直し（Codex P2）

左端・上端まで scroll した状態で方向ボタン（→・↓）を押すと、はみ出しが減って `origin` が小さくなり、scroll の補正が 0 で止まって図が動かなかった。
ノードを右へドラッグして左端のはみ出しが減る場合も同じ。`graphCanvasExtent` に今の表示位置（`shown`：canvas の左上の camera pixel）を渡し、
すでに見えている左・上の余白は `origin` に残すようにした。scroll すれば次の描画で余白は縮む。

- e2e「workflow: Fit → ctrl+wheel…」に、左上の端で →・↓ を押すと「進め方」が 50px 動き、←・↑ で戻ることを足した。直す前の実装（`298b399`）では動かず失敗（差 50px）、直した後は通過。
- vitest `display.test.ts` に、Issue の camera で →・↓ を押した後も `origin` が 606／188 に残ること、`shown` が無ければはみ出し分（556／138）だけになることを足した。

2 回目の指摘（Codex P2）：右端・下端まで scroll した状態で ←・↑ を押すと `origin` が増えるのに scroll 領域が伸びず、scroll の補正が最大値で止まって図が動かなかった。
`shown` が正（右・下へ scroll している）ときは、その位置から 1 画面分を scroll 領域に残すようにした。
あわせて、scroll の補正を DOM の今の値への加算から「前に見えていた camera pixel ＋ 新しい `origin`」の代入に替えた。scroll 領域が縮むと、補正の前にブラウザーが scroll 位置を切り詰め、加算では二重に動くため（右端で ← の後に → を押すと 100px 動いた）。

- e2e「workflow: Fit → ctrl+wheel…」に、右下の端で ←・↑ を押すと「振り返り」が 50px 動き、→・↓ で元の位置へ戻ることを足した。直す前（`47b90b8`）は失敗（差 50px）、直した後は通過。
- vitest `display.test.ts` に、右下の端で ←・↑ を押した後も、同じ表示位置が scroll 領域に収まることを足した。

## #112 と合わせた状態

#112 の修正（main `c82fc699`）を取り込み、上の 2 回目の直しを入れた head で確かめた。

- e2e：`structured-graph*`・`workflow-definition*`・`canvas-narrow-pan-mobile` の spec 14 本（desktop／mobile、110 件）で 109 件通過。失敗は既存の `structured-graph.spec.ts:100` の 1 件だけ。
- vitest：`structured-graph`・`structured-data-graph`・`workflow-definition` の 337 件、`tsc --noEmit`、`eslint`（変えたファイル）が通過。
- PaoBub（dev `b7f394c`）の固定参照をこの修正に替えた手元の組み立てで、定義の画面「ソフトウェア製品の開発」の「工程と成果物」を全体表示（約 15%）から ctrl + ホイールで 200% にし、
  四辺へ scroll で届くこと・達成条件の絞り込みを変えても届くこと・定義が変わらないことを PaoBub の e2e で確かめた。基準版 `49b52b52` では左に 4,263px 届かず失敗。

## 範囲の外

- 狭い幅で Pan ボタンが隠れる件は #112 で別に直す。
