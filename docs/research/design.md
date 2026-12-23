# Research Editor 設計提案

| 項目 | 内容 |
|---|---|
| Editor / kind / package | Research Editor / `research`（仮）/ `@editor-platform/research` |
| 版・更新日 | 0.1 / 2026-12-24 |
| 担当 | 実装担当未定、独立レビュアーによる設計レビュー |
| 対象 | [Issue #276](https://github.com/ryo0221/open-editor-platform/issues/276) |
| 段階 | 設計提案。実装・検証・公開は未実施 |

[開発ガイド](../editor-development.md)・[受け入れ条件](../editor-acceptance.md)・[固定参照](../artifact-references.md)に従う。

## 1. 目的、利用者、境界

UXリサーチャー、PM、コンサルタント、業務改善担当が、質問設計、聞き取り・回答の取り込み、分類・比較、根拠付き発見、施策と検証指標の整理を一つの調査として行う。研究目的と観察、解釈、仮説を区別する。頻度だけで重要性を断定せず反例・未調査・サンプルの偏りを保持する。

正常操作例: (1) 質問票の確定版を使った回答のCSV取り込み、(2) 発言範囲を選択→コード付与→テーマに分類→マトリクスへ切替、(3) 支持・反証を添えて発見を作り施策・検証指標へ接続→固定版から根拠を再表示。
拒否例: (1) 出典不明の発言範囲、質問版不一致や不正選択肢、(2) stale proposalや閲覧失効した外部出典、(3) 依存のある根拠の黙示削除、欠損をゼロとして集計する操作、read-onlyの変更。

Dataのレコード／Chart、Documentのtext、Whiteboardのcanvas、Graphの関係表示だけでは質問版と回答の対応、原文範囲と分類・発見・反証の意味、集計母数と条件、同一IDのビュー間同期を保証できない。独立した小さなresearch native modelと投影を採用する。既存Editorのpublic UI・集計/図形primitiveが適合する場合に再利用し、他domain contentをresearchの別正本としない。汎用canvas/表/文書エンジンの複製禁止。

Host: 認証、組織・アクセス、永続化、録音・音声認識、外部アンケート配信・回答収集、AI実行・費用・承認、匿名化運用、プロジェクト/要求管理はHost。OEPは入力済みデータの編集、決定的集計、提案の採否、固定参照アダプタを担当。製品固有の名称・工程・SpecGraph等をnative modelに依存させない。

## 2. 画面設計（8ビュー）

全画面で左ナビに8ビュー、上部に調査名・対象版・保存状態・検索/フィルタ、中央に各投影、右に選択対象の詳細と出典（狭幅ではdrawer）。同じ選択IDをビュー切替で可能な限り保持。権限失効・欠落時は根拠未確認を明示し、内容・名前・件数を漏らさない。各画面は独立したartifactではない。

| View | 中央の情報と操作 | 根拠／状態 |
|---|---|---|
| 質問票 | 質問グループ、並べ替え、質問型（自由記述、単一/複数選択、尺度、数値）、必須/選択肢/仮説。回答前の改訂 | 回答済み質問はスナップショットを固定、新版を発行。回答を旧版と再対応させない |
| インタビュー | 参加者一覧、発言者・時刻付き記録、範囲選択→Evidence作成／コード付与。原文・要約を区別 | セッションID、source revision、原文位置・引用文。出典へ復帰、変更時に要再確認 |
| アフィニティ | テーマ列、根拠カード、D&D移動、複数タグ、テーマ統合、未分類、反証 | 同一Evidence IDを利用。同じ発言を複製計上しない |
| 分析マトリクス | 行=参加者、列=テーマ。支持/反証/両方/観測なし、セルから根拠。属性filter | 未質問と無言及と明示否定を区別。人数と発言数を分ける |
| 集計 | 回答分布、クロス表、欠損、母数、尺度、重複回答ルール、フィルタ。明示の分析条件 | 回答済み/対象/欠損/無効を表示、複数選択の合計100%超明示 |
| ジャーニー | ステージ列、行=行動・接点・感情・ペイン・機会。ステージ順と根拠カード | 感情は観察/自己申告/推定を区別。推定には注記、空欄は未観測 |
| ペルソナ | セグメント、目標・行動・ニーズ・課題・反例、根拠カード | 実在個人の断定でなく仮説。サンプル数、代表性の限界 |
| 施策優先順位 | impact×effort matrix、施策一覧、確信度、指標・基準値・目標、発見へのリンク | 人が入力した評価と測定値を区別。点数の根拠・尺度・未評価を表示 |

同一の合成調査「申請業務の使いやすさ」を全画面のレビューfixtureとする。対象は12名（P01–P12）、質問Q01満足度1–5、Q02困難な点、Q03改善希望、インタビュー4名（P01–P04）。Q01回答10名、欠損2名、度数1:1、2:3、3:2、4:3、5:1。例: P01「同じ内容を何度も入力する」(E01)、P02「承認がどこで止まったか分からない」(E02)、P03「通知が多く重要なものを見落とす」(E03)、P04「承認状況は確認できている」(E04・E02の反証)。発見I01入力の重複、I02進捗の把握（反例あり）、I03通知の負担。施策A01入力の再利用、A02進捗の可視化、A03通知設定。定量値と定性例は異なる観測として扱い、因果を断定しない。

画面イメージは設計資料であり、実装済み画面ではない。生成された画像はリポジトリの資産方針に従いGit外に保管する。本文のfixtureと8ビュー定義がレビューの正本。\n\n[画面イメージ再生成ソース](render-mockups.py)は設計専用の静的描画例（実装・runtime依存ではない）。Python 3.12、Pillow 13.0.0、Noto Sans CJK JPのRegular/Bold TTCを準備し、リポジトリ外の出力先を指定する。\n\n```sh\npython docs/research/render-mockups.py --output /tmp/research-mockups\n```\n\n8枚の1440×900 PNGを生成する。同じ環境での再生成結果8枚は初回出力とbyte一致を確認済み。実ブラウザのEditor操作・アクセシビリティ・アプリの検証結果ではない。

## 3. 能力matrix

| 能力 | 状態 | 範囲／制約 |
|---|---|---|
| Viewer / local編集 | 実装予定 | 8ビュー、N01–N14、public Surface |
| Text / native IME | 実装予定 | plain text、C01、OS native IMEは別途実測 |
| Selection / annotation | 実装予定 | element selection、Evidence範囲はdomain anchor。共通annotation UIは初期非対応 |
| 外部proposal / headless | 実装予定 | data-only command、preview/apply/reject、C03 |
| Shared editing | 非対応（後続） | shared入口/codecを登録せず理由付き拒否、S01–S06は追加設計 |
| Template / linked reuse / token | 非対応（後続） | 未登録、creation/reuse入口を有効にしない |
| Native JSON | 実装予定 | schema 1、N10、draft＋retained versions検証 |
| 外部形式 | 実装予定 | UTF-8 CSV import（回答）/ export（回答・集計・施策）、C07。Office、音声/video、PDF、xlsxは非対応 |
| 固定版参照 | 実装予定 | researchの保存済み版から発見・集計図/値を公開するadapter（既存固定参照契約）。Host能力なしでは不可。follow/reuseは非対応 |
| React/TSX bridge | 非対応 | 登録なし |
| Large asset / offline | 非対応 | 大容量録音等はHost。local保存と失敗retryはN10の範囲 |
| Browser/accessibility | 実装予定 | desktop Chromium・mobile viewport・keyboard/focus; 実機、他browser、screen readerは別宣言・未検証 |

## 4. Native model（schema 1、概念型）

```text
ResearchContent { schemaVersion:1, study, questions[], questionSets[],
  participants[], interviews[], sourceRevisions[], answers[], evidence[],
  codes[], themes[], codingLinks[], findings[], journeys[], personas[],
  actions[], namedViews[] }
QuestionSet {id, questionSnapshots[], publishedAt?}
Participant {id, pseudonym, attributes} // 個人識別情報なし
Interview {id, participantId, sourceRevisionId, questionSetId?}
SourceRevision {id, ordered segments[{id,speakerLabel,startMs?,endMs?,text}], supersedes?}
Answer {id, participantId, questionSetId, questionId, value | missingReason}
Evidence {id, source: {sourceRevisionId,segmentId,start,end,quote}
  | {answerId}, reviewState}
CodingLink {id, evidenceId, codeId, themeId?, stance}
Finding {id, statement, supportEvidenceIds[], counterEvidenceIds[],
  qualification, confidence, state}
Journey {id, stages[{id,label,order}], entries[{id,stageId,kind,text,evidenceIds[],basis}]}
Persona {id, segmentCriteria, claims[{id,kind,text,evidenceIds[],counterIds[]}], limitations}
Action {id, findingIds[], title, impact?, effort?, confidence?,
  rationale, measures[{id,name,unit,baseline?,target?}], state}
NamedView {id, kind, filters, grouping, sort, savedLayout?}
```

IDは永続UUID、型ごとでなくartifact内global一意、削除しても再発行しない。QuestionSetは質問の不変スナップショット（質問ID＋snapshot ID）、回答は確定版・質問IDに拘束。Answerは参加者×質問版×質問について1件、更新は明示取替/旧版保存。Study revisionはArtifact envelopeのschemaVersionと別。初版readerのみ、未知schemaは拒否。将来のmigrationはpure・明示で旧version bytes/hashを保持。Import新Artifact IDの場合はartifact参照の再結合、domain内IDは保持。別artifactへのfragment移植は未対応。

SourceRevisionはimmutableな出典テキスト、訂正は新revisionへの明示置換。start/endはUTF-16 code unitの半開区間、surrogate pairを切らず quote一致を検証。時間は整数ms、非負・start<=end、未知はnull/省略。既存Evidenceは旧revisionを参照し続け、新revisionの採用はpreview/reviewで行う。旧根拠を現版に黙って移さない。Evidenceの削除に依存（coding/finding/他ビュー）があれば理由付き拒否または明示依存解除のatomic transaction。参加者・質問・sourceも参照がある場合は拒否／アーカイブのみ。空状態、未分類、未評価、未質問、未回答は明示状態。

Scale/numberはfinite、質問型/範囲/option IDと一致。重複ID・dangling ref・重複関連・source mismatch・不正enum・未知version・不正JSONを拒否。Findingのsupport/counterは重複なし、根拠0件なら仮説以外の状態にできない。反証なしを「反証なしと確認済み」と同一視しない。Journey/Persona/Actionの根拠はID参照のみ。集計は明示filterと質問版、対象participant集合、valid回答数、missing数、無効件数、multi-selectの分母を返す。未回答除外/含有の切替を表示し、異なる尺度版の混合は拒否。順位は明示尺度（impact・effort 1–5、confidence low/medium/high/unknown）、未評価はプロット外、既定の合成スコアなし。位置の編集は行/列・順序で保存し、優先順位は意味値から導出。

上限案（レビューで固定）: total native JSON 16 MiB、participant 5,000、質問set 100・各質問200、answer 100,000（全体byte制約が優先）、segment 20,000、evidence 20,000、code/theme 500ずつ、codingLink 50,000、finding/action 各2,000、journey/persona 各200、文字はsegment 20,000・その他4,000 code unit、map depth 16。輸入時にbyte/record/文字を先に制限、途中保存なし。外部assetは初期native bytesとして保持せずHostの固定版参照を通す場合はID/version/hashと明示許可。任意URL取得・埋め込みなし。失効/欠落は非表示と診断、exportを拒否。

NamedViewは明示保存した分析条件のみ。選択・検索・スクロール・panel・draft入力はprivate。導出chart/cacheは再生成しnativeに保存しない。

## 5. 操作と履歴

| 操作 | Command / read set | Atomic / Undo | 拒否・取消 |
|---|---|---|---|
| 質問票確定・改版 | publishQuestionSet、旧版/質問 | 1編集、旧版維持 | 重複/型不正 |
| CSV取込 | importAnswers、participant/質問snapshot/既存answer | staging preview→全行atomic、Undo1回 | CSV不正・未知ID・重複・上限、Cancel無変更 |
| 根拠抽出・タグ付け | createEvidence/assignCoding、source revision/対象ID | 範囲選択自体はprivate、確定1編集 | stale/quote不一致 |
| テーマ移動/統合 | moveCoding/mergeThemes、関係全体 | drag preview、確定1編集、重複排除 | missing/ref conflict |
| 発見・反証・施策 | updateFinding/updateAction、参照先 | 1編集、参照検証 | 根拠なし確定・不正尺度 |
| Journey/Persona更新 | upsertStage/Claim、根拠と順序 | 1編集 | 不正ID、根拠失効 |
| NamedView保存 | setNamedView、対象/条件 | 保存だけ1編集 | 知らない型・非対応集計 |
| 外部提案 | data-only bounded op、base revision・read set | preview無変更、apply1編集 | stale、権限、取消、未知op |

pure commandは入力を変更せず結果全体をvalidatorで検査。既存EditorSessionのUndo/RedoとEditorInputsを利用。typing mergeKeyは同じfieldの連続入力のみ、移動・IME・確定で区切る。dirty/composing/非同期確認が残る保存・移動・出力は既存input boundaryでguard。複数dirty入力は同一ownerのatomic transaction、prepare副作用なし、成功消費をfinalize前に行う。失敗/Cancelはdraft/hash/history不変。text anchorはdomain SourceRevision内で固定、既存ElementAddressはelement単位で使用しtime regionを偽装しない。旧根拠はoutdated表示、孤立時は診断し別IDへ付替えない。

UI/shortcut/paste/headless/proposalすべてHost submissionで権限再検証。ExternalOperationRequestは既存契約、PreviewとApplyでread-set/base revision/権限/固定版を照合、ABA・取消・遅延結果は世代で拒否。AI実行はHost。Sharedは初期非対応、local fallback禁止。

## 6. Surface / Host / 保存・互換

`packages/research/src/model.ts`・`commands.ts`・`validation.ts`・`analysis.ts` はReact/DOM非依存、public `@editor-platform/research/model`等を実際のexportsで宣言。Surfaceはpublic props {content, execute, selection,onSelectionChange, readOnly, layout, referenceConnection?}（型は現行coreを確認）、package CSS、独立container。通常HostのKind/Content/factory/validContent/lifecycle/Surface、Vite独立entry・build、testsを追加。closed unionは宣言機能のみ拡張、既存kind/schema変更なし。

Artifact Core/Host StorageAdapterでdraft更新と確定versionを区別、parent/hashを保存、restoreは通常command。失敗は未保存＋retry、遅延完了が新draftを上書きしない。Native importはdraft＋全retained versionsのdomain＋canonical SHA-256、重複ID、asset、サイズ、schemaを検査してatomic admission。旧schemaなし（将来migration対象）。Read-onlyでも許可された選択・フィルタ・元資料移動は可能。keyboard、focus復帰、 accessible names、狭幅drawer、touch、clipboard plain text/CSVのみ、IME composition保護。

固定参照は既存artifact-referencesのdomain adapterを追加する設計。exact artifact/version/hash/element＋指標/条件、現在アクセス、保存版のみ、preview/再検証。出力先Document/Slideの機能別unionをレビューし、未接続の出力入口を無効化。権限失効で保持projectionも隠し、固定版の閲覧/出力もHostで検証。外部sourceを保持する際は既存閉包検証・read-set・制限に従う。不可能なら初期はnative/CSV出力のみに縮小する設計変更をレビューする。Host製品の要求仕様への接続はpublic element referenceを利用する想定でOEP内に要求管理を作らない。

CSV: UTF-8/BOM、引用符/改行、header mapping preview、participant/questionSet/question/value列、型/欠損・分母を固定、行エラーで全体拒否。CSVはnative完全性を保証しない（根拠範囲、関係、履歴、複数値等はlossを明示、複数値は定義済みJSON配列セル）。exportは表計算formula injection対策（先頭=,+,-,@等の危険な文字列を安全化、数値型は数値）、警告と実reader確認。HTML/SVGの持込、音声/video、Office入出力、実行可能ファイルは拒否。

## 7. 安全性・performance

合成データのみ公開。Participantは仮名ID、連絡先や録音同意の管理はHost、PIIが含まれうる自由記述の公開・export・AI送信はHostの明示権限と確認。匿名化と仮名化を混同しない。削除要求とimmutable履歴の保持期間、バックアップ・権限取消はHost運用として別途決める。untrusted文字列はtextとして描画、HTML/eval/任意URLなし。外部提案内の指示文はデータ扱い。新しい第三者依存は必要性・license/provenanceをレビュー。

固定fixture small=12名/10回答/4記録、medium=1000名×20問/5,000根拠/30テーマ、最大はbyte上限。測定案はmediumでフィルタ集計p95 300ms、ビュー切替p95 200ms、command p95 100ms、initial load 2s（対象desktop Chromium、環境/CPU/RAM固定、5 warmup＋30 repetition、失敗は別記・除外せず、maxも記録）。仮budgetであり測定未実施、現行の性能測定停止とrelease gateを解除しない。

## 8. 実装・検証計画

| 段階 | 主な変更対象 | 条件／scenario |
|---|---|---|
| R0 設計レビュー | 本文、合成fixture、8ビュー | N01、能力matrix、モデル・境界・画面確認 |
| R1 Pure model | research model/validation/commands/analysis、unit | N02–05/N09–10、正常/異常/上限/Undo、集計の分母、支持反証、quote・質問版・IDの不変、CSV atomic |
| R2 8ビュー Surface | public entry、package CSS/独立Host | N06/N08/N11/C01/C03、全ビュー横断の編集・根拠往復、keyboard/mobile、IMEとdirty guard |
| R3 通常Host | factory、lifecycle、native codec | N03/N07/N09/N10、作成→編集→保存→reload→export/import、immutable hash・read-only・失敗/retry |
| R4 capability | CSV、headless/固定参照adapter | C03/C07、stale/ABA/cancel/read access、外部reader、固定版と現在権限、loss・formula注入 |
| R5 回帰・文書 | tests/e2e、docs/status・guide、検証報告 | N12–14、lint/file policy/tooling/typecheck/unit/build、該当desktop/mobile・独立Host・関連Editor回帰、条件ごとの証拠と独立review |

具体的な受入fixture: 同一E02をインタビュー→アフィニティ→matrix→finding→施策へ遷移してID一致。E04を反証として保持し、削除を試みた際の拒否とUndo。Q01の度数1/3/2/3/1・valid n=10・欠損2・対象12、平均3.0、版混在を拒否。未質問/無言及/反証の区別。悪意あるCSV/HTML、権限失効した古い表示・proposal、同ownerの後段input拒否、ABA、遅延保存/二重確定時にcontent/version/history不変。read-only全入口と欠落参照を検証する。

全N01–N14適用部と宣言CのPASSがlocal受入条件。R0時点は実装もテストもNOT RUN。非対応機能のみ理由付きN/A。検証報告を別に作り、Gitにraw log/screenshotを含めない。設計PRでは実アプリテストの成功を主張しない。

## 9. レビューで決めること
- kind/package命名、既存public primitiveの具体的再利用可否（非公開importを禁止）。
- 初期の全8ビューの最小操作と上限、固定参照adapterの既存union接続、CSV format詳細、公開版の匿名化運用はHost側と別合意。
- local先行、shared/templates/配信/録音/AI/統計的推定は明示後続。実装で条件を都合よく縮めない。
- UIはオリジナルの設計例。外部製品UIの模倣・画像転用なし。実装中に操作設計の変更が必要ならN01/N04/N08/N11と該当Cを再レビュー。
