# 業務プロセス Editor P1 の検証

- 実施日 2026-12-02。基準は OEP main `5c02104a4b5cb1311c00cfcf2db100c3d903af6a`。対象はこの変更の `business-process-core` と workspace lock。
- [設計](../../business-process-editor-design.md) の P1。Windows、macOS、ブラウザでの操作と性能測定の受け入れは別段。

## 対象

純粋モデル、data-only 編集、経路に基づく集計、比較の保存用レコード。人・AI・設備の稼働分、ケース経過、通常費用、回避可能支出を別個に算出する。比較の固定値の selector は `(comparisonId, metricId, periodKey)`。この段階の期間キーは一暦月 `YYYY-MM`。過去レコードの basis は比較用に正規化した値を保持し、同じ engine で再評価する。

- BP01。schema・ID・参照・上限の検査、既存 `EditorSession` の Undo/Redo、編集の読み取り条件、比較 ID の意味変更と再利用拒否。
- BP02。ケース・期間・分母検査、AND の稼働分合計と最長枝、回避率、回避可能支出が未確定の場合の扱い。
- BP08/BP09 の一部。改名・並び順から独立した basis、JSON 往復、改ざんと不存在の対象を拒否、人・AI・設備の分離。

## 結果

| 確認                                                                      | 結果                                                                                          |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `npx vitest run packages/business-process-core packages/calculation-core` | PASS。18件                                                                                    |
| 収支 core と組み合わせた合成 fixture                                      | PASS。比較レコードを JSON 往復し、固定 selector の値から ROI と回収期間を4条件で再計算        |
| Playground／独立 Host／実機                                               | NOT RUN。P2 で Surface と通常の登録・保存を追加                                               |
| Host 版認証／認可／引用・出版経路                                         | NOT RUN。比較レコードの完全性を検査する段階。確定版の認証、アクセス制御、依存伝搬は P3 で接続 |
| CI・性能                                                                  | NOT RUN。保留中                                                                               |

経路件数は利用者が明示した重複しない割り振りを前提とする。実績ログのケース重複と網羅の検証、確率評価、容量・DES、BPMN、共有は対応能力として宣言しない。native Artifact への統合、実操作の確認と製品受入は後段で行う。

## 実装レビュー対応

対象パッケージと計算基盤の再実行は21件 PASS。変更範囲の型検査と lint も PASS。

確定版→Undo→別の意味で同じIDを再利用する負例、同じ意味の復元、0件割当経路、各案の分母・期間、旧engineと改ざんを確認。 [レビュー](https://github.com/ryo0221/open-editor-platform/pull/123#issuecomment-7350142957)

製品 Host の保存・認可と、両パッケージを同一 lock で使うリポジトリ内の合成 fixture は統合段階の受入に残す。
