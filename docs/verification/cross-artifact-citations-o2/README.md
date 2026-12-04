# 成果物をまたぐ引用 O2 の受入の記録

[設計](../../cross-artifact-citation-design.md) の O2（16 節。Data を引用元、Slide・Document を引用先、Playground の local Host）の受入の記録。O2 の受入は C4・C6〜C9・C12、C11・C13 の UI・出力の部分、それに O1 の再レビューから引き継いだ 5 点（16.2）。

## 対象と宣言範囲

| 項目                 | 内容                                                                                                                                                                                                           |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| package              | `artifact-references`（`./citations`・`./citation-drawing`）・`structured-data`（`./citation-source`）・`slide`（`./citations`）・`document`（`./cross-citations`）・`collaboration-office`・`apps/playground` |
| 段の PR              | O2a #145・O2b #147・O2c #148・O2d #149〜#151・O2e #152〜#153・O2f（この記録を足した PR）。統合ブランチ `feat/cross-citations-o2`                                                                               |
| 実施日               | 2026-12-04                                                                                                                                                                                                     |
| 宣言する能力         | Data の artifact・view・row・column（表示の画像 `oep/image-png@1`）と cell（値 `oep/quantity@1`）。Slide は画像の object と値の text object、Document は図のブロックと本文中の値                               |
| 非対応（明示で断る） | 共同編集（Authority）・proposal での引用の変更・文書からスライドへの変換での引用・テンプレートへの引用の持ち込み・移植用の package（O4）・計算の入力としての `value`（O3）                                     |
| U3                   | 案 A：Data の列に任意の `unit`（表の schema 4）                                                                                                                                                                |

## 環境

| 項目        | 値                                                                                                    |
| ----------- | ----------------------------------------------------------------------------------------------------- |
| OS / Node   | Linux（クラウドのコンテナ）/ Node 22.23.5 / npm 10.9.9                                                |
| Browser     | Playwright 1.63.0 Chromium。`default` の suite の `desktop`（Desktop Chrome）と `mobile`（iPhone 13） |
| Host        | Playground の開発サーバー（local Host、追加のサーバー無し）                                           |
| Native IME  | NOT RUN（引用の挿入は選択の UI だけで、文字入力を使わない）                                           |
| 外部 reader | NOT RUN（DOCX・PDF は単体の試験で出力の中身を確かめた。Word などでは開いていない）                    |

## 実行記録（O2f の head）

CI は止まっているので、手元で実行した。PR ごとの方針（関連する単体の試験と、関連する e2e だけ）に従い、全体の回帰は夜間と配備のゲートに任せる。

| 対象                                                                                                                              | 件数                   | 結果                      |
| --------------------------------------------------------------------------------------------------------------------------------- | ---------------------- | ------------------------- |
| 単体：`artifact-references`・`document`・`slide`・`collaboration-office`・`extension-runtime`・`templates`・`apps/playground/src` | 220 files・1,843 tests | PASS（1 件は元から skip） |
| e2e：`cross-citations-playground.spec.ts`（desktop）                                                                              | 2                      | PASS                      |
| e2e：`cross-citations-playground-mobile.spec.ts`（mobile）                                                                        | 2                      | PASS                      |
| e2e：O1 の `artifact-references-*`（O2e-2 で実行）                                                                                | 168                    | 166 PASS・2 FAIL（下記）  |

O2e-2 で見つけた e2e の失敗 2 件（`artifact-references-review` の「slide Export SVG rejects a capture from a replaced resolver」と「slide refuses duplication without changing content or Undo」）は、main（35f9b24）でも同じに失敗する。O2 の変更によるものではない。

## 条件ごとの判定

