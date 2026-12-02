# 事業収支シミュレーション Editor 設計

| 項目       | 提案                                                                                                                                                                                                      |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 対象       | [OEP #118](https://github.com/ryo0221/open-editor-platform/issues/118)                                                                                                                                    |
| 版・状態   | v0.1・2026-12-02・設計レビュー                                                                                                                                                                            |
| kind・所有 | `business-finance`、`business-finance-core` / `business-finance`（仮名）。実装担当・受入担当は未定                                                                                                        |
| 関連       | [業務プロセス Editor #117](https://github.com/ryo0221/open-editor-platform/issues/117)、[設計テンプレート](editor-proposal-template.md)、[今回の検証記録](verification/business-finance-editor/README.md) |

## 1. 利用者・成功条件

事業企画、営業責任者、経営・プロジェクト責任者が、事業構想を前提と計算式に分解し、収益性・資金繰りを比べて判断する。最初の 5 分の目標は、サンプルの月額単価を変え、利益と資金残高の変化を見て、その理由を開けること。Playground のサンプルは接続不要。AI Host では許可された事業計画書・販売計画を一つ渡し、数値の根拠、資料にない前提と式を差分で確認してから同じ画面を使う。

代表操作は、①売上を単価×契約数へ分解し、人件費・広告費・初期投資の期間と入出金時期を指定、②基準・楽観・悲観を直接比較し、売上数量の感度を見る、③採用した計画と比較図を説明資料・実行計画に参照させる。拒否／保留例は、循環する式、出典の失効した前提、古いモデルに対する AI 提案。管理会計・事業計画に範囲を設定し、法定会計・税務・自動書き戻しは対象外。

## 2. 調査とモデルの選択

OEP main の [調査基準 d02cef4](https://github.com/ryo0221/open-editor-platform/tree/d02cef444a9cd89a04e701954c95520a66206039)、OWD main の [調査基準 0a8049b](https://github.com/ryo0221/open-workflow-definitions/tree/0a8049ba2f2e9cd6dc8b6b0b6159e2c2b1e56d79) の文書・コード・試験を静的に確認した。

| 資産                       | 確認と判断                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Structured Data／FMEA      | Grid・Form・Chart、保存 view、安定 row/column、CSV・headless・shared Data codec。FMEA の `items@1-draft` は役割や引用欄の先例。cell evaluator は行内で memoize、循環・不明な参照を診断する。費目×期間の保存、日程付き入出金、価値に応じた集計、月をまたぐ式の基盤とは別。ビュー投影、CSV 防御、Data の表・図出版を再利用し、既存 evaluator は維持する。[Graph/Data 契約](structured-graph-contract.md)・[Data アダプタ](reuse-data-adapter.md)・[数式/CSV テスト](../packages/structured-data/src/formula-csv-safety.test.ts) |
| Analysis／Estimate         | Analysis は保存 Data から table recipe、パラメータ、シナリオ/run、Worker、再計算 preflight。Estimate は固定数量・費目・演算・Data への明示出版の先例。モデルの時系列残高や取引タイミングは固有。数値と検証を再利用し、既存 notebook の演算 recipe や Estimate の形式へ財務ルールを足さない。[Analysis](analysis-notebook/design.md)・[Estimate](design-estimation/design.md)・[境界テスト](../packages/analysis-core/src/boundaries.test.ts)                                                                                  |
| Structured Graph／工程定義 | 依存図・選択・診断の投影部品。初期は式の依存リストから始め、将来の図は read-only 投影。計画の実行は人が選んだ前提・判断と達成条件を Host で工程定義に引き渡す。[工程定義 Editor](workflow-definition-editor-design.md)                                                                                                                                                                                                                                                                                                        |
| 保存・AI・引用             | `EditorSession`、`EditorHostAdapter.preflight`、`ProposalReads`、Host 権限・選択的 Undo。固定の値・図は `references@0-draft`、意味のある項目の対応・選択証跡は `ItemReferenceHost`。既存の値投影は有限 JS number、引用閉包は深さ 1。計算の十進入力や完全な間接閉包をそのまま受け取る型ではない。[Host](host-integration.md)・[引用](artifact-references.md)・[共有](collaboration-contract.md)・[引用試験](../tests/e2e/artifact-references-live.spec.ts)                                                                     |
| Playground                 | Analysis/Estimate/Data と同じ kind 登録、ローカル保存・独立埋め込みの手順。サンプルを Host API や追加サーバーに依存させない。[開発ガイド](developer-guide.md)                                                                                                                                                                                                                                                                                                                                                                 |

Structured Data テンプレート案は表の立ち上げが速い一方、セル位置に業務意味が結び付き、複数月への遅延や整合検査が汎用 Data に波及する。Analysis 内機能案は run 管理を共有しやすい一方、初回 UI と、残高・キャッシュ計上ルールの変更が既存 recipe に波及する。**専用 kind と管理会計モデル**を推奨する。kind/Host 登録の費用を受け入れ、Analysis/Estimate のパターンを再利用する。計算済み表を Data に明示出版できるが、収支の値・式・シナリオはこの domain が所有する。

## 3. Native モデルと検証

```text
FinanceContent v1
  modelId, title, calendar { startMonth, months, fiscalStartMonth },
  money { currency, minorScale, divideScale, rounding },
  accounts[], drivers[], formulas[], timing[], scenarios[], sourceBindings[],
  publishedRuns[], retiredIds[]
  driver = { id, label, kind: constant | monthly, dimension, inputByPeriod, range?, evidence? }
  input = { state: unknown | estimated | observed | confirmed, decimal?, sourceBindingId?, note? }
  formula = { id, outputSeriesId, expr: FinanceExpr, evidence? }
  account = { id, category, formulaOrDriverId, aggregation: flow | closing | derived }
  timing = { accountId, direction: in | out, offsetMonths, openingSchedule? }
  scenario = { id, label, overrides[driverId, monthOrConstant], rationale? }
  publishedRun = { runId, basisHash, engineVersion, scenarioIds, values, resultHash }
```

ID は文書内で一意かつ再利用禁止、式に ID を埋めて行移動・表示名変更から独立させる。基準シナリオは空の override。派生シナリオは基準から入力ごとに上書きし、シナリオの多段継承を持たない。override 無しは基準値、明示 unknown は unknown。値と根拠は同じ編集で更新し、手入力への切替は pin を外すことを示す。入力削除は式／タイミング／override の依存を事前表示し、一括差替えか拒否。保存 view は期間・比較対象等の明示設定のみ。スライダーの途中値・選択・表示ページは private。

calendar の内部粒度は暦月（`YYYY-MM`）。四半期・年は期首に沿った projection。売上・費用・CF は月を合計、資金残高は各集計窓の最終月、率は集計分子÷分母。部分期間はラベルに示す。単一通貨（明示 ISO 4217 コード・minor scale 0–4）。数量、件、人月、時間、比率、通貨、通貨/数量等を型検査。通貨変更には値の明示移行を求め、名目変更や暗黙 FX は許さない。内部は正規化十進文字列、演算は既存 BigInt decimal。除算は初期既定 scale 8・half-even（モデルに固定）。月次の認識額・入出金は account の計上境界で minor scale に量子化し、同じ丸め後の値を合計する。表示桁を変えても保存値は変えない。数量の損益分岐は整数商品の場合だけ ceil を選ぶ。

JSON 2 MiB、36 月、200 series、8 シナリオ、20 点/感度分析、式深さ 16・256 node、文字列 16 KiB、展開ノード 57,600 までを安全上限案とする。評価前に bounded plain JSON と型、キー、単位、式の参照、時系列範囲、ID、保存結果を検査。上限超過、構造エラーや未対応 schema の import は適用せず元ファイルを保つ。空モデル・抜けた前提・式のエラーは draft ではパス付き診断、関連値の出版は拒否。既知旧 schema は読み替えまたは明示移行した新規 draft で扱い、保存済み bytes/hash は維持する。CSV は列・単位・期間をマッピングしてプレビュー。任意セル式は文字列として扱い、入力に解釈しない。

## 4. 計算規則とエンジン

- **式**。UI の式ビルダーと名前補完が ID 付き AST を生成する。Finance の葉は同月参照・固定の過去月参照（初版は 1–12 月前）と型付きリテラル。前期参照は初期値または明示的な期首系列が必要。演算は既存 scalar の四則・比較・条件・明示丸めを、型付きの委譲で使用。現在の `ScalarEnvironment`/単位規則に月の意味と財務上の次元が揃うかは実装 spike で検証し、足りない単位・型は互換な狭い辞書拡張、期間参照と順序は Finance で所有する。書式・任意関数・外部 URL・JS/SQL・時刻・乱数・ユーザー定義コードを AST に入れない。
- **依存**。各シナリオの (seriesId, month) を DAG に展開し、同月 SCC と自己参照にパス付き診断、過去月は先行月へ。各式は同一計算で一度評価し、同順位は安定 ID 順、汚れた下流だけ再計算できる。互換性のため分岐する式の依存も静的に収集し、循環は条件値に関わらず拒否。計算用の安定列と表で表示する順序を分離する。
- **状態**。unknown・未入力は明示ゼロに変えない。式の結果は ok／推定含む／未確定（欠損元 ID）／error（invalid formula、cycle、zero-div、overflow、型違反）。選ばれた条件分岐の値に状態を伝搬し、集計の欠落月は明示。異常値は費目別の負値・範囲を判定し、説明つき警告とドメイン違反を分ける。cash が負なら資金不足のシグナル。min/max はスライダーの UX 制約であり、実際の検証はコマンドの範囲定義で行う。
- **利益・キャッシュ**。初版は単価×販売数量の売上、変動費、月次固定費（人件費・広告含む）、営業損益、開始時資金、月次入出金と月末残高を扱う。入出金は計上月＋指定 offset、期首売掛／買掛は開始時の別スケジュール。期末外の支払／回収は未決済の内訳へ表示。設備投資は固定額または明示月の支出、営業損益に入れる場合は明示した管理会計上の費用系列（例：手入力の月別償却）を用意し二重計上を検査。残高は開始残高＋累積 CF。税率・元利金・会計科目連携の組込みは初版の外。営業黒字でも資金不足になる fixture を独立した期待値で確認する。
- **判断指標**。損益分岐点は単一商品で固定費÷（単価−単位変動費）、限界利益 ≤0 や複数商品混合は説明付き「算出不可」。ROI は期間・投資定義を明示し、（期間内の回避可能支出−追加運用費−投資）÷投資、投資ゼロなら算出不可。回収は初回投資を含む累積増分 CF が非負となる最初の月。途中で再び負になる場合は警告し、期間内未回収はゼロと表示しない。感度は他の前提を固定して 1 入力の離散 5–20 点を同一 engine で再評価し、保存シナリオと一時比較を区別。
- **再現性**。basis に正規化 model の計算領域、calendar、単位・丸め、scenario と override、採用済み source pins/selector/値、engineVersion を含める。計算時刻・caption・レイアウトを除外。同一 basis の値・順序・診断 hash を試験し、publishedRun は immutable。保存値を開いた際に `preflight` で期限内に再計算して hash 照合。旧 engine が無いときは「未検証の過去結果」とし、正式な再出版は対応 engine またはユーザーが選んだ再計算後。AI はモデル・出典・説明の提案を行い、保存する結果は engine が生成する。

| 実装案                                                   | 利点とコスト                                                                                          | 推奨                               |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ---------------------------------- |
| 既存 calculation-core の decimal／scalar＋財務の期間依存 | 既存検証・精度・Worker と揃う。期間 DAG、状態、次元の適用は追加                                       | MVP                                |
| Structured Data evaluator／Analysis recipe               | 既存の表編集または表演算がすぐ利用できる。行内／表演算を月越し残高・支払へ合わせると両モデルが複雑化  | 入出力・表示、preflight 等を再利用 |
| HyperFormula                                             | 大規模な Excel 形式や依存を使える。GPLv3/商用ライセンス、セル番地・関数集合・金額丸めの別検証が要る   | Excel 互換が主要要件になれば別評価 |
| decimal.js／math.js                                      | 前者は高精度十進の代替、後者は一般式・単位を備える。精度／scope・許可関数・実行予算を別途固定する必要 | 新規依存は MVP に入れない          |

Excel の Scenario／Data Table は前提切替と比較・感度表の操作の先例。画面では変更可能な前提と結果を見えるようにする。期間・単位・出典をキーに保つ。将来は seed/乱数アルゴリズム・分布と相関・サンプル数・分位・同時摂動を実験条件として追加する。Monte Carlo や多変数感度は独立した run で保持し、同じ deterministic evaluator を反復使用する。[Excel What-If](https://support.microsoft.com/en-us/excel/introduction-to-what-if-analysis)・[HyperFormula ライセンス](https://handsontable.com/docs/hyperformula/guide/licensing)・[decimal.js](https://github.com/MikeMcl/decimal.js)・[math.js 式の安全性](https://mathjs.org/docs/expressions/security.html)・[計算共通設計](calculation/design.md)

## 5. UI／操作と責務

```text
事業収支      [サンプルを開く] [空白] [事業計画から提案※] [版を保存]
基準 | 楽観 | 悲観 | + シナリオ       [月次 ▾] [前提] [収支] [比較]
┌ 前提 ─────────────────┬ 結果 ──────────────────┐
│ 単価    [¥5,000 ] [●──]│ 営業利益   資金残高    │
│ 契約数  [120 件] [─●─] │ 6月 ¥100,000 ¥300,000  │
│ 広告費  [資料を開く]    │ [推移] [表] [感度]      │
│ 設備投資 [支払月 ▾]     │ 選択値 → 式・依存・出典 │
└────────────────────────┴────────────────────────┘
[要確認 1件] [AI提案の前後を確認※] [比較を出版] [資料に引き継ぐ※]
※ Host が対応するとき
```

サンプルの契約数を変え、結果の利益を押すと、単価×契約数・費用と参照月が表示される。シナリオ複製時は上書きした値だけを一覧表示。スライダーに正確なテキスト入力を併設し、ドラッグ中は一時試算、pointerup／確定で一編集。明示した月次／全期間入力を切り替える。狭幅は「前提→結果→内訳」のタブ、表・グラフに同値とラベル、色以外でも赤字・未確定・差分を示す。キーボード、読み上げ、IME、エラーから元の入力欄へ戻る操作を備える。

| 構造化コマンド（案）           | 原子性／読取依存                                                       |
| ------------------------------ | ---------------------------------------------------------------------- |
| `setInput` / `setTiming`       | 値・状態・根拠・期間と依存を検査し一括変更。unknown と 0 を分ける      |
| `setFormula` / `removeSeries`  | AST 型、参照、影響対象を検証。一括差し替えまたは拒否                   |
| `forkScenario` / `setOverride` | scenario/driver/month を対象に限定し一回 Undo                          |
| `adoptSource` / `publishRun`   | 表示中の版、計算 basis、権限と hash を再検証。出版と元の Undo は別操作 |

人の UI と AI の Headless で同じ validator と prepare/apply 入口を使用。AI は許可資料から前提、式、シナリオと出典を提案し、差分は値／式／影響指標・期間を番号ではなく名前と ID で表示。適用直前に target revision、read-set、pin、権限を検査。依存の揃う変更だけ選択採用し、選択後に再計算・再 preview。金額の検証や Project 承認を AI の自然言語で代用しない。Host が保存、AI、権限、真正な操作者表示、コネクタ、共同作業、承認を持つ。業務フローからの投資判断や事業開始の成果物が承認されたら、Host が OWD の候補に役割、依存、事業計画書・試行結果と判定条件を対応付ける。OEP は Host 製品 API／OWD 実装に依存しない。

単独編集は既存 `EditorSession`。保存前に入力 flush と preflight。失敗時は draft と直前の版を保持、保存・出版 retry は同一要求の重複を除き、確定版のみを通知する。共有は後続で authority の専用 codec を追加し、actor/session 選択的 Undo を使用。同月同入力・式の依存、削除と参照追加、元の pin の同時更新は stale、別シナリオの独立値は再検証して併合。提案と引用選択を共有するのは authority の操作単位で証跡を保存できる場合。remote apply に local snapshot Undo を使わない。

## 6. データ連携と引用

1. **固定入力**。業務プロセスからは (比較ID、指標ID、期間) を selector とし、改善効果の十進値、意味（回避可能費用／稼働余力など）、単位、期間、状態、計算 basis を解決する。Data からは保存済み行／列、CSV は選択列を型に変換。exact identity は artifact/domain/version/revision/hash。値選択は権限・pin・型と期間の再検証を一つの採用コマンドにまとめる。数量・金額の理由となるマニュアル／出典は `ItemReferenceHost` の項目参照で関係を示す。項目の選択証跡を数値 pin に見立てない。
2. **上流変更**。Host の通知と影響表示は利用中の selector、指紋、計算依存を使う。比較画面で pin 済みの値、最新候補、影響する月・指標を出す。影響に合意済みの保持（理由）、新版を試算・採用、削除、権限失効と offline を区別する。承認版は固定し、採用は新しい draft と再承認へ。期間／単位の変換はユーザーが指定する。権限確認は閲覧、比較、保存、再計算、渡す資料への出力前後。禁止時はその値由来の結果も隠す。
3. **出力**。保存・検証済み比較を Document/Slide で既存固定引用として選べるようにする。MVP 検証では、依存付き Finance 全体を Slide に入れる代わりに、公開を認めた比較だけを**別の版付き結果成果物**として明示出版する。Data 表・チャートを最初の出版先とし、表の厳密な十進値は text、チャート軸は有限 number への表示用近似。出版は Estimate の出版／receipt を先例に、新しい比較表向けの adapter を実装し、Host が出版元の Finance 版・basis・selector と出版先同一性を既存依存記録に対応付ける。下流の再確認は出版先の保存版を分岐点にする。上流だけを変更した場合は「上流に要確認」を通知し、新版の比較表が出版された時点で Slide の固定引用の更新候補となる。参照の再帰、raw 資料の混入、暗黙の同時更新を避ける。MVP の Slide/Document は既存 Data の固定表／図を使用。値の直接引用 adapter は閉包なしで検証できる場合と精度許容範囲に限定し、換算不能・丸め誤差を許容できない値は表引用。別成果物の手コピーは版伝搬の代替にしない。
4. **外部接続**。MVP は手入力・CSV・許可済みの保存入力。将来は会計/ERP/購買/予算（科目・費用）、販売/CRM/市場（単価・件数・推定）、人事/勤怠（人件費・稼働）、DWH/スプレッドシート（実績・較正）を Host で正規化。source 識別、schema/型/単位/意味、取得日時、対象期間、対応 field を保持し、同一期間の実績対計画やローリング予測につなぐ。Playground の外部参照 reader が持つ list/read/watch、取消・失効の動作を先例にする。[外部参照 reader](../apps/playground/src/external-sources/reader.ts)。ライブは更新候補に使い、計算値は固定スナップショットで採用する。初版では外部接続の資格情報と接続実装を Editor に追加しない。[計算共通設計](calculation/design.md)・[参照契約](artifact-references.md)

## 7. 能力・安全性・実装順と受入

| 能力                         | 宣言予定                                                                                                                                |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Viewer／local／native JSON   | N01–N14、headless と Surface の分離、保存・復元、独立 Host。空状態と理由付き失敗画面                                                    |
| 入力・選択・提案             | C01/C03、式・値・出典、診断の選択と native Undo。コメントの共有 anchor は別段                                                           |
| 見本／形式                   | C05/C07 は同梱 whole サンプル、明示 CSV 取込・出力。可変 template/fragment、linked reuse/token、Excel の関数入出力・PPTX は入口を無効化 |
| Shared                       | C04/S01–S06 は後続。権限、codec、選択的 Undo と根拠の接続が確認済みの Host で有効化                                                     |
| React 出力／大容量／ブラウザ | C08/C09 は対象外。C10 は desktop・狭幅・キーボードを対象。native IME／実機／他 engine は試験範囲を記録                                  |

Worker は CPU／メモリ／件数を制限し cancellation、revision・basis・requestId・権限世代を開始と完了で検査。速いプレビューは 1 シナリオだけ計算し、遅い比較は debounce、結果は選択状態と照合して表示する。CSV injection、不信 AST/JSON、値の範囲外、巨大入力、出典本文の prompt injection に対処。資料と export は Host の持出ポリシーを検査し、接続資格情報を成果物に保存しない。36 月×200 series×8 シナリオと 20 点感度を workload 候補とし、正式な測定は既存保留解除後に端末、p95 予算、反復数、失敗試行の扱いを固定する。上限試験は性能認定と区別する。

| 段階             | 実装箇所案・依存                                                        | 完了条件                                                                                         |
| ---------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| F1 純粋モデル    | 新規 core と既存 calculation-core。P1 と並行                            | BF01 十進、単位、期間、未知、異常、循環、不正 AST。BF02 損益／支払ラグ／資金不足／回収           |
| F2 Surface／Host | 通常 Playground・独立 Host、ヘッドレス、Preflight、Worker               | BF03 スライダーの一手 Undo と狭幅、比較と感度。BF04 版復元・hash、AI 差分、stale・失効・遅延など |
| F3 出版と参照    | P3 と同じ typed snapshot fixture、Slide/Document、Host の依存マッピング | BF05 型未知・指標消失・権限失効・再試行、C の upstream/downstream の統合                         |
| F4 追加能力      | 実績対計画、複数通貨、確率、共有を別々に宣言                            | BF06 shared codec/precondition・選択的 Undo、追加計算の受入条件は個別定義                        |

例として、販売 100 件×¥5,000、変動費 100 件×¥1,000、固定費 ¥300,000 なら営業利益 ¥100,000、損益分岐 75 件。開始残高 ¥500,000、入金翌月、当月費用 ¥400,000 と設備投資 ¥200,000 で当月末は −¥100,000。翌月入金を二重計上せず、欠損・ゼロ除算・全数丸め境界、市場実績の期間ずれ、シナリオ切替と再読込同値を試験する。pure/Worker/Headless/desktop/mobile、Graph/Data/引用の回帰、保存往復を [受入条件](editor-acceptance.md) の適用条件とともに記録。設計 PR の実行試験・撮影・性能受入は NOT RUN。

## 8. Dogfooding と未決事項

**B 事業計画**。架空の法人向けサブスク事業の構想から AI 提案を生成し、価格・契約数・設備投資・入金ラグを修正。3 シナリオを比較し、黒字でも資金不足の月を確認。比較図と判断根拠から事業計画書・経営会議スライドを作る。選んだシナリオの変更を明示採用して更新する。デモは 90 秒、基準の更新前後と承認の工程を統合試験で別に記録する。

**C 横断**。#117 の経費精算から 50 時間/月、回避可能 ¥150,000/月、初期投資 ¥600,000 を採用。追加運用費なし、即月に削減される 12 か月モデルで ROI 200%、回収 4 か月。件数 600→480 に変更した新版で 40 時間/月、¥120,000/月、ROI 140%、回収 5 か月を試算。収支の旧版とスライドの旧引用は維持し、影響一覧で該当項目を表示。収支を比較・明示採用→新しい比較を出版→Slide を比較・採用→改善プロジェクトの候補検査と承認。欠落・権限失効・理由付き保持もテストする。動画は 2 分を目安に、数字の根拠、更新パネル、人が採用する操作を映す。資料は合成、個人情報を含めない。

| 未決事項       | 推奨と理由                                                                                                          |
| -------------- | ------------------------------------------------------------------------------------------------------------------- |
| モデルの範囲   | 月次・単一通貨から始め、四半期・年次は投影。複数通貨の FX と計画実績は会計ソースの検証後                            |
| 式の入力       | 型付き AST と限られた UI 演算。セル式互換は入力の自由度を上げるが精度・安全性・移行の費用が大きい                   |
| 出版範囲       | 固定の結果表／図を先行。source 依存の間接追跡・権限を Host の統合試験で確認し、直接の値引用は精度契約を確定して足す |
| ローカル／共有 | サンプル・単独編集・AI 差分を先に通す。共有と選択証跡は authority の検証後に宣言                                    |
