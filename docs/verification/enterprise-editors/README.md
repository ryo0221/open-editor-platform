# 企業向け Editor 共通契約の検証

2026-12-02。対象は [合意候補](../../enterprise-editors-integration.md) と [合成 fixture](../../../tests/fixtures/enterprise-editors.json)。各実行と静的確認の範囲を記録する。

## 固定したソース

| 対象                                                                                                      | SHA・範囲                                                                                                          |
| --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| [OEP main](https://github.com/ryo0221/open-editor-platform/tree/5c02104a4b5cb1311c00cfcf2db100c3d903af6a) | `5c02104a4b5cb1311c00cfcf2db100c3d903af6a`。既存 Graph・Data・calculation-core・artifact-references・共有契約      |
| [業務プロセス設計 #120](https://github.com/ryo0221/open-editor-platform/pull/120)                         | 再レビューと最終 head `a3d7f57610b81dc51389e1d0be8e17641541734e`、merge `d441be5d25bd05e91168da0a87302ff05a345fb6` |
| [収支設計 #121](https://github.com/ryo0221/open-editor-platform/pull/121)                                 | 再レビューと最終 head `45833d3e0dd79dcfed3b7d0e6479fbf5a6d0e950`、merge `5c02104a4b5cb1311c00cfcf2db100c3d903af6a` |
| [Process P1 #123](https://github.com/ryo0221/open-editor-platform/pull/123)                               | `d1ce3616e378d89f02bff5cf2770623383952aff`、Draft                                                                  |
| [Finance F1 #122](https://github.com/ryo0221/open-editor-platform/pull/122)                               | `be01d2c415ea92a6eecc8bf03c0a71a74577e718`、Draft                                                                  |

#120、#121 ともに再レビューのマージ推奨コメントと確定版の merge commit を確認。merge commit の第2親は再レビュー時と同じ head。GitHub の正式な Approve レビュー submission は両方0件。

Host／工程の入口は [PaoBub #892](https://github.com/ryo0221/paobub/issues/892) と [OWD #32](https://github.com/ryo0221/open-workflow-definitions/issues/32) を照合。既存の引用候補・選択証跡・版への昇格・工程 checker を先例にできる。対象拡張や開示経路の統一は実装受入で確認する。

## レビュー対応と実行結果

[共通契約のレビュー](https://github.com/ryo0221/open-editor-platform/pull/125#issuecomment-7350374026) を反映。期間をまたぐ直接採用、発行済み ID、計算 run と出版の境界を明示し、fixture を v2 に更新。

| 受入・確認                                      | 結果                                                                                                                                                        |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 独立した算術期待値                              | PASS。Python 3 の `decimal.Decimal` で工数・ROI・回収5件、開始遅延／途中変更／投資一回の3件、KPIの基準・改善後予測、実績比率、費用・回避率を検算            |
| P1/F1 と calculation-core の既存試験            | PASS。4ファイル、35件。最新実装Draftの固定ソースを取得し、Git blob hashを照合。Node v24.19.0、Vitest 4.1.12、Linux                                          |
| 両 core を使う横断 fixture                      | PASS。保存版から固定比較を読む5件と月次予測の算術3件。単位、観測・推定、basis、別月の直接取得拒否と Finance の ROI／回収を確認。 [試験と手順](reproduce.md) |
| 型付きbinding、予測変換、権限・出版と依存完全性 | NOT RUN。追加負例をfixtureに記録済み。既存coreに月次配列を渡す検算と、将来の業務契約の検証を区別する                                                        |
| 通常 Host・ブラウザ・製品・CI                   | NOT RUN。通常保存、OWDとの接続、共同編集、性能、シナリオの通し受入は引き続き必要                                                                            |

初回Draftの試験結果33件は初回headの記録に適用。40件は上表の修正版headの組み合わせで再検証した結果。

後続の再実行では同じ固定 head を一時の OEP workspace に配置し、両 core の登録を含む `package-lock.json` を再生成した。npm 11.9.0 で生成した lock の SHA-256 は `7d2dbdbc1f5b8e0c71cf3330c942a290fc61d37014803eb7be1a262d2816b07c`。`npm ci` と [記録した試験手順](reproduce.md) で **5ファイル・43件 PASS**。内訳は両 core と計算基盤35件、保存版からの固定比較5件、効果開始の遅延・途中月の件数変更・投資一回の算術3件。確認した workspace lock は対象を組み合わせた一時検証用で、採用後の main は通常の lock 再生成・試験を実施する。
