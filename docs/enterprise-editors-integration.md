# 企業向け Editor の固定数値契約・実装準備

この文書は [横断 #14](https://github.com/ryo0221/tokiwa-ecosystem/issues/14) の合意候補。A/B のマージ済み設計を基準に具体化する。横断受入責任者は既に指定された @ryo0221。未確定の公開型・互換性と fixture の採用はこのレビューで確認し、コードと製品統合は各所有リポジトリで受け入れる。KPI の設計承認は A/B/C の開始条件に含めない。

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

[単一の合成入力と手計算の期待値](verification/enterprise-editors/enterprise-fixture.json) を A/B/C/D の受入候補とする。A/B の既存4例を保持し、D と費用内訳、期間・分母不一致、索引の要求辺欠落等の受入ケースを足す。数値正本と期待値は各 Editor の evaluator と独立して検算。API・運用認可の実行結果と今回の検算は [検証記録](verification/enterprise-editors/README.md) のとおり。
