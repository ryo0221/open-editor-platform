# 企業向け Editor 共通契約の検証

2026-12-02。対象は [合意候補](../../enterprise-editors-integration.md) と [合成 fixture](enterprise-fixture.json)。各実行と静的確認の範囲を記録する。

## 固定したソース

| 対象                                                                                                      | SHA・範囲                                                                                                          |
| --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| [OEP main](https://github.com/ryo0221/open-editor-platform/tree/5c02104a4b5cb1311c00cfcf2db100c3d903af6a) | `5c02104a4b5cb1311c00cfcf2db100c3d903af6a`。既存 Graph・Data・calculation-core・artifact-references・共有契約      |
| [業務プロセス設計 #120](https://github.com/ryo0221/open-editor-platform/pull/120)                         | 再レビューと最終 head `a3d7f57610b81dc51389e1d0be8e17641541734e`、merge `d441be5d25bd05e91168da0a87302ff05a345fb6` |
| [収支設計 #121](https://github.com/ryo0221/open-editor-platform/pull/121)                                 | 再レビューと最終 head `45833d3e0dd79dcfed3b7d0e6479fbf5a6d0e950`、merge `5c02104a4b5cb1311c00cfcf2db100c3d903af6a` |
| [Process P1 #123](https://github.com/ryo0221/open-editor-platform/pull/123)                               | `255006b8235d39ca9830a3f6650a993f9593918e`、Draft                                                                  |
| [Finance F1 #122](https://github.com/ryo0221/open-editor-platform/pull/122)                               | `7d2357dac4749d6e36788f0a80ee6e1445f02f4a`、Draft                                                                  |

#120、#121 ともに再レビューのマージ推奨コメントと確定版の merge commit を確認。merge commit の第2親は再レビュー時と同じ head。GitHub の正式な Approve レビュー submission は両方0件。

Host／工程の入口は [PaoBub #892](https://github.com/ryo0221/paobub/issues/892) と [OWD #32](https://github.com/ryo0221/open-workflow-definitions/issues/32) を照合。既存の引用候補・選択証跡・版への昇格・工程 checker を先例にできる。対象拡張や開示経路の統一は実装受入で確認する。

## 実行結果

| 受入・確認                                       | 結果                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 独立した算術期待値                               | PASS。Python 3 の標準 `decimal.Decimal` で5件の工数・月額・ROI・回収を計算。Dの費用内訳を合計し、比率2か月の分子／分母集計と単純平均の差も検算                                                                                                                                                                  |
| P1/F1 と calculation-core の既存試験             | PASS。4ファイル、28件。Node v24.19.0、Vitest 4.1.12、Linux。両Draft headの package source と main の artifact/core/calculation の必要48ファイルを取得し Git blob hash を照合。Node 向けの一時 alias 設定で `vitest run packages/business-process-core packages/business-finance-core packages/calculation-core` |
| 両 core を使う横断 fixture                       | PASS。上記に5件を追加した実行は5ファイル、33件。各ケースで Process 比較を JSON 往復後、同一比較・月の4指標（工数、回避可能支出、運用費、初期投資）を `readProcessMetric` で選択。月次系列を Finance の `evaluateInvestment` に渡し、独立した ROI／回収の期待値と一致                                            |
| 追加負例・実装の受入                             | NOT RUN。独立した経済イベントの二重計上、正本が要求する依存辺の欠落、receipt、全権限経路は統合実装が必要。今回のDは費用を一度渡す正例                                                                                                                                                                           |
| 全ワークスペース・Playground・ブラウザ・製品・CI | NOT RUN。固定ソースの純粋モデルに限定した試験。通常登録・保存、OWDの新しい工程、共同編集、実機、性能、統合受入は別段                                                                                                                                                                                            |

検証用 alias は `@editor-platform/artifact-core`／`editor-core`／`calculation-core` を、この組み合わせで取得した各 `src/index.ts` へ設定。正式な公開パッケージまたは全 workspace lock を検証した結果として扱わない。KPI の実装・シナリオ D の通し試験には適用しない。
