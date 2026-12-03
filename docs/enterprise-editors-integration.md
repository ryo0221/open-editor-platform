# 企業向け Editor の固定数値契約・実装準備

この文書は [横断 #14](https://github.com/ryo0221/tokiwa-ecosystem/issues/14) の合意候補。A/B のマージ済み設計を基準に具体化する。横断受入責任者は既に指定された @ryo0221。このレビューでは意味契約と fixture の採用を判断する。公開型の確定と製品統合は各実装段で受け入れる。KPI の設計承認は A/B/C の開始条件に含めない。

## 固定した入力と結果の契約

```text
TypedNumberBinding {
  bindingId, destinationFieldId
  pin: { domain, artifactId, versionId, revision, contentHash }
  selector: Process(comparisonId, metricId, periodKey)
          | Finance(runId, metricId, periodKey, scenarioId?)
          | Kpi(runId, metricId, periodKey, series, scenarioId?, coverageKey)
          | Data(tableId, rowId, fieldId)
  period: { calendarId, timezone, grain, startInclusive, endExclusive }
  meaning: { metricSemanticsId, sign, populationKey?, denominatorKey?, costBasis? }
  unit
  datum: known(decimal, quality) | missing(reason)
  basis: { inputSnapshotHash, basisHash, engineVersion, resultHash }
}
```

- 上記は契約の役割を示す。実 wire 名、validator と package の置き場は両 core の型を見てレビュー。既存 `artifact-references` の有限 number と型付き十進値はそれぞれの契約で扱う。Data の実フィールド識別子は既存 adapter にマップし、計算のない観測は保存版・型付き読取規則に基づく basis を付ける。
- Process の比較が指標の正本。比較IDは案の組・比較方式・ケース集合定義、指標IDは意味・単位・符号に固定。改名で維持、互換性のない変更や複製で新規 ID。source の periodKey は各 source で解決し、採用時に宛先の calendar・区間・粒度・分母と照合。一暦月 `YYYY-MM` を現在の drafts と互換に扱い、将来別暦を区別できるようにする。表示ラベル、現在の最新 draft、時刻表示から同一性を推定しない。
- 選択時と採用時に確定版・hash・selector・decimal・単位・意味・期間・状態・適用条件を照合。binding は採用先の原子的変更と一体にする。未知・失効・範囲外・不一致はいずれも計算値に変換しない。証拠の項目引用は `ItemReferenceHost` 等でリンクし、数値型へ別に採用する。
- basis は AST、使用入力と出典 pin、対象期間とケース集合、シナリオ／比較条件、費目の内訳、丸めと評価規則を決定論的に正規化したもの。正規化規則の版、snapshot hash、engine 版を basis に含め、値・状態・診断を含む正準結果の hash を照合する。実行時刻、表示名、配置を除く。過去の engine/snapshot の欠落、hash 不一致、アクセスできない版を異なる診断にする。保存済み bytes と旧承認を保持し、新しい版にのみ再評価を適用する。

### 保存版をまたぐ selector と出版可否

Process の比較・指標、Finance の指標・run、KPI の指標・定義・run は、初回確定時に成果物・ID と意味の正準指紋を保存する。Host の確定版履歴または履歴外の発行記録を、通常保存・復元・出版の authority で原子的に照合。Undo、枝の作成、削除、再読込でも発行済みの意味を維持する。別の意味での再発行は新規 ID。過去版の復元は同じ ID と意味に限る。記録が取得不能なら新規確定を保留。#123 の保存済み履歴を受け取るモデル検査を先例とする。受入は確定→Undo→別意味で同じ ID の拒否、同じ意味の旧版の復元、同時確定競合。

検証済みの計算 run と正式出版の適格性を別に検査する。診断付き run も draft／履歴へ保存できる。正式出版には、選択した指標・期間・系列・範囲の依存閉包を再評価し、unknown/error を拒否する。推定は明示許可を受けた対象だけ、quality・許可範囲と出典を添えて出版。#122 の月・指標別の計算上の出版検査を再利用候補とし、権限と receipt の検査も通す。旧 engine は宣言を含む hash と入力の整合を先に検査し、整合する履歴に限って「再評価不可」として保存する。その履歴の新規出版と数値採用は保留。欠損・改ざんは別診断で拒否する。

公開実装の受入では、`schemaVersion`、正準化版、旧版との互換規則、未知 selector の拒否、登録済み metric semantics、宛先欄の期待型、採用条件と validator の所有先を明示する。値を持たない missing は診断として保存できる。数値 binding への採用は known に限る。

### 固定値から月次予測への変換

同月・同粒度の採用ルールは維持する。6月の Process pin を観測／標準化の基準値として保存し、7月への直接 binding は期間不一致で拒否する。予測は別の型付き変換操作を使い、変換先を `forecast` に限定。人が規則と適用期間を確認して保存する。出力は月ごとに自身の periodKey と予測 quality を持ち、実績 slot への採用は拒否する。

- 変換 basis は元の pin／selector／basis、確認した意味・単位・状態・ケース集合、calendar、対象区間、効果と運用費それぞれの開始月、月別計画と override、投資の個別支払月、変換規則・丸め・engine の版を保持する。
- 規則は明示した月額の継続、または月ごとの件数・回避率・単価を使う再計算。回避可能額は `件数 × 1件当たり削減分 ÷ 60 × 回避可能な人時単価 × 回避率` で求める。推定入力のまま扱い、未確認の適用条件は missing とする。既知の回避率0%でも人の余力は求められる。運用費は別系列で開始月から計上し、一回限りの投資はイベント ID ごとに指定支払月の月初に一度だけ決済する。
- C/D の予測は2026-06から2027-06まで（終了月を含まない）。6月を期首として投資を支払う。遅延例は7月から効果を計上し、ROI 175%・期首から5か月目に回収。変更例は9月以降を480件に変え、ROI 155%・5か月目。結果には回収月の基準を記録する。一回投資の反復、7月の実績への転用、暗黙の6月→7月採用は拒否する。

### 工数・費用・投資

人・AI・設備の稼働時間と case 経過時間、帳簿上の費用、回避できる支出、追加運用支出、初期投資を分離する。標準化比較は同月・同一件数・同ケース集合・同分母。人の余力×単価×回避率を支出見込みに使うには適用条件・対象期間と回避率が必要。実績差は別の意味で出版する。

収支へ渡す gross 回避可能支出には追加費用・初期投資を織り込まない。MVP の増分は **gross 回避可能支出 − 追加運用支出**。運用費と初期投資の各経済イベントに安定した内訳 ID を付け、採用元の binding と Finance の費目を対応付ける。手入力は同一元データまたは同一支出を指す経済イベント ID に対応させ、独立した計上とするには内訳と根拠を明示。計上キーは比較／シナリオ、認識または決済の種別、期間、イベント ID。集約額を入れるなら構成 ID の内訳も保存し、重なる費目を拒否する。根拠不足で構成の非重複を確認できない場合は確定出版を保留。設備投資の決済と償却の損益は各 ledger で一度ずつ。ROI は cash view を用い償却を再控除しない。D の内訳は AI 10,000円、設備稼働 8,000円、追加運用 12,000円で計30,000円/月。追加運用合計と部分費目の同時採用を失敗させる。

## 出版と依存の完全性

- 確定 run を選択した Data の保存版へ出版。receipt は出版要求ID、元の exact identity、basis/resultHash・selector（複数なら正準順）、宛先 exact identity、依存ポリシーの版と照合可能な記録を持つ。同じ要求ID・入力 digest の再送は同じ版／receipt、内容が異なる再送は拒否。元の権限世代と保存前の対象版を確認し、宛先・receipt・既存索引を一貫した状態へ確定。git と DB の境界は pending／reconcile にし、失敗・再起動・途中再送でも未完了の結果を公開しない。
- **正本から要求辺を復元する。** 各確定版の canonical binding、固定引用、依存付き出版の source manifest／receipt schema から当該用途の要求辺を列挙。宛先欄・pin 両端、selector、範囲・期間、fingerprint、receipt を照合し、必要な全ての辺が既存索引に対応することを正本側から検査する。索引の列挙結果のみで完全とみなさない。読取側では管理単位の正本との完全性、および索引が指す各上流版を再帰的に検査。未登録・余分な矛盾辺・receipt 欠落・hash 不整合・循環・上限超過・不明値は fail closed。走査順は canonical で、引用の保持深さ1を維持する。再索引は正本から再構築し、確定前に検査。
- UI（タイトル・根拠・グラフ含む）、直接 API、AI（プロンプト・応答・追跡情報）、検索（件数・snippet）、キャッシュ、CSV/native／印刷／export に同じ権限境界を適用。要求開始と公開の直前（stream の各開示、採用、保存、出力）に権限世代を照合し、失効で表示・cache・保留応答を無効化。offline・権限不明・失効中は遮断。手元に既に出たデータは遠隔失効の対象外。MVP 接続 Host の管理外ファイルへの持ち出しは拒否。
- 表は参照1件100行×30列、source 2 MiB、閉包4 MiB、capture 64件を上限とする。明示選択／分割と上限拒否。Decimal は text、チャートの有限 number は表示用。独立開示型出版は権限を持つ責任者が版・範囲・読者・ポリシーを別途承認する拡張案。
- 上流更新は影響・差分を表示。採用／理由付き保持は人が判断する。既存の OWD 工程適用の承認は役割・成果物・達成条件・plan digest と結ぶ。セキュリティ遮断と旧版／承認の履歴保持は両立させる。

## 作業単位・共有範囲

| 単位              | 所有範囲・現状／依存                                                                                                                    | 受入                                                                                                                              |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| A P1              | OEP `business-process-core`、[Draft #123](https://github.com/ryo0221/open-editor-platform/pull/123)。B F1 と独立                        | ID、比較の同一性、明示経路・AND、欠損／異なる分母、過去比較再現、data-only Undo                                                   |
| A P2              | 専用 Surface、Graph adapter、図・表・比較。P1 コマンドを固定して進める                                                                  | 図⇄表・Undo・保存往復・狭幅、AI 操作の同型と古い提案の拒否                                                                        |
| A P3              | 固定比較選択、数値 binding、改善候補。共通契約、C の版・権限との接続                                                                    | 改名・削除・周期不一致・再送・旧版 pin、C の全数値と出典                                                                          |
| B F1              | OEP `business-finance-core`、[Draft #122](https://github.com/ryo0221/open-editor-platform/pull/122)。A P1 と独立                        | 月次、損益と cash、ROI・回収・感度、旧 run 再現、循環・入金遅れ・欠損                                                             |
| B F2              | 専用 Surface、シナリオ・感度・Worker・preflight。F1 コマンドに依存                                                                      | 前提操作と入力差分、Undo、取消・遅延・狭幅、通常保存、独立 Host                                                                   |
| B F3              | A P3 と同じ外部契約。型付き取込、run の Data 出版                                                                                       | 独立期待値、費目重複・receipt／権限／境界サイズ・文字列精度                                                                       |
| C1 Host 登録・AI  | PaoBub の package 登録と Project binding、限定資料選択・構造化提案。型の adapter と模擬値で準備可能。最終登録は OEP 公開版・hash を pin | 合成サンプルから新規作成、許可スコープ、revision/actor 再照合、通常の編集・保存・提案採用                                         |
| C2 Host 版・認可  | PaoBub の保存版候補、索引・receipt・権限境界、影響・採用／承認。C1 とファイルを分け、統合は P3/F3 後                                    | 必須辺の欠落、上流失効と応答中失効、キャッシュ／検索／出力、旧版と再承認、閉路、冪等性                                            |
| C3 工程定義       | OWD `definitions/` と `fixtures/`。現行 schema/checker による業務改善と事業計画のサンプル候補。Editor package を import しない          | 役割・成果物・達成条件・引用を持つ定義、循環・欠落辺・未知参照・条件失敗。Host で plan digest の承認後に適用                      |
| C4 共同編集と統合 | A P4/B F4 の shared subset、C1/C2/C3、通常 Host、固定パッケージ hash                                                                    | 2利用者で安定 ID、原子的 command、read-set、競合、選択的 Undo、選択証跡と operation ID・revision・自然人・scope。A/B/C の受入記録 |
| D KPI             | OEP [#124](https://github.com/ryo0221/open-editor-platform/issues/124)                                                                  | 設計レビュー後に実装、A/B/C と独立。統合後に合成シナリオ D を検証                                                                 |

P1/F1 で共通変更は `package-lock.json` のみ。両 PR のレビューは並行し、どちらかを取り込んだ後に後続ブランチの lock を両 package が揃う状態へ調整・再試験する。片側の lock を採用してもう片側の登録を消さない。P2/F2 は package と UI を並行、登録 union・factory・Playground 共通カタログ・lock は各機能本体に続き一担当が順番に反映。共通型を先に合意し、数値 binding・fixture と P3/F3 を並行、C1/C3 の準備と C2 の認可試験構築を同時に進める。仮の共通型の複製は統合せず、公開 entrypoint を参照。publish→Host 統合→C4 の順に依存を受け入れる。業務フローの分岐・差戻しは OWD の `after` へ自動変換しない。

[単一の合成入力と手計算の期待値](../tests/fixtures/enterprise-editors.json) を A/B/C/D の受入候補とする。A/B の既存4例を保持し、D と費用内訳、期間・分母不一致、索引の要求辺欠落等の受入ケースを足す。数値正本と期待値は各 Editor の evaluator と独立して検算。API・運用認可の実行結果と今回の検算は [検証記録](verification/enterprise-editors/README.md) のとおり。

正式な workspace 統合では、両パッケージを含む lock で、共有 JSON を読む tracked test を継続実行する。単月→月次予測、型付き selector の意味・単位・期間・quality・basis、費目の重複、確定版の ID、認可の契約を含める。純粋 core で確認する算術と Host 結合の合否は個別に記録する。

### 業務プロセスから事業収支への単月採用

Host は認可済みの業務プロセス保存版について、照合する ID・hash、比較 ID、指標、対象月、推定値の許可を `readSavedProcessValue` に渡す。採用できる指標は正規化比較の回避可能人件費（gross）と追加運用費。計算を保存版から再実行し、元の版・比較・指標・対象月・通貨単位・計算エンジン版・basis／result hash を値に付ける（`processBinding`）。推定値は明示許可がないと採用できない。

`prepareProcessValueAdoption` は、意味ごとに1つの Finance 前提（`gross-avoidable-cash` または `incremental-operating-cash`）の同じ月の1枠を追加または置換する。参照 Host は採用直前に保存版を読み直し、同じ結果のときだけ適用する。保存版が追加されても採用済みの値は変わらず、別版は新たな採用操作で置き換える。`verifyAdoptedProcessValue` は再読込後に採用値を元の版から再計算して照合し、新しい版の有無を返す。版の欠落や値の改変は診断になり、値として扱わない。

- 採用値は採用操作だけが追加・変更できる。通常の編集・提案は採用値を保持または解除（未入力に戻す）できるが、作成・改変すると `process-binding-requires-adoption` で拒否する。シナリオで採用値と運用費の採用前提は上書きできない。
- 追加運用費は内訳の費目 ID（経済イベント ID）を1〜20件付けて採用する。手入力の運用費合計は内訳が分からないため受け付けない。手入力の費用前提は `economicEventIds` で計上する費目を宣言できる。
- 計上キーは月と費目 ID。同じ月に同じ費目を、採用した運用費・手入力の前提（基準または各シナリオの値）で二重に数えると `duplicate-cost-event` で拒否する。定数の前提は全期間で数える。初期投資（capital event）の ID を月次の費目として数えることも拒否する。合成 fixture D の合計 30,000円/月と構成費目の同時計上はこの規則で失敗する。
- gross 回避可能支出には運用費・初期投資を含めない。採用値を利益・キャッシュフローに反映するには、モデル上の費目と式に明示的に接続する。複数月への展開は予測の手続きで行う。製品統合では採用直前の再認可、依存辺の登録、失効時の遮断を Host に実装する。

### 事業収支の固定結果の出版とスライドからの固定引用

参照 Host（Playground）は、収支の保存版・シナリオ・月・指標を指定した要求から、変更できない Data の版を作る。Data の ID は要求の hash から決まり、同じ要求の再送は同じ版を返す。表には値（十進文字列）・単位・品質・収支の版・計算根拠・採用した業務プロセスの版を載せる。推定値は明示許可がないと出版しない。

- receipt は要求、収支の版（revision 含む）、run の engine 版・入力 snapshot・basis／result hash、採用した業務プロセスの値ごとの pin・selector・basis、Data の版と各行を持つ。依存辺は receipt から復元し、Finance→Data（行ごと）と Process→Finance（採用値ごと）を記録する。
- 出版時と引用の表示時に、収支の保存版から run を再計算し、採用値を元の業務プロセス版と照合して、Data の版・receipt・依存辺がすべて一致することを確かめる。receipt の欠落・改変、依存辺の欠落、収支または業務プロセスの版の欠落はいずれも遮断し、スライド等の引用は「参照権限がありません」として内容を表示しない。
- 引用できるのは receipt が指す Data の版だけ。Data を後から編集・保存した版は固定結果として扱わない。
- 業務プロセスに新しい版が保存されても、出版済みの Data と固定引用は変わらない。新しい値を使うには、収支で再採用して保存し、新しい要求として出版する（別の Data になる）。
- 参照 Host の receipt はブラウザの localStorage、Data は通常の保存領域にあり、両者の原子的な確定と再起動時の照合は製品 Host の責務。Data Editor で直接開く経路、検索・AI・出力への同じ境界、権限世代の照合と失効通知は Host（PaoBub）の接続で実装する。
