# KPIツリー Editor K1 の検証

[設計 #126](../../kpi-tree-editor-design.md) の K1。基準 OEP main `2c96b349bab788ce75f72ef13c6b3b2d68f083f8`。関連 Issue [#124](https://github.com/ryo0221/open-editor-platform/issues/124)。

## 実装と受入範囲

- `@editor-platform/kpi-tree-core` は schema 1 の content、厳密な JSON 検査、純粋計算、型付きデータ編集の package。既存の artifact-core、editor-core、calculation-core の公開入口を使用。
- 指標・不変の定義・期間・母集団と区画・現場値・仮説・施策を保持。表示の DAG は式・集計の DAG と個別に検証。仮説の閉路を保存でき、数値の再計算には影響しない。
- 比率と加重平均は構成値から各月と期間を計算する。区画をまとめる場合は leaf の重複と欠落を拒否。同一定義または対象となる定義の全組に直接対応がある場合に限って範囲を集計。対応の推移性は仮定しない。改訂後の値を揃える再計算手順は後続。
- 目標は算式付きの指標にも月次の直接値を設定可能。比率・加重平均の期間目標は計算根拠が必要。予測のシナリオ上書きは実績・目標に影響しない。未入力とゼロ、診断、推定を区別する。
- 編集 batch は全体を検査して適用する。既存 EditorSession で Undo/Redo と stale 拒否を確認。保存・復元を担当する Host には `assertKpiHistory` を提供。確定済み版を渡して、Undo を経由した別意味の ID 発行を拒否できる。データの認可と公開は後続。
- K2 は Surface、K3 は native 登録・run の永続化／hash・正式出版・提案・型付き引用、K4 は共有・製品統合を担当する。K1 の data-only edit は content 全体を read-set とし、共有時の競合範囲は K4 で別途検証する。

## 確認結果

| 対象                                               | 結果                                                                                                                                                                               |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| K1 の単体試験                                      | PASS。10件。表示／式／因果、期間、単位・意味・十進、比率と加重平均、区画、直接の定義互換、欠損／ゼロ、予測・目標、編集・旧版を確認                                                 |
| 計算基盤・両 Editor の回帰と横断 fixture           | PASS。K1 を含む55件、6ファイル。main の両 core と共通 fixture を対象に、固定ソースとローカル alias を使う検証環境で Node 24.19.0、Vitest 4.1.12                                    |
| 型検査・lint・書式                                 | PASS。K1 と参照する型の TypeScript、K1 の ESLint と Prettier                                                                                                                       |
| workspace lock・依存境界                           | PASS。基準 lock の既存 entries を保持。lock から再構成した workspace manifests と実際の K1 manifest で npm 11.9.0 の offline lock 更新が同一結果。領域検査も同じ manifests で PASS |
| ファイルポリシー                                   | PASS。変更対象をリポジトリのポリシー helper と1 MB上限で確認。通常コマンドの子プロセス起動は環境で EPERM                                                                           |
| 全 workspace の build／tooling／CI、実機・UI・Host | NOT RUN。純粋モデルの変更を対象に検証。Playground 登録、共同編集、権限、性能、統合受入は後段                                                                                       |

テストは `vitest run packages/kpi-tree-core`。K1 の実績・予測・目標の数値は [横断 fixture](../enterprise-editors/enterprise-fixture.json) の独立期待値と比較する。