| ID                        | 結果 | 証拠                                                                                                                                                                                                                                                                                                        | 未確認の範囲          |
| ------------------------- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| C4 6.6 の操作             | PASS | `citation-adapters.test.ts`（C4・名前の無い変更を断る・移動で新しい handle）、`slide/citations.test.ts`、`document/citations.test.ts`、`local-host.test.ts`（発行の失敗で何も残らない）                                                                                                                     | —                     |
| C6 compareTargets         | PASS | `citation-adapters.test.ts`（C6）、`citation-source.test.ts`（安定 ID だけで比べる）                                                                                                                                                                                                                        | —                     |
| C7 handle だけ            | PASS | 単体：各引用先の「holding only the ref」、`playground-citations.test.ts`（preflight）。e2e：保存した native の JSON に `{ schemaVersion, citationId, handle }` だけがあり、画像の bytes も値も無い（desktop・mobile）                                                                                       | —                     |
| C8 互換                   | PASS | `document/citation-compat.test.ts`（schema 1・2 と `liveSnapshots`：一覧・投影・出力で bytes と hash が変わらず、ふつうの編集で schema が上がらない）、`slide/citation-compat.test.ts`（schema 1〜3）、`citation-addons.test.ts`（`references@0-draft`）、`structured-data/items.test.ts`                   | —                     |
| C9 再現                   | PASS | `local-host.test.ts`（再起動の後も同じ digest）、`indexeddb-store.test.ts`。e2e：Document で再読込の後も同じ値と画像を描く                                                                                                                                                                                  | 別の端末への移植は O4 |
| C11（UI・出力）           | PASS | 解決できない値は空欄の印で描き、ゼロや古い値を出さない：`slide/citation-capture.test.ts`・`document/citation-capture.test.ts`。出力は一つでも解決できなければ止まる                                                                                                                                         | 計算の入力（O3）      |
| C12 保持・欠け            | PASS | `local-host.test.ts`（保存版が持つ handle を残す・欠けは unavailable・候補の後始末）、`playground-citations.test.ts`（投影器が読めなくても保持した引用を解決）                                                                                                                                              | —                     |
| C13（UI・出力）           | PASS | 共同編集：`citation-admission.test.ts`・`citation-shared-guard.test.ts`。proposal：`local-proposal-citations.test.ts`（引用の削除・追加・handle の差し替え・移動を断り、引用の周りの編集は通す）。文書→スライド：`from-document.test.ts`。出力：e2e の HTML 出力が解決した値と画像を描き、handle を含まない | —                     |
| 引き継ぎ 1 placement      | PASS | `citation-adapters.test.ts`（carried-over check 1）                                                                                                                                                                                                                                                         | —                     |
| 引き継ぎ 2 版の固定       | PASS | `local-host.test.ts`（編集の世代が変わると断る・stale）、`playground-citations.test.ts`（発行中の変更で handle を捨てる）、`view-export-citations.test.ts`（出力の途中の通知で止まる）                                                                                                                      | —                     |
| 引き継ぎ 3 PNG の復号     | PASS | `slide/citation-capture.test.ts`・`document/citation-capture.test.ts`（復号できない画像で出力を止め、表示は空欄の印）                                                                                                                                                                                       | —                     |
| 引き継ぎ 4 handle の不変  | PASS | `local-host.test.ts`（同じ操作の再送は同じ handle・再起動の後の確定と保持）、`playground-citations.test.ts`（preflight）                                                                                                                                                                                    | —                     |
| 引き継ぎ 5 上限と purpose | PASS | `local-host.test.ts`（封筒が許さない purpose を断る）、`citation-source.test.ts`（画像の上限を超えたら切らずに断る）                                                                                                                                                                                        | —                     |

## O2f で直したこと

- proposal の経路：成果物の引用（ID・handle・置き場所）を変える提案を、確認と適用の両方で断る。引用をそのまま残す周りの編集は通す。
- 文書からスライドへの変換：表示されるブロックに成果物の引用があれば、場所を示して断る（handle を写すと使い回しになり、捨てると値が黙って消えるため）。隠したブロックは変換しないので対象外。
- `from-document.test.ts` の既存の試験が、Document の schema 3 を「不正な版」の例に使っていた（O2e-1 で schema 3 が有効になって失敗していた）。不正な版の例を 99 に変えた。
