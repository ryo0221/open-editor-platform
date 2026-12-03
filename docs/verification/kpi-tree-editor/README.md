# KPIツリー Editor 設計の確認記録

2026-12-02。対象は [v0.2 設計](../../kpi-tree-editor-design.md)、[OEP #124](https://github.com/ryo0221/open-editor-platform/issues/124)。提案段階。

## 静的確認

- [OEP main `5c02104`](https://github.com/ryo0221/open-editor-platform/tree/5c02104a4b5cb1311c00cfcf2db100c3d903af6a) の開発手順・受入条件・公開 API、Structured Graph の external adapter、Data の投影、十進・単位・SourcePin、固定引用の形式と上限を確認。既存の SourcePin の対応 domain は Data/CAD/BIM で、KPI 数値の resolver は追加設計。
- [A/B の共通契約 #125](https://github.com/ryo0221/open-editor-platform/pull/125) の固定版・意味・期間・依存と比較。同 Draft PR の独立期待値で、期間の売上・利益から比率6.2%、単純平均なら6.5%を検算。A/B の core 試験結果は同 PR の検証記録に記載。
- 既存製品・OSS・研究は、設計書に記載した各一次資料の公式文書または本文を参照。表示探索、集計意味、来歴と因果の要件に適用。
- Markdown の Prettier、相対リンクの実在（新規文書または固定 main の既存ファイル）、公開PRの変更範囲を確認。

## レビュー対応

- [#126のレビュー](https://github.com/ryo0221/open-editor-platform/pull/126#issuecomment-7350375191) を反映。immutableな定義表、異なる定義の集計・比較、再計算と発行済みID、母集団と区画の排他・完全性、正式出版の判定を記載。
- [#125の同じ fixture](https://github.com/ryo0221/open-editor-platform/pull/125) で6月の基準予測5%→9%、7月の基準予測3%→9%を独立検算。7月実績8%と目標10%は別系列。未確認と回避率0%の期待値を追加した。

## ローカル実装

通常Playgroundでの操作、固定Data出版、受け入れの再現条件は[ローカル受け入れ記録](playground-acceptance.md)に記載する。

## 動作確認

| 対象                                                        | 結果                                                 |
| ----------------------------------------------------------- | ---------------------------------------------------- |
| KPI モデル、式、型／期間検証、保存、replay                  | NOT RUN。設計承認後の K1/K3                          |
| UI・狭幅・キーボード・IME・5分の初回体験                    | NOT RUN。K2 以降、通常 Playground と独立 Host で測定 |
| AI 提案・差分、受入操作、失効・権限、共同編集、実機         | NOT RUN。K3/K4 で接続 Host を含めて確認              |
| A/B/C から D への連結、OWD 工程の承認と適用、宣伝素材の撮影 | NOT RUN。固定した製品版で統合後                      |
| 注釈、汎用テンプレート公開、Office/React 直接出力           | N/A。初版対象外であり入口を設けない設計              |
| 性能、Actions                                               | NOT RUN。保留中。別途許可・固定条件を要する          |

横断受入では OEP／Host／OWD の SHA、OEP パッケージ版と hash、工程定義版、fixture 版、権限・接続設定、実行者・証拠識別子、未実施を記録する。合成データ以外の資料や権限情報を動画・公開記録に含めない。
