# 業務プロセス Editor 設計

| 項目       | 提案                                                                                                                                                                                                                  |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 対象       | [OEP #117](https://github.com/ryo0221/open-editor-platform/issues/117)                                                                                                                                                |
| 版・状態   | v0.2・2026-12-02・設計レビュー                                                                                                                                                                                        |
| kind・所有 | `business-process`、`business-process-core` / `business-process`（仮名）。実装担当・受入担当は未定                                                                                                                    |
| 関連       | [事業収支シミュレーション Editor #118](https://github.com/ryo0221/open-editor-platform/issues/118)、[設計テンプレート](editor-proposal-template.md)、[今回の検証記録](verification/business-process-editor/README.md) |

## 1. 誰が何を作るか

現場担当者、業務改善の担当者、チーム責任者が、日常業務を可視化し、改善案を合意して実行の準備をする。最初の成果物は経費精算の現状図と、根拠付きの改善案比較。Playground では接続・ログイン不要の同梱サンプルから始める。AI を備えた Host では、許可済み資料を一つ渡すと、根拠のある As-Is と「要確認」の箇所が差分提案として届く。AI が利用できない環境でも同じ操作で編集・評価・保存できる。

代表操作は、①図上で申請・差し戻し先と担当を直す、②As-Is から To-Be を作成し、移動・削除・追加と稼働見込みを比較する、③採用候補の工数と根拠を収支や改善計画へ引き継ぐ。拒否／保留の例は、参照中レーンの無確認削除、未観測の経路の全体集計、権限変更後の AI 提案採用。

## 2. 調査と再利用の境界

OEP main の [調査基準 d02cef4](https://github.com/ryo0221/open-editor-platform/tree/d02cef444a9cd89a04e701954c95520a66206039)、OWD main の [調査基準 0a8049b](https://github.com/ryo0221/open-workflow-definitions/tree/0a8049ba2f2e9cd6dc8b6b0b6159e2c2b1e56d79) の契約・ソース・試験を静的に確認した。

| 資産                 | 確認したことと設計への反映                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Structured Graph     | schema/Profile 3 の Section・接続制約・属性フォーム・配置・診断、`GraphBinding` の revision/stamp、source/sidecar の所有、`structured-graph.spec.ts` の通常画面試験。GraphSurface と投影・コマンド準備契約を再利用。固定ヘッダー・レーン移動・比較は専用 UI が必要。Section は箱であり、レーンの順序・担当規則・評価上の意味は新 domain が持つ。[Graph 契約](structured-graph-contract.md)                                                                                                                                                                                   |
| Graph Profile／Data  | Fishbone/FTA の Profile で型・属性・項目宣言、FMEA テンプレートで列・行・固定の業務 ID を宣言する先例。Data の graph 投影では辺が単値 relation 列に対応し、任意の辺属性・型付き並列構造は扱えない。Data Grid/Form/Chart、CSV 安全処理は評価表や結果の静的出版に利用可能。編集表の正本は業務プロセス。既存セル数式は行内であり、経路評価には新規ロジックが必要。[分析の要素参照](analysis-references-design.md)                                                                                                                                                               |
| 工程定義             | #99 の専用 domain、Graph 投影、Host 注入の検査と、OWD `check` の JSON/参照/循環の検査を確認。OWD `test/check.test.mjs` の循環依存・不明参照・役割・ゲートを参照。業務フローと工程定義 Editor の編集内容は別々に保存する。[工程定義の設計](workflow-definition-editor-design.md)・[検証記録](verification/issue-99/README.md)・[OWD のテスト](https://github.com/ryo0221/open-workflow-definitions/blob/0a8049ba2f2e9cd6dc8b6b0b6159e2c2b1e56d79/test/check.test.mjs)                                                                                                         |
| 計算・物流／工場     | `calculation-core` の十進演算・単位型・計算チケット、Analysis/Estimate の保存版検査を再利用。Factory の `runFactory` は製品・ステーション・バッファ・コンベヤ等の製造モデル。カレンダー・資源の競合と Worker 実験のコードおよび `resources.test.ts` を確認。イベント順・乱数ストリーム・反復集計は将来の抽出候補。CAD の `simulation-core` は構造・熱解析。倉庫改善からは実験条件・未処理件数・観測窓を揃える考え方を採用する。[計算共通設計](calculation/design.md)・[Factory](../packages/factory-core/README.md)・[CAD Simulation](../packages/simulation-core/README.md) |
| 保存・提案・共同編集 | `EditorSession`、`EditorHostAdapter.preflight`、保存通知・`ProposalReads`、authority／選択的 Undo。既存 Graph の単独操作と共有可否は契約どおり。本 kind の共有 codec は別段で検証。Playground の kind 登録、Analysis/Factory のローカル実行と独立 Host を先例にする。[Host 契約](host-integration.md)・[共同編集](collaboration-contract.md)・[開発ガイド](developer-guide.md)                                                                                                                                                                                               |
| 引用とデータ         | 業務 ID の `items@1-draft`／`ItemReferenceHost` と値・図の `references@0-draft` は別用途。前者は関係・選択証跡、後者は保存版からの投影。固定版と follow 表示の違い、`artifact-references-live.spec.ts` の消失・権限失効・Undo を確認。数値入力の厳密な十進値・単位・期間と型付き selector はこの組み合わせに足す境界。[引用契約](artifact-references.md)・[出力契約](artifact-output-contract.md)                                                                                                                                                                            |

| 保存形式の選択肢                   | 利点・負担                                                                                                           | 推奨                                             |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Structured Graph Profile 単体      | 立ち上がりが速い。グラフごとの属性に案・計測・分岐整合を積むと専用検査が迂回でき、同一成果物での比較も属性依存になる | 軽い作図の試作向け                               |
| Structured Data テンプレート       | 一覧、入力、集計に強い。辺の意味・レーンと合流・循環の操作が表の制約に引かれる                                       | 結果の投影・出版に採用                           |
| 専用 kind ＋ Graph Profile/Adapter | 専用検証と比較に必要な同一性を持てる。登録・互換・codec の費用が生じる                                               | 採用候補。図だけを投影し、同じコマンドで表も編集 |

## 3. モデルと診断

```text
ProcessContent v1
  processId, baselineVariantId, variants[], comparisons[], evaluationBases{}, retiredIds[]
  variants[] = { id, title, derivedFrom?, window, volume, currency,
                 lanes[], tasksAndEvents[], edges[], routes[], improvements[], layout }
  lanes[] = { id, label, order, assignee?: org/role/person ID, systemIds[],
              capacity?: { peopleOrSlots, availableMinutesPerWindow } }
  tasksAndEvents[] = { id, lineageId, laneId?, kind, title, performer?,
                       inputs[], outputs[], activity?, issueNotes[], evidence[] }
  kind = start | end | task | xorSplit | xorJoin | andSplit | andJoin
  performer = human | ai | system
  edges[] = { id, lineageId, from, to, kind: normal | exception | rework,
              label?, probability?, pairedGatewayId?, evidence[] }
  activity = { elapsedWorkMinutes, waitMinutes, resourceUse[], variableCostPerVisit? }
  resourceUse = { kind: human | ai | equipment, resourceId, activeMinutes, resourceCount, costRatePerActiveHour? }
  routes[] = { id, label, walk: ordered edges and paired AND segments, casesPerWindow? }
  improvements[] = { id, title, taskLineageIds[], rationale, oneOffInvestment?, evidence[] }
  comparison = { id, baselineVariantId, candidateVariantId, mode, cohortDefinitionId,
                 publishedPeriods[] = { periodKey, basisHash, engineVersion, metrics[], resultHash } }
  metrics[] = { metricId, decimal, unit, state, evidence? }
  evaluationBases[basisHash] = immutable normalized evaluation inputs
  evaluationInputs = { baselineRouteSnapshot, candidateRouteSnapshot, periodKey,
                       cohortDefinitionId, denominator, countsByRouteAndVariant,
                       cashAssumptions, units, rounding, inputSourcePins }
  cashAssumptions = { avoidableRatePerLaborHour, avoidableShare, reductionCondition,
                      confirmationState, evidence[], effectiveMonth,
                      incrementalOperatingCostByMonth, initialInvestmentByMonth }
  Assumption = { state: unknown | estimated | observed,
                 decimal?: canonical string, unit, evidence?, note? }
```

レーンは責任上のグループ。作業担当の種別とレーンは別軸で、経理レーン内に AI の補助作業と人の承認を置ける。個人データは任意の Host 識別子と許可された表示名に限定する。入出力はローカル成果物項目または固定資料の対象を参照する。証拠は本文コピーを必須にせず、版・節／行・許可済み抜粋で辿る。期間は暦月の列か一つの明示対象期間を使用。ケース当たり、訪問当たり、月当たりを区別する。

文書内の要素 ID は生成後に再利用しない。分岐元から案を複製する際は各要素に新しい native ID を割り当て、対応する `lineageId` と派生元を保持する。案の中で lineage は一意。分割・統合は明示対応として記録し、類似名で対応を推定しない。並べ替え・リネームでは ID を維持。別成果物への複製は Artifact ID を変え、要素の外部参照を元の成果物へ向けたままにする。削除プレビューで内部依存と外部影響を表示し、cascade は確認後に原子的に適用する。削除した外部参照先は missing、切替は利用者が選ぶ。

構造・型・ID 重複、壊れたレーン／辺端点、非有限・負の時間／件数、開始と終了の不正接続をコマンド境界で拒否。編集中は空図や未接続ノード、未入力、未完のゲートを診断付きで保存可能とし、評価・出版は対象経路について開始→終了、到達性、ゲート整合、数値・単位・根拠を再検査する。論理上の終了しない経路を計算対象にしない。レーンの順序は意味のある native 状態。配置は `GraphAdapter.presentationMode: source` で ID ごとに保存し、スクロール・ズーム・ホバー・ドラッグ途中は private。座標は Graph 境界に従う。図の編集でグラフ投影を永続化しない。診断は `{code, severity, elementId, fieldPath}` で図と表に共通表示。

初版は 1 文書 8 案、1 案 200 ノード／400 辺／20 レーン／20 経路、JSON 2 MiB を暫定上限にし、Graph 側の属性・文字数制限も適用する。上限超過のインポートを原本が残る形で拒否する。既知 native schema と exact Profile 版を検証し、高い schema には読み取り不可の理由を出す。移行は読み取り投影か新規下書きで行い、過去版 bytes/hash を保存する。

### 比較の同一性と再現性

`comparisons` が比較IDと発行した指標の正本。比較IDは作成時に発行し、基準案・対象案の組、比較方式（`normalized`／`observed-delta`）、対象ケース集合の定義に固定する。ラベルや並び順の変更、同じ比較条件における件数・時間・単価の変更では ID を維持し、新しい保存版に新しい basis を発行する。案の組・比較方式・対象ケース集合の定義が変わると新規比較。案の複製にも新しい比較 ID を発行する。対象案の削除時は影響とともに現行比較を廃止し、その selector は最新候補で missing。過去の保存版の pin と計算結果は残す。旧版復元で元の ID を復元できるのは同じ意味の場合に限り、廃止済み ID は別の比較に割り当てない。metric ID は登録済み意味・単位・符号に固定し、意味を変えると新しい ID。期間キーは区間の開始・終了（終了は含まない）を表し、期間をずらす場合は別キーとする。

`evaluationBases` は使用した2案の対象経路・レーン・作業量・時間・出典、下記の適用条件、件数と分母、期間、単位・丸め、engine 版を正規化して hash で保持する。指標は確認済み basis から決定論的に算出し、ID 順の結果と診断を resultHash で検査。caption・配置・取得時刻表示は計算から除く。見直し中は以前の結果を旧条件として示す。native の入出力・保存 preflight では過去版と同じ basis に対して hash・engine・権限を検査する。engine はこの計算の評価規則を明示する版で、basisHash に含める。basis の保存も 2 MiB に含め、超過時は出版を拒否する。欠損・改ざん／engine 非対応／権限失効は区別する。selector は `(comparisonId, metricId, periodKey)`。結果の参照はそれに確定した Artifact 版 identity を組み合わせる。収支側と同じ fixture を使う。[収支側の設計 PR](https://github.com/ryo0221/open-editor-platform/pull/121)

比較 ID の再利用検査は、編集履歴から独立して保持される同一 Artifact の確定版すべてを基準にする。Host は確定・復元の適用直前に `assertProcessComparisonHistory` を使い、過去の ID と基準案・対象案・方式・ケース集合の組を照合する。確定版の引用準備は `prepareSavedProcessComparison` で版と内容 hash を照合する。版を間引く Host は旧 ID の意味を別途保持するまでこの保証を宣言できない。履歴を渡さない draft 計算は試算用とする。

## 4. 初回体験とワイヤーフレーム

```text
業務プロセス       [経費精算のサンプル] [空白] [資料から提案※]
As-Is | To-Be A | + 改善案   [図] [作業表] [比較]      [版を保存]
┌ レーン ───────┬ 業務フロー ───────────────────┬ 選択した作業 ──────────┐
│ 申請者        │ 開始 → 領収書添付 ─┐           │ 領収書を確認            │
│ 経理          │         ←差戻し─ [確認] ─┐     │ 作業 5分 [推定 ▾]       │
│ 部門長        │                          承認  │ 待ち 未入力 [出典を見る]│
└───────────────┴────────────────────────────────┴─────────────────────────┘
 [要確認 2件] [工数・待ち・費用]     [AI 提案を確認 3件※]
 比較     | As-Is | To-Be A | 差 | 根拠    [比較を出版] [改善計画に渡す※]
 ※ Host が対応するとき
```

開始画面でサンプルを選ぶと、申請→経理確認→承認と差戻しが表示される。作業ノードの直接選択から担当・時間を修正し、作業表でも同じ要素が選択される。「改善案を作る」で現状を保ったまま別案を作り、AI 補助で領収書の読取を追加、人が承認を残す。比較で不足データと算定根拠を確認し、表、手順書の下書きまたは改善計画に渡す。資料経由では出典の節、推定と空欄を提案確認画面に並べ、採用後は同じ編集画面に入る。提案は人／AI の作成者表示と対象・根拠・前後値を示す。

狭幅では作業表を既定にし、図は一画面、詳細は下部パネル。レーン変更・接続・順序変更にはキーボード操作と一覧メニューを備え、ドラッグ以外で完了できる。差分は「追加／変更／削除」と文言・形で示す。フォーカス復帰、IME composition 中のショートカット抑止、警告の読み上げを受入に含める。

初回利用の受入仮説は、初見の利用者がサンプル選択から 5 分・8 操作以内に担当または時間を変更し、根拠付きの比較を1件保存して、要確認箇所か出典を1件開けること。保存した比較IDと根拠表示を成功の証拠にする。操作は意味上の確定単位（ドラッグ1回、入力確定1回など）で記録。資料から始める回は資料選択から計測し、AI 待ち時間、採否・編集、放棄を個別に記録する。

## 5. 評価の段階と BPMN

1. **MVP・明示経路**。開始から終了までの辺列から訪問回数（差戻しを含む）を導出する。AND は分岐／合流を ID で対にし、各枝が一度その合流へ到達する構造だけを評価する。人の実工数（人・分）は人の従事時間×担当人数の和、AI処理時間と設備稼働時間は各資源種別の稼働分×資源数の和、ケース経過時間は待ち込みの直列和と AND 領域の最長枝で求める。同じ作業が人・AI・設備を同時に使う場合は資源別に入力し、訪問の経過時間は一度だけ数える。複雑な並列・合流はケース経過を未評価にする。通常の処理費は、資源種別ごとに稼働分×資源数×時間単価÷60、別途記録した訪問ごとの費用を足す。人件費には人の稼働だけを使う。この通常費用と改善後に回避可能な支出は別の指標。月合計は各経路のケースが重複せず全件に一致するときだけ計算する。未入力は対象指標へ伝搬。資源別の需要工数÷稼働可能工数で負荷を示し、待ち時間予測と区別する。
2. **次段・期待値**。構造化 XOR は確率合計 1 を十進で検査。ループは初回は上限付き訪問、閾値超過を再試行打切り／例外の確率として表示。将来、終了確率 1 を証明できる吸収モデルに限り期待訪問回数を解く。依存する分岐や AND の確率・待ちを平均の最大値で代用しない。結果に前提、分母、未達率を付ける。
3. **後続・資源と離散イベント**。人員・設備、シフト、優先順位、到着、バッファ・待ち行列をモデル化し、ケース単位の資源取得／解放、AND 同期、打切/未完を計上する。同じ入力窓・初期状態・ウォームアップ・seed 方針で改善案を比較。engine 版、seed、反復数、p50/p95、件数、統計誤差、停止理由を保存する。Factory のイベントキュー・時刻 tie-break・乱数・Worker 実験を抽出候補として、倉庫と業務の小規模 fixture で意味の一致を確認してから共有する。Factory への全件変換は勤務、書類の差戻し、役割と並列合流の意味にロスがあり、SimPy は資源検証の比較実装に使えるがローカル MVP に Python 依存を入れる費用がある。[SimPy](https://simpy.readthedocs.io/en/latest/)

BPMN 2.0.2 の task、start/end、lane、sequence flow、exclusive/parallel gateway を概念対応させる。人・AI・システムは native の分類。BPMN の pool/message flow、境界イベント、inclusive/event-based gateway、実行式、暗号化・拡張定義は部分対応または拒否の候補。初版は native JSON、マップと表の表示、明示マッピングでの前提 CSV 取込・比較 CSV 出力。BPMN 完全準拠を最初から選ぶと相互運用性は高いが表示・実行の意味まで広がる。サブセットの adapter を後続にし、original XML ID と DI 配置を対応付け、変換可能／情報欠落／非対応をプレビューする。例外を順次辺に丸めない。bpmn-moddle は XML 入出力候補、bpmn-js/Camunda のブラウザモデル化はレーンとゲート表示の先例。XML の DTD・外部実体・実行式、意味を解釈できない拡張を拒否し、完全 round-trip を保証するのはサポート行列の範囲に限定する。[OMG](https://www.omg.org/spec/BPMN/2.0.2/)・[bpmn-js](https://bpmn.io/toolkit/bpmn-js/)・[bpmn-moddle](https://github.com/bpmn-io/bpmn-moddle)

評価対象として件数表に割り当てた経路は、件数が 0 でも接続と開始・終了を検査する。割り当てていない経路は作成中として扱う。結果には両案それぞれの期間、対象ケース集合、件数を添える。経過分の集計値はケース経過時間の件数加重合計であり、平均所要時間を見せる場合はケース件数で割る。実績差は比較全体に一つの期間キーを付けない。

### 改善効果の算定前提

保存する評価条件は、基準・対象期間と集計粒度、対象ケース集合の定義 ID と参照元・分母、経路別の対象件数、各案の作業量、回避可能単価（通貨/人・時）、0〜1 の回避率、支出が減る条件と確認状態・出典、適用開始月、追加運用費（期間別）、初期投資（支出月）。回避率は対象支出の単価に対して削減分の何割が実際の支出減になるかを表し、単価・率・適用の根拠は人が確認する。空欄・未確認なら回避可能支出は未確定。0% の明示確認は金額 0 を生む。通貨・分母・期間不一致、重複・漏れ、適用外は数値引き渡しを拒否する。

標準化比較（`normalized`）は両案に同じ期間・ケース集合・総件数を与え、案ごとの経路構成から効果を計算する。実績差（`observed-delta`）は双方の実績期間・件数を表示し、業務量の変化を含む差として扱う。実績差は標準化した改善効果の出力には使わない。同じ件数で求めた人の削減工数（基準−対象）は、合計した分から人・時へ換算する。支出削減額は削減した人・時の正の部分×回避可能単価×確認済み回避率（適用開始月以降）。工数増による追加支出がある場合は追加運用費として明示する。AI／設備コストと追加運用費、初期投資は別指標として渡し、二重控除を避ける。

## 6. 人と AI、共同編集、保存

| 操作案                                              | 版・編集単位                                                                                                  |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `addTask` / `moveToLane` / `connect` / `removeTask` | 対象 ID、接続先・影響レーンの依存を検査。ドラッグは pointerup で 1 コマンド。関連辺の変更は同じ transaction   |
| `setActivityAssumption` / `setRoute`                | 単位・出典・前提と値を一緒に更新。表からの一括設定も検証して全適用か全拒否                                    |
| `forkVariant` / `applyImprovement`                  | 由来と対象 ID を保持する関連変更を一括適用。プレビューの base を再照合                                        |
| `adoptSource` / `publishEvaluation`                 | 比較済みの固定版と selector、値、期間、権限を再チェック。出版は別成果物への作成で、元の編集 Undo から切り離す |

Host が保存版／権限付き資料を AI に開示し、構造化読み取り（要素、診断、引用対象）と上記のシリアライズ可能な提案操作だけを提供する。OEP は `prepare → preview → apply/reject`、現在の revision・対象 read-set・参照 pin・有効な編集権限・未確定入力を検証する。最新版を前提とした操作には既存 `ProposalReads` を使用し、明示した過去版は個別 pin を照合。複数操作から一部を採用する場合は依存の閉じた組を選び、選択後に再 prepare する。外部への fetch、承認、OWD 適用を AI の Editor コマンドに含めない。Host 側の Actor/操作 ID/時刻で帰属を表示する。

単独編集は `EditorSession` の履歴、提案採用は一手。native 入力の Cancel／IME／Save 時 flush を使う。共有は初期ローカル段と分離し、専用 codec を追加する段で ID と値の precondition、操作 ID の重複排除、authority の権限検査、actor/session 選択的 Undo を試験する。同一作業・依存レーン・接続・採用 pin 競合は再プレビュー、離れた作業の編集は検査後に併合。遠隔変更を単独履歴に載せない。shared 引用採用は操作と選択証跡を結び付け、保存競合・再送・権限失効を検証できるまでは共有画面で無効とする。

Host は認証・認可、AI、接続、永続化、共同編集 authority、版採用、承認とプロジェクト実行を持つ。Playground はローカルと固定 fixture のみ。型検査済み draft と immutable 版を区別し、revision/parent/hash を existing envelope で固定する。保存失敗は編集中の draft と以前の版を残し、同じ試行の retry/遅延完了で二重出版しない。全保持版を preflight する native import、保存済み版からの新規 draft 復元を検証する。

## 7. 引用・外部データ・改善プロジェクト

- **数値の引き渡し**。比較の正本から `saved-labor-hours`（人・時）、`avoidable-labor-cost`（回避可能支出）、`incremental-operating-cost`（追加運用費）、`one-off-investment`（初期投資）を解決する。各指標は decimal、単位、状態、basisHash、出典・支出条件を返す。投資と追加運用費は正の支出額。計算に使用できるのは選択済みの確定保存版に存在する互換の指標に限る。
- **引用の層**。理由・手順の根拠は Host の要素参照（プロジェクト内業務 ID と選択証跡）、計算は確定版から解決した型付き値。消費側の下書き操作で既存版 identity（artifact/domain/version/revision/hash）と selector を固定し、値・利用単位・期間を照合する。比較は read-only、更新は明示採用、保持は理由付きで Host に記録。変更通知で影響を示すが、承認済みの値には自動適用しない。未承認・欠落・重複・権限なしは別表示。権限失効時は由来値・グラフ・出力も隠す。オフライン保持は Host の明示許可に従う。[引用契約](artifact-references.md)
- **外部入力**。初期は手入力、CSV の欄マッピングと固定保存された Data・許可済み資料の選択。Playground の外部データ参照見本には中断可能な list/read/watch と失効時に表示を捨てる reader があり、取得確認の先例とする。保存は明示採用の編集から始まる。[外部参照の reader](../apps/playground/src/external-sources/reader.ts)・[reader 試験](../apps/playground/src/external-sources/reader.test.ts)。外部 API は Host に置き、後続で ERP/CRM（件数・受注）、ワークフロー/RPA（処理実績）、勤怠/組織（稼働と担当）、DWH/イベントログ（処理履歴）、マニュアル（手順）を同じ版付き入力へ正規化する。幹になる属性は source identity、schema/型/単位/意味、取得時刻・対象期間、source field→element/field 対応。初版でカタログ・コネクタ SDK は作らない。ライブは候補検知までに利用し、評価前提は固定する。
- **プロセスマイニング**。Host 管理の承認済みログに case/活動/時刻・タイムゾーン・任意の lifecycle/資源・順序キーを持たせ、欠損/重複/タイムスタンプ逆転/期間境界を検査。匿名化・再識別リスク、ログ外の手作業と観測に偏りを明記する。ログ→directly-follows/候補経路→人の確認→新しい As-Is 提案。発見モデルは元の版へ自動反映しない。計測分母と期間付きで仮定との違いを評価する。[PM4Py の発見手法](https://processintelligence.solutions/pm4py/examples/process-discovery)
- **OWD への引き渡し**。採用済み To-Be の変更と根拠から「改善施策候補」を生成し、Project の作業として、人が担当役割、実装・試行・効果確認の成果物、測定できる達成条件、先行依存にマッピングする。例は領収書抽出の試作→経理の照合試行→誤読と月間実工数の計測→採否確認。差戻し・反復・例外は試行条件・達成条件の検討メモとして残し、OWD の `after` へ転記しない。Host が工程定義 Editor の候補を作り、固定した OWD checker で検査（循環、欠落、役割、許可されていない操作）、対象 Project の実効版との差分・影響を出し、人が承認してから Host が適用する。OEP は OWD 実装・製品 API を import しない。[工程定義 Editor](workflow-definition-editor-design.md)・[OWD](https://github.com/ryo0221/open-workflow-definitions)

依存付き計算値を Data／Slide／Document に渡す場合は、既存依存索引と出版 receipt を使った **依存保持型出版**を MVP とする。最上流までの権限を検査し、失効・不明時は表示／API／AI／キャッシュ／CSV・native export で派生内容の開示を止める。独立開示型は責任者による明示承認を要する後続能力。共同編集を企業向け正式公開の受入条件とし、初版の command/read-set・差分の粒度を共有に使える形で維持する。権限の競合・出版上限・統合試験の共通条件は収支側に記載する。[横断引用と出版の契約](https://github.com/ryo0221/open-editor-platform/pull/121)

## 8. 能力・性能・受入と実装単位

| 能力                       | 宣言予定                                                                                                                                                              |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Viewer／local／native JSON | N01–N14。公開 Surface と CSS を持たない headless の分離、通常 Playground・独立 Host、保存／入出力。未確認 browser や性能の適合は別記                                  |
| 入力／選択／提案           | C01/C03。安定 ID 選択、フィールド診断、提案の編集・差分・取消。コメント共有アンカーは別段。削除対象の選択を orphan として診断                                         |
| Whole sample／CSV          | C05/C07 は同梱見本の新規作成と安全な CSV マッピングを宣言。可変テンプレートの公開・fragment/linked reuse/token、BPMN、PPTX は後続。対応しない入口は無効化し理由を表示 |
| Shared                     | C04/S01–S06 は後続。通常 Host での共有・選択証跡の受入後に宣言                                                                                                        |
| React/階層・大容量・実機   | C08/C09 は対象外。C10 は desktop と狭幅、キーボード・読み上げを計画。ネイティブ IME/実機/他 engine は試験した範囲を個別記録                                           |

不信 JSON のキー・深さ・サイズ、CSV injection、個人情報・権限漏れ、出典文書の prompt injection を扱う。資料本文はデータとして読み、外部 URL、任意 HTML/コード、別スコープ取得や書き戻しの権限を与えない。計算は純粋関数、小規模では同期プレビュー可、上限付近は Abort 対応 Worker。編集・取消・失効後の結果は ticket/revision で破棄。上限は安全境界として試験する。正式性能測定は既存保留の解除後。候補 workload は 200 ノード×8 案、標準 Chromium で案切替・経路再評価・保存を測り、端末・サンプル数・p95 予算と失敗時の打切条件は測定前レビューで確定する。

| 段階                  | 実装箇所案・依存                                                            | 受入ケース                                                                                |
| --------------------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| P1 純粋モデル         | 新規 core、既存 Graph と疎結合。F1 と並行                                   | BP01 ID・型・版・異常接続・明示 cascade・上限、BP02 経路集計／未知など負例                |
| P2 UI と Host 契約    | Surface、GraphAdapter、Playground/独立 Host。P1 のコマンド型を pin          | BP03 図⇄表、狭幅、Undo/Redo、案比較、BP04 Headless 提案・stale/権限・保存失敗・旧版の保持 |
| P3 固定引用と改善計画 | 収支側と型付き数値 fixture、既存 Slide/Document 引用、Host/OWD 側の候補作成 | BP05 採用/見送り/削除/失効/権限変更、BP06 役割・依存を明示し checker 後にのみ採用         |
| P4 追加能力           | 期待値、容量、DES、BPMN、共有を別々に宣言                                   | BP07 shared authority と選択的 Undo、DES/BPMN の検証は個別追加                            |

実装時に [開発ガイド](editor-development.md)・[受入条件](editor-acceptance.md) に沿い、pure 単体、既存 Graph/Data/参照の回帰、Headless、ブラウザ desktop/mobile、ネイティブ保存往復を対象 revision で記録する。例として稼働・待ちを混ぜた分岐、AND の 7 分＋9 分で工数 16 分／経過 9 分、未入力・繰返しの打切りを用意する。設計 PR の時点で実装試験・操作撮影・性能受入は NOT RUN。新規依存や実データのライセンス確認は採用時、同梱素材は合成データのみ。

BP08 では、改名・並替えで selector を維持、案複製・比較方式変更で新規 ID、削除で最新候補は missing、固定旧版の読み取りと同じ意味での復元、時間・単価変更で新しい basis/resultHash、改ざん・入出力欠損・別意味の ID 再利用を検査。BP09 では、人 7 分＋9 分と同時に AI 4 分・設備 3 分が動く AND を使い、人・分16、AI4、設備3、待ちなしのケース経過9を検証。分母・期間不一致、標準化と実績差、率0%・50%を C の試験と照合する。

着手前の依存は横断受入責任者の確定と、両側の selector・basis・固定値と負例 fixture の合意。以後 P1/P2 と収支側の F1/F2、Host／OWD の準備を並行できる。

## 9. Dogfooding とレビューで決めること

**A 業務改善**。合成した経費精算マニュアルを渡し、AI 提案の差戻し条件を人が訂正し、現状と改善案を比較。月 600 件、1 件あたり人の作業 12 分→7 分で 50 時間/月、回避可能単価 ¥3,000/人・時、回避率100%、開始月から適用する場合に ¥150,000/月、初期投資 ¥600,000。実際に支出が減る条件を別に確認する。手順書案、効果測定の条件、工程定義の候補を人が確認。動画ではサンプル開始から図の修正・根拠・比較・工程候補までを 90 秒、統合試験では更新・権限取消も収録する。横断シナリオ C は #118 と同じ fixture を使用する。

| 判断                        | 推奨                                                 | 再検討の条件                                                            |
| --------------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------- |
| 専用 kind と Profile の範囲 | 専用 kind が意味を所有。Graph Profile は見た目と投影 | 実機の GraphSurface でレーンの編集性が不十分なら layout/UI の拡張を検討 |
| 待ちの MVP                  | 手入力＋明示経路の説明可能な集計                     | 観測ログ・勤務と資源のデータがまず揃った業務で DES を再評価             |
| BPMN                        | 読み書きは後続、対応表から開始                       | 利用者の既存モデルが主要な開始点と確認できた段で subset import を優先   |
| 工程定義                    | 独立した改善計画候補を人が確定                       | 承認時の影響検査・失効の挙動を Host で統合確認                          |
