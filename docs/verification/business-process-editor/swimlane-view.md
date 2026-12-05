# スイムレーン表示の検証記録

- 実施日 2026-12-05。対象は PR #159（業務プロセス図をスイムレーン図らしくする）。基準版は OEP main `773d89d`。
- きっかけ：tokiwa-ecosystem #14 シナリオ C の動画で「3 レーンが見づらい」「業務プロセス図とわかりにくい」。

| 検証                                      | 結果                                                                                                                                                                     |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| typecheck・lint（触った 2 package）       | PASS。`npx tsc --noEmit`、`npx eslint packages/business-process packages/structured-graph`                                                                               |
| 単体                                      | PASS。`npx vitest run packages/structured-graph packages/business-process` 227 件。投影（左→右・レーン内の開始終了・行の重ね・担い手と時間）と種類の札を隠した接続の文字 |
| 関連 E2E（業務プロセス・Graph・工程定義） | 128 PASS／1 FAIL。FAIL は `structured-graph.spec.ts:100`（Open collaboratively の数）で、main `773d89d` でも同じく落ちる既知のもの                                       |
| 画面（1280・390 幅）                      | PASS（目視）。3 レーンの To-Be、As-Is、分岐と並列を足した To-Be。画像は Git に入れない                                                                                   |
| `e2e:affected` 全選択（132 spec）         | NOT RUN。structured-graph を使う spec を全部選ぶため。受入の決まり（触った package の spec と main の差）に従い、全体は夜の定期試験に任せる                              |
| 自動 CI／性能測定                         | NOT RUN。既存の運用保留を適用                                                                                                                                            |
