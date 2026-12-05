# 収支・スライドの見た目の検証記録

- 実施日 2026-12-05。対象は「収支とスライドの見た目を整える」PR。基準版は OEP main `773d89d`。
- きっかけ：tokiwa-ecosystem #14 シナリオ C の動画で、桁区切りの無い金額、グラフの無い月次結果、スライドの内部 ID・英語の設定欄・切れる引用表。

| 検証                              | 結果                                                                                                                                                                                                                       |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| typecheck・lint（触った package） | PASS。`npx tsc --noEmit`、`npx eslint` を business-finance・business-process・slide・canvas-ui・artifact-references と変えた spec に                                                                                       |
| 単体                              | PASS。`npx vitest run packages/slide packages/artifact-references packages/canvas-ui` 334 件（4 skip）、business-process 19 件                                                                                             |
| 関連 E2E                          | 186 PASS／2 FAIL。業務プロセス・収支（desktop・mobile）、引用（live・review・通常）、横断引用（desktop・mobile）、スライドの動き。FAIL は `artifact-references-review` の slide の 2 件で、main `773d89d` でも同じく落ちる |
| 画面（1280 幅）                   | PASS（目視）。収支の月次グラフと桁区切り                                                                                                                                                                                   |
| `e2e:affected` 全選択・自動 CI    | NOT RUN。触った共通 package を使う spec が多数。受入の決まり（触った package の spec と main の差）に従う                                                                                                                  |
