# Research Editor 設計

| 項目                    | 内容                                                                                                                                                |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Editor / kind / package | Research Editor / `research` / `@editor-platform/research-core`（pure）・`@editor-platform/research`（Surface・kind）                               |
| 版・更新日              | 2.3（2.0: 所有者の設計レビュー AR-01〜07 と追補で共通規則へ再構成。2.1–2.3: 独立レビュー9–11回目、所有者の再レビュー CR-01〜06、Codex）/ 2026-12-24 |
| 担当                    | 実装: Claude（作業役）。レビュー: 独立レビュアー（作業役と別の文脈）と Codex レビュー。受け入れ判断: リポジトリ所有者                               |
| 対象                    | [Issue #276](https://github.com/ryo0221/open-editor-platform/issues/276)                                                                            |
| 段階                    | 設計。実装・検証は未実施（[設計レビュー記録](../verification/research-editor/design-review.md)）                                                    |

[開発ガイド](../editor-development.md)・[受け入れ条件](../editor-acceptance.md)・[固定参照](../artifact-references.md)に従う。0.1（PR #277）からの変更点と理由はレビュー記録にまとめる。画面イメージ8枚（合成データ、1440×900）は [PR #277 のコメント](https://github.com/ryo0221/open-editor-platform/pull/277#issuecomment-8011680829)にあり、[生成ソース](render-mockups.py)で再生成できる（設計用の静的な絵で、実装の画面ではない。本書と食い違う場合は本書が正）。

## 1. 目的、利用者、境界

UXリサーチャー、PM、コンサルタント、業務改善担当が、質問設計、聞き取り・回答の取り込み、分類・比較、根拠付き発見、施策と検証指標の整理を一つの調査（1 Artifact）として行う。観察（原文・回答）、解釈（コード・テーマ）、発見、施策を区別し、頻度だけで重要性を断定せず、反証・少数意見・欠損・未観測を保持する。

既存Editorとの差: Dataのレコード／Chart、Documentの本文、Whiteboardのcanvas、Graphの関係だけでは、質問版と回答の対応、原文範囲と分類・発見・反証の意味、集計の分母と条件、同一IDのビュー間同期を保証できない。そのため独立した research native model を一つ持ち、8つのビューはその投影とする。ビューは別Artifactでも別正本でもない。

正常操作例: (1) 確定した質問票の回答CSVを取り込み集計する、(2) 発言範囲を選択して根拠を作りコードを付け、テーマへ分類してマトリクスで比較する、(3) 支持・反証を添えて発見を作り、施策と検証指標へ接続し、施策から原文まで遡る。
拒否例: (1) 出典範囲と引用文が一致しない根拠、確定版でない質問票への回答、選択肢にない値、(2) 古い提案の採用、読取権限を失った参照の表示、(3) 依存のある根拠の黙示削除、欠損をゼロとして数える集計、read-only中の変更。

**OEPの責務**: 入力済みデータのローカル編集、決定的な集計・判定、native検証、提案の preview/apply/reject、CSV入出力、保存版を図として渡す固定参照 adapter。
**Hostの責務**: 認証、組織・権限、永続化、録音・音声認識（文字起こし）、外部アンケートの配信・回答収集、AI実行・費用・承認、匿名化運用、PIIの扱いの判断、プロジェクト・要求管理、ファイルのダウンロード。製品固有の名称・工程は native model に入れない。公開サンプルは合成データのみ。

## 2. 再利用するものと新しく作るもの

| 必要なもの                                  | 使う既存部品（public entry）                                                                                                                                                                                                        | 新規に作るもの                   |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| 種類の登録・作成・検証・表示単位            | `@editor-platform/artifact-kinds`（`defineKind`、`display.units`）                                                                                                                                                                  | `researchKind`                   |
| Headless・外部提案・差分レビュー            | `@editor-platform/artifact-kinds/operations`（`editBatchOperations`、`entriesDiff`、conformance）                                                                                                                                   | `research.edits`                 |
| 履歴・Undo/Redo・transaction                | `@editor-platform/editor-core`（`EditorSession`、`EditorCommand`、`EditorInputs`）                                                                                                                                                  | なし                             |
| ビュー切替（IME・drag中の保留、入力の確定） | `@editor-platform/editor-ui`（`useEditorWorkspace` と `EditorWorkspaceProps`、`useEditorInput`、`CommitInput`、`IconButton`、`Menu`、`Dialog`）                                                                                     | 8ビューのナビ／狭幅の選択        |
| CSV の解析・出力と式の無害化                | `@editor-platform/structured-data/model`（`parseCsvText`、`csvField`）                                                                                                                                                              | 回答・参加者の列対応と検証       |
| 図（固定参照の投影）                        | `@editor-platform/editor-core`（`drawingSvg`、`Drawing` の shape・text）                                                                                                                                                            | 集計・発見・施策の図の配置       |
| 固定参照                                    | `@editor-platform/artifact-references`（`ReferenceAdapter`、`svgReferenceProjection`、`referenceLimits`）、`@editor-platform/reference-adapters`（`nativeReferenceAdapters`）、Playground の参照元一覧（`app/reference-source.ts`） | `researchReferenceAdapter`（§8） |
| 通常Host                                    | Playground の `hostKind`、native 保存・版・import/export（`app/native.ts`）                                                                                                                                                         | 登録と hooks                     |
| 独立Host                                    | KPIツリーと同じ形（`tests/fixtures/kpi-tree`、`vite.kpi-tree.config.ts`、`playwright.kpi-tree.config.ts`）                                                                                                                          | `tests/fixtures/research`        |

Research の共通処理の正本と、それを呼ぶ入口（詳細は §5 の規則表と §5.1）:

| 共通処理                             | 正本（`research-core`）                        | 呼ぶ入口                                                                                                          | 使う既存OEP                                                           |
| ------------------------------------ | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| 内容の検証（形・参照・証明付きID）   | `schema`・`identity`（`researchProblem`）      | kind の `validate`（全編集・提案・開く・import・保存版の読み込み）、`recordKind` の `invalidReason`（理由の表示） | `defineKind`、`canonicalJson`、`@noble/hashes`                        |
| 編集の組み立てと遷移の検査           | `edits`（`prepareResearchEdit`）・`transition` | Surface の全操作、CSV・記録の取り込み、Host の `execute`、`research.edits`（提案・headless）                      | `EditorSession`、`editBatchOperations`、`checkChange`・`checkRequest` |
| 参照の列挙・書き換え・削除           | `references`                                   | `prepareResearchEdit` の remove・rebind・mergeThemes、UI の参照件数表示                                           | なし                                                                  |
| 分析（対象・分類・互換・統計・観測） | `analysis`                                     | 8ビュー、集計CSV、固定参照 adapter、発見の検証状態                                                                | `drawingSvg`、`csvField`（形式の変換）                                |
| CSV・記録の貼り付けの意味            | `csv`・`transcript`                            | ダッシュボード・インタビューの取り込み preview                                                                    | `parseCsvText`                                                        |

作らないもの: 汎用の表・canvas・文書エンジン、第二の履歴、汎用ジョブ、独自の提案機構、保持版の照合や承認の台帳、共同編集codec、template/reuse adapter、新しい Region 型。既存の共通契約（`artifact-kinds`・`editor-core`・Playground の hooks）は変更しない。Dataの `chartSvg` は選択肢・尺度の順を並べ替え、英語の見出しを書くため使わない（§8）。

## 3. 8ビュー

共通の枠: 上部に調査名と保存状態（Hostの表示）。左に8ビューのナビ（幅 720px 未満では上部の「ビュー」選択）。中央に投影、右に選択した要素の詳細と「根拠をたどる」（幅 720px 未満では中央の下に続けて表示）。選択は要素IDで持ち、ビューを切り替えても同じIDが表示されていれば保持する。ビューの選択・検索・スクロール・開閉は content に入れない。

| View                 | 表示項目                                                                                                                                                                                                           | 代表操作（編集対象）                                                                                                                                                                                                                                                                                                                                                                                                                    | 操作後の状態                                                                                                                                                                                                                                                                   |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1 質問票             | 調査の目的、仮説、質問票の版（下書き/確定）、質問（文、型、必須、選択肢・尺度・数値範囲、関係する仮説）、回答票の件数                                                                                              | 目的の編集、仮説の追加・編集・削除、質問の追加・編集・並べ替え・削除（下書き版）、版の確定、確定版から新しい下書き版を作る                                                                                                                                                                                                                                                                                                              | 確定版は表示名のほかは変更不可（証明付きID）。回答は確定版だけを指す。新版は質問の `lineageId` と選択肢IDを引き継ぎ、文言を変えると既定で新しい系統。「前の版と同じ意味（表記の修正）」を選んだときだけ系統を保つ（§5.5）                                                      |
| 2 インタビュー       | 参加者一覧（仮名・属性）、属性の定義、インタビュー一覧、記録（発話者・時刻・原文）と記録の版、根拠の一覧とコード                                                                                                   | 属性の追加・名前変更・削除、参加者の追加・編集・削除、インタビューの追加（参加者と質問票を選ぶ。作成後は変更不可で、誤りは根拠がなければ削除して作り直す）・題名の変更・削除、記録の貼り付け（§5 の書式、preview 後に新しい記録の版）、発言範囲を選んで根拠を作る、コードの追加・名前変更・削除と根拠への付け外し、根拠のメモ・削除、旧版の根拠の付け替え                                                                               | 根拠は記録・発言・範囲・引用文から決まるID（証明付き）。インタビューの参加者・質問票は変更不可。記録の新版では旧根拠は「旧版」と表示され、付け替え（`rebind`）でだけ新しい記録へ移る（配置と発見の参照は自動で移り、確認は保たれる）                                           |
| 3 アフィニティマップ | テーマ列と根拠カード（参加者・引用・支持/反証・旧版）、未分類、発見の一覧（文、状態、支持・反証の数、反証の確認、限定条件）                                                                                        | カードをテーマへ移動（drag、またはキーボードで「移動先」選択）、別のテーマにも追加、テーマから外す、支持/反証の切替、テーマの追加・名前変更・統合・削除、テーマから発見を作る（支持・反証を初期値に入れる）、発見の文・状態・支持/反証の根拠・定量の裏付け（名前付き集計）・反証の確認・限定条件の編集、発見の削除                                                                                                                      | 1件の根拠は1テーマに1回だけ載る。移動・統合でも配置のIDは保つ。発見の支持・反証はテーマの配置と独立に保存され、作成時の初期値以外は同期しない。発見の文・限定条件・支持/反証・定量の裏付けが確認後に変わると「要再確認」と変わった点を表示し、「確認した」で確認し直す（§5.6） |
| 4 分析マトリクス     | 行=参加者、列=テーマ。セル=支持/反証/両方/言及なし/未観測（回答・記録なし）/未質問/判定不能（§6 の決定表）、根拠数、少数意見の印。属性フィルタ。列ごとの支持人数・反証人数・根拠数・言及なし・未観測・未質問の人数 | セルを選んで根拠を表示・原文へ移動、テーマの「関係する質問」を設定                                                                                                                                                                                                                                                                                                                                                                      | セル状態は導出のみ（保存しない）。人数と発言数を分けて数える                                                                                                                                                                                                                   |
| 5 集計ダッシュボード | 質問（系統）ごとの回答分布、有効・対象・欠損（理由別）・除外の件数、回答票のない参加者数、平均・中央値・最小・最大、クロス集計、自由記述回答の一覧、名前付き集計の一覧                                             | 集計条件（系統、版、属性フィルタ、クロス軸、分母）の変更、条件を名前付きで保存・名前変更・条件の更新（参照している発見の件数を表示して確定）・削除、参加者CSV・回答CSVの取り込み（preview 後に確定）、回答票の削除（誤った取り込みの訂正は削除して取り込み直す。回答の値の直接編集は回答の収集元である Host の責務として非対応）、回答の除外（理由つき）・除外解除、自由記述回答の範囲から根拠を作る、参加者CSV・回答CSV・集計CSVの出力 | 集計値は保存しない。保存されるのは名前付き集計・回答・除外                                                                                                                                                                                                                     |
| 6 ジャーニーマップ   | ステージ列×行（行動・接点・感情・課題・機会）、感情の値と根拠の種類（観察/自己申告/推定）、根拠数、対象のペルソナ                                                                                                  | ジャーニーの追加・名前変更・対象ペルソナの設定・削除、ステージの追加・名前変更・並べ替え・削除、項目の追加・編集・削除、根拠の付け外し                                                                                                                                                                                                                                                                                                  | 空欄は「記載なし」と表示（マトリクスの「未観測」とは別）。推定の項目は推定と明示                                                                                                                                                                                               |
| 7 ペルソナ           | 名前、セグメント条件、該当人数（導出）、目標・行動・ニーズ・課題・反例、限界、根拠                                                                                                                                 | ペルソナの追加・削除、名前・条件・限界の編集、主張の追加・編集・削除、根拠の付け外し                                                                                                                                                                                                                                                                                                                                                    | 該当人数は参加者から導出。セグメント外の参加者の根拠には注記。常に「仮説」と表示                                                                                                                                                                                               |
| 8 施策優先順位       | 影響×工数の図、施策一覧（発見、確信度、根拠数、指標・基準値・目標、状態）、未評価                                                                                                                                  | 施策の追加・編集・削除、発見への接続、影響・工数（1–5）・確信度・状態の設定、指標の追加・編集・削除、施策CSVの出力、「根拠をたどる」                                                                                                                                                                                                                                                                                                    | 未評価は図の外に一覧。合成スコアは作らない                                                                                                                                                                                                                                     |

「根拠をたどる」: 施策 → 発見 → 支持・反証の根拠 → 原文（インタビューの該当発言を強調）または回答（ダッシュボードの該当回答を強調）。どのビューでも同じパネルを使う。参照先が見つからない場合（壊れた内容は import で拒否されるため通常は起きない）は「見つかりません」と表示し、他の要素へ結び直さない。

## 4. 能力matrix

| 能力                                     | 状態                  | 範囲／理由                                                                                                                                                                                                                                                                                                                  |
| ---------------------------------------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Viewer / local編集                       | 実装予定              | 8ビュー、N01–N14                                                                                                                                                                                                                                                                                                            |
| Text編集・IME                            | 実装予定（C01）       | plain text の入力欄（`useEditorInput`）。Playwright の合成 composition（Chromium）と、OS の日本語IME（Windows の Microsoft IME と Chromium 系ブラウザー、所有者の端末で作業役が操作して確認）を別々に記録する。その環境で確認できなければ所有者に確認を依頼し、NOT RUN のまま受け入れない。macOS・モバイルのIMEは宣言しない |
| Selection                                | 実装予定              | 要素のアドレス単位の選択（§5.7、`ElementAddress` の `elementId` と親の範囲 `pageId`。Host へ通知）。発言内の範囲は native の Evidence が持ち、`ElementAddress` の region には入れない                                                                                                                                       |
| Annotation（共通コメント）               | 非対応                | 根拠範囲は domain model が持つ。Hostのコメント欄は無効（`comments:false`、`commentsButton:'disabled'`）                                                                                                                                                                                                                     |
| 外部提案 / headless                      | 実装予定（C03）       | `research.edits`（§7、1提案に1つ）。UIと同じ `buildResearchEdit`（K1 の理由付き拒否を含む）と、既存の `validate`（K1）・`checkChange`（K3）を提案の準備時に通す（§5.1）。preview無変更、apply時に `recheckPrepared` と base revision・権限を再検証、1 Undo                                                                  |
| Shared editing                           | 非対応                | shared入口を登録しない（`sharedSessions:false`）。codecが必要で今回の範囲外                                                                                                                                                                                                                                                 |
| Template / linked reuse / token          | 非対応                | `nativeReuse:()=>false`、template domain に登録しない。再利用の単位が未定                                                                                                                                                                                                                                                   |
| Native JSON                              | 実装予定（N10）       | schema 1、draft と全保持版それぞれを K1 で検証（証明付きIDにより版をまたぐ照合は不要）                                                                                                                                                                                                                                      |
| 外部形式                                 | 実装予定（C07）       | UTF-8 CSV。取り込み: 参加者、回答。出力: 回答、集計表、施策。Office・音声・動画・PDF・xlsx は非対応                                                                                                                                                                                                                         |
| 固定参照（成果物間）                     | 実装予定              | 保存版を図として Document・Slide・Design・Whiteboard へ（既存の固定参照 UI）。更新連動（follow）と値の引用は非対応                                                                                                                                                                                                          |
| 他Artifactを根拠にする（参照を受ける側） | 非対応                | 根拠の出典は同じ調査内の記録と回答だけ。外部ファイルは Host が記録・回答として取り込む。Issue の「既存Editorへの参照は固定版/権限を既存契約で解決」は、Research が参照元となる固定参照（下の行）に既存契約を使うことと解釈する                                                                                              |
| React/TSX bridge、大容量asset、offline   | 非対応                | 登録しない。録音などの大容量は Host                                                                                                                                                                                                                                                                                         |
| Browser                                  | 実装予定（C10の範囲） | desktop Chromium・mobile viewport（Playwright）・keyboard/focus。実機、他browser、screen reader は宣言しない                                                                                                                                                                                                                |

## 5. 共通規則（編集・同一性・参照・検証状態・分析の正本）

2.0 で、個別の操作ごとの条件分岐を、次の5つの共通規則に置き換えた。各規則は `research-core` の一つのモジュールが正本で、UI・CSV・独立Host・通常Host・提案・headless・native import・restore はその同じ関数を呼ぶ。Host・Surface・参照 adapter は Research の業務規則を再実装しない。

| 規則                    | 正本（`research-core`）                                                                                                        | 何を決めるか                                                                                                                                            | 失敗時                                                                                                                                                                                                                                                                                                                                                                               | 再利用する既存OEP                                                                                                                                                                    |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| K1 内容の形と参照       | `schema.ts` の要素表 `RESEARCH_ENTITIES` と `researchProblem(content)`                                                         | 各要素の型、上限、参照先と不変条件、**証明付きID**（K2）の照合。1つの content だけで決まる                                                              | 理由（要素とID）を返し、編集・取り込み・保存・復元を無変更で拒否。規則の本体は `researchProblem(content)`（問題があれば要素・ID・理由、なければ `undefined`）の1つだけで、既存の型に合わせる薄い adapter を2つ置く: `isResearchContent(c)`（type guard、`researchProblem(c) === undefined`、kind の `validate`）と `assertResearchContent(c)`（理由を `ResearchError` として throw） | `defineKind` の `validate`（boolean の type guard、全経路で呼ばれる）、`canonicalJson`（`artifact-core`）、`@noble/hashes` の同期 SHA-256（`bim-core`・`animation-core` と同じ依存） |
| K2 同一性               | `identity.ts`（`certifiedId`）と要素表の「同一性」列                                                                           | 観察データ（確定版の質問票、回答票、インタビュー、記録、根拠）の ID を不変の値から計算する。同じ ID なら全版で同じ値                                    | K1 の一部として拒否                                                                                                                                                                                                                                                                                                                                                                  | なし（Research の要素表だけ）                                                                                                                                                        |
| K3 編集前後の遷移       | `transition.ts` の `researchTransitionProblems(before, after)`                                                                 | 1つの content だけでは決まらない少数の規則（T1–T3）。提案全体・UI の1編集の開始と終了の content で検査                                                  | 理由を返し、1編集・1提案を丸ごと拒否                                                                                                                                                                                                                                                                                                                                                 | `KindOperations.checkChange(before, after)`、1提案を1つの `research.edits` にする `checkRequest`                                                                                     |
| K4 参照の列挙と書き換え | `references.ts`（`referencesTo`、`rewriteReferences`、`removeEntity`）                                                         | 要素表の参照列から、参照の一覧・件数表示・削除時の連鎖/外す/拒否・付け替え・統合を一つの関数で行う                                                      | 拒否の理由に参照元を列挙                                                                                                                                                                                                                                                                                                                                                             | なし                                                                                                                                                                                 |
| K5 分析と発見の検証状態 | `analysis/`（`population`、`classifyAnswer`、`compatibility`、`statistics`、`observation`、`resolveEvidence`、`findingBasis`） | 対象集合、回答の分類、質問の互換、有限の統計値、マトリクスの観測状態、根拠の解決、発見の確認の有効性。型付きの結果を返し、表示・CSV・図は形式だけを変換 | 0件・非互換・集計不能は型付きの結果（`null` や理由）で返し、例外にしない                                                                                                                                                                                                                                                                                                             | `drawingSvg`、`csvField`（形式の変換だけ）                                                                                                                                           |

原子的な確定（1編集=1 transaction・1 Undo、1提案=1 command）は既存の `EditorSession` と `prepareOperations` がそのまま行い、Research は第二の履歴や提案実行機構を持たない。

### 5.1 入口ごとの検査

| 入口                                                      | 通る規則                                                                                                                                                                                                                                                                                                           | 段階                                                                                                               | 失敗時の状態                                                                                                                                                                                                                                                                      |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| UI の操作（8ビュー）                                      | `prepareResearchEdit(content, edits)`（`buildResearchEdit` で K4 により編集を組み立て K1 を理由付きで検査し、開始と終了に K3。返す command は §5.8 の stale 検査つき）                                                                                                                                             | command の作成時（実行前）                                                                                         | 実行しない。理由を入力の近くに表示。content・Undo・保存版・選択は変わらない                                                                                                                                                                                                       |
| CSV・記録の貼り付け                                       | 解析（`csv.ts`・`transcript.ts`）→ 同じ `prepareResearchEdit`                                                                                                                                                                                                                                                      | preview の作成時。確定は preview と同じ command（§5.8 の stale 検査で、preview 後に content が変わっていれば拒否） | preview に理由（行・列）を表示し、確定できない。preview 後の変更では「内容が変わりました。preview を作り直してください」。Cancel は無変更                                                                                                                                         |
| 独立Host・通常Host（Surface の `prepareEdit`・`execute`） | Surface は表示している `content`（preview・入力を始めた時点の content）で `prepareEdit(edits)`（＝`prepareResearchEdit`）を呼び、できた command を preview と一緒に保持して、確定時にその command を Host の `execute(command)` に渡す（KPIツリーの `prepareEdit` と同じ分け方）。Host は command を準備し直さない | 準備時と実行時                                                                                                     | 準備時の拒否は理由の文字列。実行時に content が変わっていれば command が `stale-edit` を throw し、Host は「内容が変わりました。もう一度操作してください」と表示して無変更                                                                                                        |
| 外部提案・headless                                        | `prepareOperations`（既存）: `checkRequest`（`research.edits` が高々1つ）→ `buildResearchEdit`（UI と同じ組み立てと K1。不正なら理由を throw し、提案は `command-failed` とその理由で拒否）→ `validate`（`isResearchContent`、同じ K1）→ `checkChange`（K3）                                                       | 提案の準備時（preview より前）。採用直前に `recheckPrepared` で同じ検査をやり直す                                  | 準備時に拒否（preview を出さない）。採用時の再検査で拒否なら採用せず無変更                                                                                                                                                                                                        |
| native import・開く                                       | Playground の既存経路が draft と全保持版それぞれに `validate`（`isResearchContent`）を行う（`app/records.ts`・`app/import-artifact.ts`）。Research は `invalidReason` に3つ目の薄い adapter `researchInvalidReason(c)`（`researchProblem` の理由を文字列にしたもの）を登録する                                     | 取り込み・読み込み時                                                                                               | Artifact を開かない。native import は draft・保存版のどちらの不正も理由（要素とID）を表示（`import-artifact.ts` は不正な content に `invalidReason` を使う）。保存済みの Artifact を開くときの保存版の不正は既存 Host の一般的な文言（`records.ts` の既存の制限。検証報告に記載） |
| 版の確定                                                  | draft は既に K1 を満たしている（全編集が K1 を通る）。`beforeVersion` は使わない                                                                                                                                                                                                                                   | —                                                                                                                  | —                                                                                                                                                                                                                                                                                 |
| restore                                                   | 保存版は開く時に K1 を通り、凍結されている。`restore` hook は登録しない。編集ではないので K3 は適用しない                                                                                                                                                                                                          | —                                                                                                                  | —                                                                                                                                                                                                                                                                                 |
| Undo・Redo                                                | 既存の履歴が以前の content に戻す。以前の content は K1 を満たしていたので検査しない                                                                                                                                                                                                                               | —                                                                                                                  | —                                                                                                                                                                                                                                                                                 |
| 固定参照の作成・表示                                      | 参照 adapter が保存版の content を読み、`aggregate`・`findingBasis` の結果を図にする（K5）。保存版は K1 を通ったもの                                                                                                                                                                                               | 参照の作成・描画時                                                                                                 | `missing-target`・`error`・`unsupported`（§8）                                                                                                                                                                                                                                    |

K2 により、ID が同じ要素は版・draft・入口に関係なく同じ不変の値を持つ。そのため 1.1 までの「保持版との照合」（`assertResearchHistory`、`prepareResearchEdit` の `retainedVersions`、`beforeVersion`・`restore` での照合）はなくなり、UI と提案で検査が分かれることも、採用した draft が後で保存できなくなることもない。

### 5.2 Native model（schema 1）

```ts
interface ResearchContent {
  schemaVersion: 1;
  study: {
    title: string;
    purpose: string;
    hypotheses: { id; text }[];
    attributes: { key; label }[];
  };
  questionSets: QuestionSet[];
  participants: Participant[];
  responses: Response[];
  exclusions: Exclusion[];
  interviews: Interview[];
  transcripts: Transcript[];
  evidence: Evidence[];
  codes: { id; label }[];
  themes: { id; label; questionLineageIds: string[] }[];
  placements: { id; evidenceId; themeId; stance: 'supports' | 'counters' }[];
  findings: Finding[];
  journeys: Journey[];
  personas: Persona[];
  actions: Action[];
  namedViews: NamedView[];
}
interface QuestionSet {
  id;
  label; // 表示名（確定後も変更可）
  state: 'draft' | 'published';
  supersedesId?: string; // 確定版の質問票
  questions: Question[];
}
interface Question {
  id; // 質問票の中で一意
  lineageId; // 同じ意味の質問の系統（§5.5）
  sameMeaning?: string; // 前の版から文言を変えたが意味は同じ、という明示の確認。確認した（前の文言, 今の文言）の hash
  text;
  required: boolean;
  hypothesisIds: string[];
  type: 'text' | 'single' | 'multi' | 'scale' | 'number';
  options?: { id; label }[]; // single・multi のみ（2–50件、ID は質問の中で一意）
  scale?: { min: number; max: number; minLabel?: string; maxLabel?: string }; // 整数、1 <= max-min <= 10
  range?: { min?: number; max?: number; unit?: string }; // number のみ
}
interface Participant {
  id;
  pseudonym;
  attributes: Record<string, string>;
}
interface Response {
  id; // 証明付き
  key: string; // 回答票の外部キー（CSV の response_key。同一性の値の一部）
  participantId;
  questionSetId; // 確定版
  answers: Answer[]; // 質問ごとに高々1件
}
type Answer = { questionId } & (
  | { value: string | number | string[] } // text: 空白だけでない文字列 / single: 選択肢ID / scale・number: 数値 / multi: 選択肢IDの配列（1件以上、重複なし）
  | { missing: 'skipped' | 'not-applicable' | 'unknown' }
);
interface Exclusion {
  id;
  responseId;
  questionId;
  reason: string;
} // 回答の除外（解釈）。回答そのものは変えない
interface Interview {
  id; // 証明付き
  key: string; // インタビューの外部キー（UI が作る）
  participantId;
  questionSetId?: string; // 確定版。聞いた質問を固定する
  title; // 変更可
}
interface Transcript {
  id;
  interviewId;
  supersedesId?: string;
  segments: Segment[];
} // id は証明付き
interface Segment {
  id;
  speaker: 'participant' | 'interviewer';
  label: string;
  startMs?: number;
  endMs?: number;
  text;
} // id は記録の中で一意
interface Evidence {
  id; // 証明付き（出典と anchor から計算）
  codeIds: string[]; // 変更可
  note: string; // 変更可
  anchor?: string; // rebind で作られた根拠だけ: 元の根拠の観察キー（§5.6）
  source:
    | { kind: 'segment'; transcriptId; segmentId; start; end; quote }
    | { kind: 'answer'; responseId; questionId; start; end; quote };
}
interface Finding {
  id;
  statement;
  qualification: string; // 限定条件
  themeIds: string[];
  supportIds: string[];
  counterIds: string[];
  viewIds: string[]; // 定量の裏付けとして参照する名前付き集計
  claim: 'hypothesis' | 'supported'; // 利用者の主張。表示する状態は §5.6 で導出
  confirmed?: FindingBasis; // 「確認した」時点の確認の基準（§5.6）
}
interface FindingBasis {
  statement: string;
  qualification: string;
  claim: string;
  support: string;
  counter: string;
  quantitative: string;
} // 各要素の hash（§5.3 と同じ canonicalJson＋SHA-256 の base64url）
interface Journey {
  id;
  label;
  personaId?: string;
  stages: { id; label }[];
  entries: JourneyEntry[];
}
interface JourneyEntry {
  id;
  stageId;
  lane: 'action' | 'touchpoint' | 'emotion' | 'pain' | 'opportunity';
  text;
  note: string; // inferred のとき推定の理由
  emotion?: -2 | -1 | 0 | 1 | 2;
  basis: 'observed' | 'self-reported' | 'inferred';
  evidenceIds: string[];
}
interface Persona {
  id;
  name;
  criteria: { attribute; values: string[] }[];
  claims: {
    id;
    kind: 'goal' | 'behavior' | 'need' | 'pain' | 'counterexample';
    text;
    evidenceIds: string[];
  }[];
  limitations: string;
}
interface Action {
  id;
  title;
  findingIds: string[];
  impact?: 1 | 2 | 3 | 4 | 5;
  effort?: 1 | 2 | 3 | 4 | 5;
  confidence: 'low' | 'medium' | 'high' | 'unknown';
  rationale;
  state: 'idea' | 'planned' | 'testing' | 'done' | 'dropped';
  measures: {
    id;
    name;
    unit;
    baseline?: { value: number; basis: 'measured' | 'estimated' };
    target?: number;
  }[];
}
interface NamedView {
  id;
  label;
  lineageId;
  questionSetIds: string[];
  filters: { attribute; values: string[] }[];
  crossBy?: { attribute: string } | { lineageId: string };
  base: 'valid' | 'target';
}
```

数値は finite で、回答・指標の数値は絶対値 10^12 以下（K5 の統計値を有限に保つため）。時刻は整数ms、非負、`startMs<=endMs`。文字数上限: 発言 20,000、その他の文字列 4,000（UTF-16）。件数上限: 参加者 5,000、質問票 100（各質問 200）、回答票 20,000（回答の合計 200,000）、除外 200,000、インタビュー 2,000、記録 4,000（1記録の発言 5,000、発言の合計 100,000）、根拠 20,000、コード・テーマ各 500、配置 50,000、発見・施策各 2,000、ジャーニー・ペルソナ各 200。native content の JSON は 16 MiB 以下。超過は保存・取り込み前に拒否し、途中保存しない。未知の field・schema・型は拒否。Host の native artifact（draft と全保持版）は 64 MiB（`hostNativeArtifactByteLimit`）、固定参照の参照元は保存版 2 MiB・JSON 150,000 要素以下（`referenceLimits`）で、超えるものは既存の Host が拒否する（§8）。

### 5.3 要素表（同一性・変更可能な値・参照・削除）

ID は `^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$`（先頭は英数字。CSV の式の無害化で `-` 始まりが変わらないため）。`.` を含む ID は**証明付きID**だけが使う: `<接頭辞>.<sha256(canonicalJson({kind, 同一性の値}))の先頭16 byte の base64url（22字）>`（接頭辞 `qs`・`rs`・`iv`・`tr`・`ev`）。hash の入力は保存形式の一部として固定する: `canonicalJson`（`artifact-core`）の UTF-8 で、`kind` は接頭辞と同じ文字列、同一性の値は要素表の列の field 名そのまま（確定版の質問票は `{kind:"qs", state, supersedesId, questions}`、回答票は `{kind:"rs", key, participantId, questionSetId, answers}` など。省略された任意 field は含めない）。試験ベクトル（入力と期待 ID）を unit に置き、変更は schema の変更として扱う。hash する配列の順は正規化する: 回答票の `answers` は質問票の質問の順、multi の値は選択肢の定義順で、K1 はこの順でない content を拒否し、CSV の取り込みと `buildResearchEdit` の put は入力の順に関係なくこの順に並べる（行の順が違う同じ回答票は同じ ID）。証明付きIDは command が同一性の値から計算し、K1 はすべての content で計算し直して一致を確かめる（不一致・`.` を含む自由IDは「IDが内容と一致しません」で拒否）。自由IDは UI・提案が `crypto.randomUUID()` などで作る（`.` を含まない）。ID は top-level の要素と、ステージ・項目・主張・指標・仮説で Artifact 内一意。質問は質問票の中、選択肢は質問の中、発言は記録の中で一意（確定版から作った下書きは質問IDを引き継げる。回答・除外・根拠は（回答票, 質問ID）で指すので版をまたいでも曖昧にならない）。属性キーは `^[a-z][a-z0-9_]{0,31}$` で、`participant_id`・`pseudonym` は使えない。回答票の `key` とインタビューの `key` はそれぞれの collection の中で一意（1–64字）。

| 要素（collection）   | ID            | 同一性の値（変えると別の要素）                     | 変更できる値                      | 参照（参照先: 削除時）                                                                                                                                              |
| -------------------- | ------------- | -------------------------------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 下書きの質問票       | 自由          | 種類だけ                                           | すべて                            | `supersedesId`→確定版: 拒否                                                                                                                                         |
| 確定版の質問票       | 証明付き `qs` | `state`、`supersedesId`、`questions` の全体        | `label`                           | `supersedesId`→確定版: 拒否。質問の `hypothesisIds`→仮説: 拒否                                                                                                      |
| 参加者               | 自由          | 種類だけ                                           | すべて                            | 属性のキー→`study.attributes`: 拒否                                                                                                                                 |
| 回答票               | 証明付き `rs` | `key`、`participantId`、`questionSetId`、`answers` | なし（除外は別の要素）            | 参加者: 拒否。確定版: 拒否                                                                                                                                          |
| 除外                 | 自由          | 種類だけ                                           | すべて                            | 回答票: 連鎖して削除                                                                                                                                                |
| インタビュー         | 証明付き `iv` | `key`、`participantId`、`questionSetId`            | `title`                           | 参加者: 拒否。確定版: 拒否                                                                                                                                          |
| 記録                 | 証明付き `tr` | `interviewId`、`supersedesId`、`segments` の全体   | なし                              | インタビュー: 連鎖して削除。`supersedesId`→同じインタビューの記録: 連鎖して削除（インタビューの削除と一緒にだけ消える）                                             |
| 根拠                 | 証明付き `ev` | `source`、`anchor`（付け替えの元。§5.6）           | `codeIds`、`note`                 | 記録または回答票: 拒否。`codeIds`→コード: 外す                                                                                                                      |
| コード・テーマ       | 自由          | 種類だけ                                           | すべて                            | テーマの `questionLineageIds`→系統（どれかの質問票）: 拒否                                                                                                          |
| 配置                 | 自由          | 種類だけ                                           | すべて                            | 根拠: 拒否（「参照も外して削除」では連鎖）。テーマ: 連鎖して削除                                                                                                    |
| 発見                 | 自由          | 種類だけ                                           | すべて（確認の基準の規則は §5.6） | `supportIds`・`counterIds`→根拠: 拒否（「参照も外して削除」では外す）。`themeIds`→テーマ: 拒否。`viewIds`→名前付き集計: 拒否                                        |
| ジャーニー・ペルソナ | 自由          | 種類だけ                                           | すべて                            | `personaId`→ペルソナ: 拒否。`criteria.attribute`→`study.attributes`: 拒否。`evidenceIds`→根拠: 拒否（「参照も外して削除」では外す）。`stageId`→同じジャーニー: 連鎖 |
| 施策                 | 自由          | 種類だけ                                           | すべて                            | `findingIds`→発見: 拒否                                                                                                                                             |
| 名前付き集計         | 自由          | 種類だけ                                           | すべて                            | 系統・確定版・属性: 拒否                                                                                                                                            |

- **同一性の意味**: 証明付きIDの要素は、どの版・draft・入口でも同じIDなら同じ同一性の値を持つ（観察データの改変は、どの経路でも ID の不一致になる）。回答の値の訂正、記録の訂正、質問票の改訂は、新しい同一性の値を持つ新しい要素（新しいID）として表す。回答票の訂正は「削除して取り込み直す」（同じ `key` でもよい。回答が違えば ID も違う）、記録の訂正は新しい記録（`supersedesId`）、質問票の改訂は新しい下書き版。自由IDの要素は種類だけが同一性で、変更できる値の制限はない（同じIDの put で何を変えてもよい）。版をまたいだ同一性も主張しない（各版の中で参照が完結する。他の成果物の固定参照は保存版の図を持つので結び直しは起きない）。
- **根拠の重複**: 根拠の `source`（種類、記録または回答票、発言または質問、`start`、`end`）は content の中で一意（K1。`anchor` の有無に関係しない）。UI と `buildResearchEdit` は同じ出典の根拠を出典で探し、UI では既存の根拠を選択し、put で同じ出典の根拠を新規に作ろうとすると「既にあります」で拒否する。`rebind` で付け替え先に既に根拠がある場合は §7 の統合になる。
- **下書きの確定**: 下書きの質問票（自由ID）を確定すると、同じ内容の確定版（証明付きID）に置き換わる。下書きは参照されないので（回答票・インタビュー・名前付き集計・`supersedesId` は確定版だけを指す）置き換えで参照が壊れない。下書きの ID と確定版の ID は形が違うので重ならない。
- **参照の不変条件（K1）**: 参照先が存在する。重複なし。質問票の `supersedesId` は循環せず、1つの質問票を置き換える版は高々1つ。参加者×確定版で回答票は1件。回答の値は型・選択肢・尺度・範囲に一致。除外は回答票×質問で1件で、回答のある質問だけ。根拠の出典は `speaker:'participant'` の発言、または text 型の回答。範囲は UTF-16 単位の半開区間 `0<=start<end<=長さ`、surrogate pair を切らず、`quote` が範囲の文字列と一致。根拠のある回答は除外できない。配置は (evidenceId, themeId) で一意。発見の支持と反証に同じ根拠を入れない。反証があって `claim:'supported'` なら `qualification` は空にできない。1つのインタビューの記録は1本の鎖（根は1つ、各記録を置き換える記録は高々1つ）で、鎖の末尾が「現在の記録」。ジャーニーの `emotion` は `lane:'emotion'` に必須で他の lane には置けず、`observed`・`self-reported` は根拠1件以上、`inferred` は `note` が空にできない。ペルソナ条件・名前付き集計のフィルタの values は1件以上・重複なし。テーマの系統はどれかの質問票にある。名前付き集計: `questionSetIds` は1件以上・重複なしの確定版、対象の系統は選んだすべての版にある（§5.5 の互換）。`crossBy` があれば対象は single・scale・multi で、`crossBy.lineageId` は対象と別の single・scale の系統で選んだすべての版にあり、`crossBy.attribute` は `study.attributes` にある。これらは名前付き集計の保存時に K1 で拒否するので、保存された名前付き集計で集計できない理由は §6 の `overlap` だけ。質問の系統の規則は §5.5。
- **記録の貼り付け書式**（`transcript.ts`）: 1行に1発言: `[時刻] 話者: 本文`。時刻（`h:mm:ss` または `mm:ss`）は省略可で、ある場合は `startMs`。`話者:` も省略可（コロンは半角 `:` と全角 `：` のどちらでもよい）。話者が `I`・`インタビュアー`・`Interviewer` なら `speaker:'interviewer'`、それ以外は `participant`（`label` に話者名を保持、省略時は空）。`話者:` のない行は直前の発言の続き（改行で連結）。空行は無視。発言IDは記録の中の通し番号（`s1`、`s2`…）。preview で発言の件数と話者の内訳を見せてから確定する。発言0件・上限超過は拒否。
- **削除（K4 の `removeEntity`）**: 表の「削除時」に従う。連鎖は参照元も削除、外すは参照元の配列から ID を除く、拒否は参照元を列挙して拒否する。「参照も外して削除」（根拠だけ）は、拒否の参照のうち括弧で示したものを連鎖・外すとして扱う。外した結果が K1 を満たさない場合（根拠が0件になる観察・自己申告のジャーニー項目など）は、その項目を示して拒否する。仮説・属性も同じ表の参照で拒否する（属性の名前変更は自由）。

### 5.4 遷移の規則（K3、`researchTransitionProblems(before, after)`）

1つの content だけでは決まらない規則は次の3つだけ。UI の1編集と1提案（1つの `research.edits`）の開始 `before` と終了 `after` の content で検査する（途中の要素の順や分割には依存しない）。restore・Undo・Redo は編集ではないので適用しない。

- T1 新しい根拠: `after` にあって `before` にない根拠の出典が記録なら、その記録はインタビューの現在の記録（鎖の末尾）でなければならない（置き換えられた記録には新しい根拠を作れない。既存の旧版の根拠は有効なまま）。
- T2 確認の書き込み: 発見の `confirmed` と質問の `sameMeaning` に値を書く（新しく設定する・別の値にする）のは `confirm`・`confirmSameMeaning` の編集だけ。根拠の `anchor` は `rebind` だけが作る（同一性の値なので後から変わらない）。`buildResearchEdit` は、put がこれらの field を、その編集を適用する時点の working content（同じ一括の前の要素を適用した後。要素がなければ値なし）と違う値にすることを拒否する。put はこれらの field を省略すれば working の値を保ち、`confirmed`・`sameMeaning` を明示的に外す（`null` を書く）ことはできる（外すと「要再確認」・新しい系統の扱いになる）。`confirm` は適用する時点の `findingBasis` を書くので、同じ一括の後の要素で意味が変われば結果は「要再確認」になる（拒否しない）。T2 は編集の規則で、import した content の値は K1 の形の検査だけを受ける（hash は誰でも計算できるので、確認は改ざんの防止ではない）。提案・headless・UI は同じ `buildResearchEdit` を通り、`content.patch` はない。確認は Editor 内の意味上の確認で、Host の人間の承認や認証を保証するものではない。
- T3 記録の保持: `before` の記録は、そのインタビューが `after` にある限り `after` にもある（記録の単独の削除はできない）。

### 5.5 質問の系統と互換（K1・K5 `compatibility`）

- 系統（`lineageId`）は「同じ意味の質問」を表す。1つの系統は、`supersedesId` でつながる1本の版の鎖の中にだけ現れる（鎖をまたいで同じ系統を使えない）。各版の中では一意。
- 鎖の中で、系統が前に現れた最も近い版の質問と比べ、**構造**（`type`、選択肢IDの集合、尺度の min/max、数値の unit）が違えば、その系統は使えない（新しい系統にする）。**文言**（`text`、選択肢の label、尺度の端の label）が違う場合は `sameMeaning` がなければならず、その値は（比べた版の文言、この質問の文言）の hash と一致しなければならない（K1）。確認後に文言をさらに変えると一致しなくなり、K1 で拒否される（確認し直すか新しい系統にする）。`sameMeaning` を書けるのは `confirmSameMeaning` の編集だけ（T2）。`sameMeaning` は系統の前の版があり文言が違う質問にだけ置ける（K1）。文言が同じに戻った、新しい系統にした、前の版がない質問では外す（UI と `buildResearchEdit` の put が自動で外す。外すことは T2 で許される）。確定版から下書きを作るときは継承した質問の `sameMeaning` を外す（下書きと前の確定版の文言は同じなので不要）。さらに、尺度の端の label が入れ替わっている、またはある選択肢の label が別の選択肢IDの以前の label と同じになっている（意味の入れ替え）場合は、`sameMeaning` があっても拒否する。入れ替えの検出は鎖の中のその系統のすべての以前の版と比べる（2段階の入れ替えも検出）。ただし検出は表記の一致に基づく補助で、意味の同等の保証は利用者の明示の確認（`sameMeaning`）による。
- UI: 確定版から作った下書きで継承した質問の文言を変えると、既定で新しい系統になる（集計は分かれる）。「前の版と同じ意味（表記の修正）」を選んだ場合だけ系統を保ち、文言の put と `confirmSameMeaning` を1編集で行う。選択時に前の版の文言と並べて表示する。提案・headless も同じ K1 を通る。
- 互換（集計できる版の組）: 選んだすべての版がその系統を持つ（ない版があれば「選んだ版に質問がありません」）。上の規則により、同じ鎖の同じ系統は構造が同じで、文言の違いは確認済み。名前付き集計は系統と `crossBy.lineageId` の互換を K1 で検査する（`compatibility` は質問票の内容だけで決まる静的な規則で、参加者・回答を見ない）。同じ参加者が選んだ複数の版に回答している重複は、回答の追加で後から起こる実行時の条件なので K1 の不変条件にしない。`aggregate` が `population(filters)` で対象を決めた後、対象の参加者だけで重複を調べて `{status:'overlap', participantIds}` を返す（§6）。フィルタの外の参加者の重複は影響しない。
- 表示に使う定義は、選んだ版のうち `questionSets` の配列で最後の版の定義。

### 5.6 発見の検証状態（K5 `findingBasis`）

発見の意味を作る6つの要素の hash を、現在の content から計算する: `statement`、`qualification`、`claim`、`support`（支持の根拠の観察キーの集合）、`counter`（反証の観察キーの集合）、`quantitative`（`viewIds` の各名前付き集計の条件と §6 の集計結果）。**観察キー**は根拠の実体の ID: 根拠の `anchor` があればそれ、なければ根拠自身の ID（出典＝記録・発言・範囲・引用文から決まる証明付きID）。同じインタビューの別の発言にある同じ引用文、別の参加者の同じ引用文は、どれも別のキーになる（文字列の一致では同じにしない）。版をまたいで同じ観察とみなすのは、明示の付け替え（§7 `rebind`）だけ: `rebind` が作る新しい根拠は `anchor` に元の根拠の観察キーを持つ（同一性の値に含まれ、`anchor` を書けるのは `rebind` だけ。T2）。こうして付け替えでは観察キーが変わらず確認が保たれ、それ以外の差し替えは観察キーが変わり「要再確認」になる。

- 「確認した」（UI のボタン、または `confirm` の編集）は `confirmed` に現在の `findingBasis` を入れる（T2）。それ以外の編集は `confirmed` を変えない。
- 表示する状態（導出、保存しない）: `confirmed` が現在の `findingBasis` と一致し、`claim:'supported'` かつ支持1件以上なら「根拠で支持（確認済み）」。`claim:'supported'` で、`confirmed` がない・一致しない・支持0件なら「要再確認」と、一致しない要素（文、限定条件、支持の根拠、反証の根拠、定量の条件・結果）を表示する。`claim:'hypothesis'` は「仮説」。反証の欄は「反証 n件」「反証を確認済み（反証なし）」「反証を確認済み」「反証は未確認」（`confirmed` が一致しない、またはない）を区別する。
- 固定参照・施策優先順位・根拠をたどるは、この導出した状態を使う。表示だけの変更（テーマの名前、並び、`themeIds`）は確認を外さない。

### 5.7 要素のアドレス（選択・参照解決・差分・表示単位）

`research-core` の `addressOf(content, target)` と `resolveAddress(content, address)` だけがアドレスを作り・解く。選択（`onSelection`）、根拠をたどる、提案の差分、表示単位、固定参照の対象はこの関数を使い、ビューごとの文字列規則を作らない。既存の `ElementAddress`（`elementId` と、ページの中でだけ一意な ID の範囲 `pageId`）の範囲で表す。

| 対象                                                                  | `pageId`    | `elementId` |
| --------------------------------------------------------------------- | ----------- | ----------- |
| top-level の要素、仮説、ステージ・項目・主張・指標（Artifact 内一意） | なし        | その ID     |
| 質問                                                                  | 質問票の ID | 質問 ID     |
| 発言                                                                  | 記録の ID   | 発言 ID     |
| 回答                                                                  | 回答票の ID | 質問 ID     |

- 選択は1つの範囲（同じ `pageId`）のアドレスだけを持つ（Playground の `SurfaceSelect(ids, region?, pageId?)` に1回で渡せる形）。範囲をまたぐ複数選択はしない。選択はアドレスで持つ。ビュー切替・再読込・Undo/Redo の後は `resolveAddress` で同じ対象を探し、なければ選択を外す（別の対象に結び直さない）。
- ID が変わる編集の後の選択: `publish` は下書きのアドレスを確定版のアドレス（同じ質問 ID）へ、`rebind` は元の根拠を新しい根拠（または統合先）へ移す。`buildResearchEdit` が「古いアドレス→新しいアドレス」の対応を command と一緒に返し、Surface はそれで選択を移す。対応のない削除は選択を外す。
- 発言内の範囲は Evidence の `source` が持ち、`ElementAddress` の region には入れない（§4）。

### 5.8 command の境界（stale の拒否）

`prepareResearchEdit` と `buildResearchEdit` が返す command は KPIツリーの `prepareKpiEdit` と同じ形: `withCommandReads(immutableCommand('research.edits', …), { content: ['*'] })` で、準備した時点の content の `canonicalJson` を持ち、適用時の live content と違えば `stale-edit` で throw して何も変えない。こうして UI の操作・CSV と記録の貼り付けの preview・Host の `execute`・提案（`prepareOperations` も検査した同じ結果だけを適用し、採用直前に `recheckPrepared`）のすべてで、準備後に別の編集・Undo・restore・提案の採用があれば確定を拒否する。同じ preview の二度目の確定も、1回目で content が変わっているので拒否される。拒否の後は preview を作り直す。ビューごとの競合防止は作らない。

## 6. 分析の定義（K5、決定的、保存しない）

全ビュー・CSV・固定参照は次の関数の結果を使い、同じ判断を別に実装しない。結果は型付きで、値がないことは `null`、集計できないことは理由で表す（NaN・Infinity を返さない）。表示層は `null` を画面と図で「—」、CSV で空欄に変換する。件数0（`0`）と、分母が1以上で件数0の割合（`0.0%`）は値として表示し、分母が0の割合（`null`）と区別する。

| 関数                                      | 入力                               | 結果                                                                                                                                                                                                                                  | 使う場所                                                         |
| ----------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `population(content, filters)`            | 属性の条件                         | 参加者の集合（未設定の属性は条件に合わない。1つの条件の値は「いずれか」、複数の条件は「すべて」）                                                                                                                                     | ダッシュボード、クロス、マトリクスの行、少数意見、ペルソナの人数 |
| `classifyAnswer(content, response, q)`    | 回答票と質問                       | `valid`・`excluded`（除外がある）・`missing`（理由 `skipped`・`not-applicable`・`unknown`）・`no-record`（回答なし）。除外が最優先                                                                                                    | ダッシュボード、クロス、必須の欠損、マトリクスの観測、CSV        |
| `compatibility(content, lineage, setIds)` | 系統と版                           | `ok`（表示の定義）・`missing-question`。質問票の内容だけで決まる（参加者・回答を見ない）                                                                                                                                              | ダッシュボード、名前付き集計、固定参照、`findingBasis`           |
| `aggregate(content, conditions)`          | 系統・版・フィルタ・クロス軸・分母 | 件数（対象・有効・欠損の理由別・記録なし・除外・回答票なし）、度数と割合、`statistics`、クロス表。`compatibility` が `ok` でなければその理由。`population` の後、対象の参加者の中で選んだ複数の版への回答があれば `overlap`（参加者） | ダッシュボード、集計CSV、固定参照、`findingBasis`                |
| `statistics(values)`                      | 有効な数値（絶対値 10^12 以下）    | `n`、`mean`、`median`、`min`、`max`。`n=0` ならすべて `null`。平均は逐次平均（`m += (x-m)/k`）、偶数件の中央値は `a/2+b/2` で計算し有限を保つ                                                                                         | 同上                                                             |
| `observation(content, p, theme)`          | 参加者とテーマ                     | 下の決定表の状態と、その根拠・出典                                                                                                                                                                                                    | マトリクス、少数意見、列の人数                                   |
| `resolveEvidence(content, evidenceId)`    | 根拠                               | 参加者、出典（記録とインタビュー、または回答票と質問）、旧版か                                                                                                                                                                        | すべてのビューの根拠表示、根拠をたどる、ペルソナのセグメント外   |
| `findingBasis(content, finding)`          | 発見                               | §5.6 の6要素の hash と、表示する状態                                                                                                                                                                                                  | アフィニティ、施策、固定参照、T2                                 |

**集計**

- 対象 = `population` に合う参加者の、選んだ版の回答票。フィルタに合うのに選んだ版の回答票がない参加者は「回答票なし」として別に数え、対象に入れない。
- 分母: `base:'valid'` は有効の件数、`base:'target'` は対象の件数（除外・欠損を含む）。分母0の割合は `null`。
- single・scale: 選択肢（定義順）・尺度の点（小さい順）ごとの件数と割合。multi: 選択肢ごとの選んだ件数と割合（合計が100%を超えることを表示）。scale・number: `statistics`。text: 有効件数と回答一覧。
- クロス集計: 列は対象の質問（single・scale・multi。number・text は拒否）。行は属性値（出現する値を `localeCompare('ja')` の順、未設定の「（属性なし）」は最後）または別の系統（single・scale、同じ回答票の回答。除外・欠損・記録なしは「（欠損）」行）。セルは件数、行の割合の分母は `base` をその行に当てはめたもの（0なら `null`）。`base:'target'` では「除外」「欠損」の列を加え、行の合計が対象の件数になる（multi を除く）。対象0人の行は出さず、対象0人の集計は件数0・割合と統計値 `null` で返す。
- `overlap`（対象の参加者のうち、同じ参加者が選んだ複数の版に回答）は集計の時点の結果で、フィルタの外の参加者の重複は含めない: ダッシュボードは「集計できません（参加者 P.. が複数の版に回答）」、発見の定量の裏付けは同じ注記（`findingBasis` の `quantitative` には理由がそのまま入る）、固定参照の作成は `error`（作成済みの参照は保存版の図を持つので変わらない）。
- 割合・平均・中央値は画面・CSV・図とも小数1桁（四捨五入、`Math.round(x*10)/10` を有限の範囲で）、件数・最小・最大は値のまま（number の最小・最大は入力の値）。
- fixture 検算（R04）: Q01（scale 1–5）対象12・有効10・欠損2（skipped 1、記録なし1）、度数 1:1、2:3、3:2、4:3、5:1、平均 3.0、中央値 3、`base:'target'` の割合は 12 が分母。Q02（multi）の合計割合が100%を超える。P10 の Q01 を除外すると有効9・除外1。空集合の fixture: フィルタに合う参加者0、全員欠損、全員除外、クロスの有効0の行で、件数0・割合 `null`・統計値 `null`。極端値の fixture: 10^12 を2件と −10^12 を1件で平均・中央値が有限。

**マトリクスの観測（`observation` の決定表）**: p の根拠が t に支持のみ→支持、反証のみ→反証、両方→両方。根拠がない場合は、t の関係する系統ごとに p の「機会」を分類し、強いものから採る。

| p の機会（系統ごと）                                                                                                      | 分類                 |
| ------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| その系統を含む確定版の質問票を持つ p のインタビューに現在の記録がある                                                     | 観測した             |
| p の回答票のその系統の回答が `valid` で、系統が text（根拠にできる形式）                                                  | 観測した             |
| p の回答票のその系統の回答が `valid` で、系統が text 以外（選択・尺度・数値。根拠にできない）                             | 内容は根拠にできない |
| その系統を含む質問票を持つ p のインタビューに記録がない／回答が `missing:'skipped'`・`'unknown'`・`no-record`・`excluded` | 聞いたが観測なし     |
| 回答が `missing:'not-applicable'`、またはその系統を聞く機会がない                                                         | 聞いていない         |

セルの状態: いずれかの系統が「観測した」→「言及なし」。そうでなく「聞いたが観測なし」がある→「未観測（回答・記録なし）」。そうでなく「内容は根拠にできない」がある→「判定不能（選択式の回答だけ）」。そうでなく関係する系統がある→「未質問」。関係する系統が設定されていない→「判定不能（関係する質問なし）」。全7状態（判定不能は理由を2つ区別して表示）。選択式の回答はテーマへの言及の有無を判断できないので「言及なし」にしない。列ごとの人数は、支持人数・反証人数・根拠数と、「言及なし」「未観測」「未質問」の人数を表示中の行（`population`）で数える。必須の質問のスキップも「未観測」に入る。

**少数意見**: 表示中の行だけで、テーマごとに支持の人数 S（支持または両方）と反証の人数 C（反証または両方）を数える。両方が1以上で数が異なるとき、少ない側だけの状態のセルに「少数意見」を付け、両方のセルには付けない。根拠のある参加者が1名だけのテーマには「1名のみ」と表示する。セルや根拠を隠さない。

**必須の質問**: `required` の質問の欠損は回答として受け付け、ダッシュボードで「必須の欠損 n件」（`missing` と `no-record` の合計。除外は含めない）と表示する（収集時の検査は Host の責務）。

**ペルソナ**: 該当人数 = `population(criteria)` の人数。条件外の参加者の根拠には「セグメント外」と表示。

**施策優先順位**: 影響と工数が両方ある施策だけを図に置く。一覧の並びは影響の降順、同じなら工数の昇順、同じなら配列の順。影響・工数のどちらかがない施策は「未評価」として一覧の最後に配列の順で並べる。合成スコアは作らない。

## 7. 操作と履歴

すべての編集は `research.edits`（一括）で表し、`prepareResearchEdit(content, edits)` が pure command に変換する。UI の各操作はこの一括を組み立てる関数を通り、headless と提案も同じ一括を使う。`buildResearchEdit(content, edits)` は要素を上から順に適用し（途中で失敗すれば全体を拒否）、結果に K1 を行って（不正なら理由を throw）command を作る。`prepareResearchEdit` は `buildResearchEdit` に開始と終了の K3 を加えたもの（UI・Host。K1 は1回）。提案では `editBatchOperations` が `buildResearchEdit` を使い、既存の `validate` が K1 をもう一度、`checkChange` が K3 を行う。

- `{ type: 'study', study }`: `study` 全体を置き換える。
- `{ type: 'put', collection, item, as? }`: top-level の要素を ID で追加・置換する。入れ子（質問、回答、発言、ステージ・項目、主張、指標）は親を丸ごと put する。証明付きIDの collection（確定版の質問票を除く `responses`・`interviews`・`transcripts`・`evidence`）では `item.id` を省略でき、command が計算する（書いた場合は計算値と一致しなければ拒否）。`as: '$名前'` を付けると、同じ一括の後の要素の参照（要素表の参照列）に `'$名前'` と書いて、その要素の ID を指せる（提案が証明付きIDを計算しなくてよい）。新規は末尾に追加、置換は位置を保つ。証明付きIDの要素の置換は、変更できる値（要素表）だけが違う場合に限られる（同一性の値を変えると ID が一致しないので K1 で拒否）。発見の `confirmed`、質問の `sameMeaning`、根拠の `anchor` は put で新しい値にできない（T2）。
- `{ type: 'remove', collection, id, detach? }`: K4 の `removeEntity`（§5.3）。`detach: true` は根拠の「参照も外して削除」。`transcripts` の単独の remove は T3 で拒否。存在しない ID は拒否。
- `{ type: 'order', collection, ids }`: `questionSets`・`themes`・`journeys`・`personas`・`actions` の全IDの並べ替え。
- `{ type: 'publish', questionSetId, as? }`: 下書きを確定版に置き換える（§5.3）。`as` で同じ一括の後の要素から新しい確定版を指せる。質問0件なら拒否。
- `{ type: 'rebind', evidenceId, transcriptId, segmentId, start, end }`: 利用者（または提案）が「同じ観察である」と明示する操作。preview と提案の差分には新旧の発言の前後の文脈と、確認が保たれる発見の件数を表示する。旧版の記録を指す根拠を、同じインタビューの現在の記録（鎖の末尾、T1）の、同じ引用文の範囲へ付け替える。新しい根拠（コード・メモを引き継ぐ）を作り、K4 の `rewriteReferences` で配置・発見・ジャーニー・ペルソナの参照を新しいIDへ書き換え、古い根拠を削除する。配置の ID はそのまま。付け替え先の範囲に既に根拠 E2 がある場合は統合する: コードは和集合、メモは「E2 のメモ、改行、元の根拠のメモ」（同じなら1つ）、配置は同じテーマの配置が重なれば E2 の配置を残し（立場が食い違えば拒否）、発見・ジャーニー・ペルソナの配列は重複を1つにし、同じ発見の支持と反証に入ることになれば拒否する。現在の記録以外・別のインタビュー・引用文の不一致は拒否。新しい根拠の `anchor` は元の根拠の観察キーで、観察キーが変わらないので発見の確認は保たれる（§5.6）。既存の根拠 E2 へ統合した場合は E2 の観察キー（別の観察）になるので、その根拠を持つ発見は「要再確認」になる（preview で件数を示す）。選択の移り方は §5.7。別の出典に差し替えたい場合は通常の根拠の作成と発見の編集で行い、その場合も確認が「要再確認」になる。
- `{ type: 'mergeThemes', from, into }`: K4 の `rewriteReferences` で `from` への参照（配置の `themeId`、発見の `themeIds`）を `into` へ書き換え、同じ根拠の配置が両方にあれば `into` の配置を残す（支持と反証が食い違えば拒否）。発見の `themeIds` は重複を1つにする。`into` の系統は和集合。`from` を削除。配置の ID は保つ。
- `{ type: 'confirm', findingId }`: `confirmed` に現在の `findingBasis`（その編集を適用する時点の content で計算）を入れる（§5.6）。同じ一括の後の要素で意味が変われば、結果は「要再確認」になる。
- `{ type: 'confirmSameMeaning', questionSetId, questionId }`: 下書きの継承した質問に、（比べた版の文言、今の文言）の hash を `sameMeaning` として入れる（§5.5）。構造が違う・入れ替えを検出した場合は拒否。

| 操作                             | 一括の中身                                              | Undo                                   | 拒否                                                                  |
| -------------------------------- | ------------------------------------------------------- | -------------------------------------- | --------------------------------------------------------------------- |
| 質問の編集・並べ替え             | 下書き版の put                                          | 1編集                                  | 系統の規則（§5.5）、型と選択肢の不整合                                |
| 版の確定・新版                   | `publish`／新しい下書きの put                           | 1編集                                  | 質問0件                                                               |
| 回答CSV・参加者CSV               | 回答票・除外・参加者の put を全行                       | preview後に1編集                       | 列不足、未知ID、型・選択肢不一致、重複、上限。1行でも誤りがあれば全体 |
| 記録の貼り付け・訂正             | 記録の put（訂正は `supersedesId`）                     | preview後に1編集                       | 書式、上限、鎖の分岐                                                  |
| 根拠作成・コード                 | 根拠・コードの put                                      | 1編集                                  | 引用文の不一致、面接者の発言、T1                                      |
| 配置の移動・追加・統合           | 配置の put（`themeId`・`stance` の変更）／`mergeThemes` | drag中はpreview、確定で1編集           | 存在しない対象、(根拠, テーマ) の重複、統合の立場の食い違い           |
| 根拠の付け替え                   | `rebind`                                                | preview後に1編集                       | 上の `rebind` の条件                                                  |
| 発見・施策・ジャーニー・ペルソナ | 対象の put、`confirm`                                   | 1編集（文字入力は入力欄の確定まで1つ） | K1、T2                                                                |
| 名前付き集計                     | NamedView の put/remove                                 | 1編集                                  | 互換でない版                                                          |
| 外部提案                         | 1つの `research.edits`                                  | apply で1編集                          | base の不一致、read-only、K1・K3、上限                                |

- 1提案の `research.edits` は高々1つ（`checkRequest` は `research.edits` の操作だけを数え、2つ以上を拒否する。共通 conformance の atomic 検査が末尾に加える別の操作は数えない。Research は `content.patch` を宣言しないので、提案の操作は実質 `research.edits` 1つ）。1つの `research.edits` は既存の `editBatchOperations` の上限（64要素・edits 文字列 20,000字）。こうして提案全体の開始と終了が `checkChange`（K3）の `before`・`after` になる。大きな取り込み（CSV、長い記録）は UI だけの操作で、提案では扱わない（上限超過は理由付きで拒否）。`prepareResearchEdit` 自体には要素数の上限を設けない（CSV の取り込みは1編集で最大20,000の回答票を put する）。
- 性能と正しさ: K1 は毎回 content 全体を検証し、証明付きIDも毎回計算し直す。初期実装は検証結果のキャッシュ・メモ化を持たない（可変な object を鍵にした再利用は、外部入口から渡された object の変更を見逃しうるため）。提案では `buildResearchEdit` と `validate` が同じ K1 をそれぞれ行う（理由を返すためと既存の型のため。正しさを優先して重複を許す）。最適化は測定で必要と分かった場合だけ、`prepareOperations` が凍結した snapshot の中に限って行い、設計を改訂して再レビューする。作業役の計測（Node、canonicalJson＋noble SHA-256）で上限に近い 20,000 回答票・200,000 回答（約18 MB）が 1回 0.5–0.6 s、仮budget の規模（1,000名×20問）はその約1/10。上限に近い規模では編集の仮budget を超えうるので、§9 の測定で確認し、超えた場合は測定結果を記録して所有者に報告する（性能受け入れの停止は解除しない）。提案では採用直前の `recheckPrepared` で同じ検査がもう1回走る。
- 提案の差分（`entriesDiff`）は、根の項目（id `''`、`study` と各 collection のID順）と、要素ごとの項目 `collection:id`。入れ子の変更は親の項目の properties の差として示す。表示単位（`display.units`）は根の項目「調査の設定」と、top-level の collection ごとに1つ: 質問票、参加者、回答票、除外、インタビュー、記録、根拠、コード、テーマ、配置、発見、ジャーニー、ペルソナ、施策、名前付き集計。
- 文字入力は `useEditorInput` の入力欄が持ち、Enter（複数行は Ctrl/⌘+Enter）・blur・ビュー切替で確定し、Esc で取り消す。IME変換中の Enter は確定しない。入力が未確定のままの保存・Undo・ビュー切替は既存の入力境界が先に確定させるか、拒否文言（`pendingInputs`）を出す。
- 選択・フィルタ・検索・drag の途中・開いているパネルは content と履歴に入れない。
- Read-only では編集UIを無効にし、command 入口（Host の execute、headless、提案の apply）でも拒否する。選択・フィルタ・根拠をたどる・CSV出力・保存版の閲覧はできる。
- AI は Host が実行し、結果は `research.edits` の提案として届く。

## 8. Surface・Host・保存・形式

責務の境界: `research-core` = model・要素表・K1–K5・edits・CSV と記録の貼り付けの意味の検証（React/DOM 非依存）。`research` = 8ビュー、入力、表示、`null`・理由の表示形式への変換、kind 登録と差分 adapter（業務規則は core を呼ぶ）。既存OEP = session・履歴・operation・選択・固定参照・ファイルの共通契約。Host = 権限・永続化・AI・録音・ダウンロード。複数 Editor に共通する新しい層は作らない（今回の共通規則は Research の要素表に閉じ、既存の共通契約は変更しない）。

- `research-core`: `schema`（要素表、`researchProblem`、`assertResearchContent`）、`identity`、`references`、`transition`、`edits`（`buildResearchEdit`・`prepareResearchEdit`）、`analysis`、`csv`、`transcript`、`sample`。
- `research`: `ResearchSurface`（props: `content`、`readOnly`、`inputs`、`prepareEdit(edits)`（`{ command }` または `{ reason }`。Host が表示中の content で `prepareResearchEdit` を行う）と `execute(command)`（準備済みの command だけを実行し、`stale-edit` などの拒否を理由の文字列で返す。KPIツリーの Playground の `prepareEdit` と同じ形）、`onSelection(addresses)`（§5.7 のアドレス）、`onDownload(fileName, text)`、`EditorWorkspaceProps<ResearchView>`（`workspace`・`onWorkspaceRequest`・`onWorkspaceTransition`。`ResearchView` は `questionnaire`・`interview`・`affinity`・`matrix`・`dashboard`・`journey`・`persona`・`priority`））、package CSS（`.research-*`、container に閉じる）、`./kind`（`researchKind`: `validate` = `isResearchContent`、operations = `editBatchOperations('research.edits', …, buildResearchEdit)` に `checkRequest`（1提案1つ）と `checkChange`（K3）、`entriesDiff`、conformance（KPIツリーと同じく `content`・`unitContent`・`operationsFor`・`example` の sample と、`outside: { exempt: 'Research offers no content.patch; every change goes through research.edits' }`）、display units）、`./sample`。
- 通常Host（Playground）: `researchKind` を office の種類に登録し、`hostKind` で `session:'local'`、`sharedSessions:false`、`nativeReuse:()=>false`、`comments:false`、`commentsButton:'disabled'`、`flushBeforeReadOnly:true`、`pendingInputs`。`beforeVersion`・`restore`・`strictCapture` は使わない（版をまたぐ照合が不要で、保存版は開く時に `validate` を通るため。§5.1）。`kinds/office/records.ts` に `recordKind(researchKind, { storedVersionHashes: true, reusableAdapter: noReusable, invalidReason: researchProblem })` を登録する。`verifyStored`・`importExtras` は使わない（Playground の既存経路が draft と全保持版に `validate` を行った後に呼ばれるので、K1 を二重に行うだけになる。R08/N10）。KPIツリー固有の別タブ保護（`putIfUnchanged`）には加えない。別のタブが保存した版を上書きしうるのは他の種類と同じ既存の Playground の制限で、Research が追加で保証するものではない（検証報告に制限として記載）。native JSON の保存・版・restore・import/export は Playground の既存経路。
- 独立Host: `tests/fixtures/research`（public API と package CSS だけ、自前の `EditorSession`・保存失敗の模擬・read-only 切替・ダウンロード・`prepareOperations` による提案の準備と採用）、`vite.research.config.ts`、`playwright.research.config.ts`、Playwright suite `research.embed`。
- 保存失敗: Host の既存表示（未保存・retry）。遅延した保存結果は新しい draft を上書きしない（既存の StorageAdapter 経路）。
- CSV（UTF-8、BOM可、RFC 4180、`parseCsvText`。意味の検証は `research-core` の `csv`）:
  - 参加者: `participant_id, pseudonym, <属性キー>...`。未知の属性キー列は拒否。空の属性セルは未設定。既存の参加者IDは拒否（追加のみ）。
  - 回答（縦持ち）: `response_key, participant_id, question_set_id, question_id, value, missing, excluded_reason`。1行が1回答で、同じ `response_key` の行が1つの回答票（版と参加者が一致すること）。`question_id` 以降がすべて空の行は回答のない回答票。multi は選択肢IDの JSON 配列（重複は拒否）、scale/number は数値（絶対値 10^12 以下）、`missing` は `skipped|not-applicable|unknown`（value と同時に書けない。両方空なら拒否。text の空白だけの値は拒否）。`excluded_reason` が空でなければ除外を作る。回答票の ID は `response_key` と内容から計算する（K2）。同じ回答票が既にあれば拒否（同じCSVの再取り込み）。参加者×版の回答票が既にあれば拒否。訂正は既存の回答票を削除して取り込み直す（同じ `response_key` でもよい）。
  - 出力は Surface の操作（ダッシュボードの「回答CSV」「この集計のCSV」、施策優先順位の「施策CSV」）で作り、Host の `onDownload` に渡す。参加者CSV・回答CSVは同じ形で取り込める（往復の対象は、同じ確定版の質問票を持つ別の調査。参加者CSV→回答CSVの順に取り込み、回答票の ID は同じになる）。取り込みの画面に「このEditorが出力したCSV」の選択（既定はオフ）があり、オンのときだけ `decodeFormulaGuard` で式の無害化の `'` を戻す。集計CSVは1行目 `条件,<系統>,<版ID;…>,<フィルタのJSON>,<base>,<クロス軸>`、2行目 `件数,対象 n,有効 n,欠損 n,除外 n,回答票なし n`、3行目以降は単純集計なら `区分,件数,割合(%)`（`null` は空欄）、統計値は `平均,中央値,最小,最大`（`null` は空欄）、クロス集計なら `行,<列の区分…>`、`overlap`・`missing-question` は出力せず理由を表示。施策CSVは `action_id,title,state,impact,effort,confidence,finding_ids,measure_id,measure_name,unit,baseline,baseline_basis,target`。`csvField` で式を無害化。ボタンの横に「CSVには根拠・配置・発見・履歴は含まれません」と表示する。Read-only でも出力できる。Host の export メニュー（`hooks.exports`）は使わない。
- 固定参照（`researchReferenceAdapter`、domain `research`、`modes:['fixed']`）: 対象 `{kind:'research-aggregate', viewId:<NamedView id>}`（`aggregate` の結果。single・scale・multi は選択肢・尺度の順の横棒、number は `statistics` の表、text は有効件数のみ。どれも n・欠損・除外の注記つき。`null` は「—」。クロス軸があれば件数のクロス表）、`{kind:'research-findings', viewId:'findings'}`（発見の一覧と支持・反証の数、`findingBasis` の表示する状態）、`{kind:'research-priority', viewId:'actions'}`（影響×工数の図と未評価の一覧）。図は `drawingSvg` で描く。保存版だけを読み、存在しない名前付き集計は `missing-target`、`compatibility` が `ok` でない集計・不正な保存版は `error`、その他の対象は `unsupported`。権限・版の検証、失効時の非表示、参照元の大きさの上限は既存の参照 Host が行う。Playground の参照元一覧に Research の3対象を追加する。

## 9. 安全性・performance

- 文字列はすべて text として描画（HTML・eval・URL取得なし）。CSV は `csvField` で式を無害化。提案内の文章はデータ。
- 参加者は仮名ID。連絡先・録音同意・匿名化は Host。新しい第三者依存は追加しない。
- 測定の仮budget（未測定、OEP全体の性能受け入れ停止を解除しない）: 1,000名×20問・根拠5,000・テーマ30で、集計 p95 300 ms、ビュー切替 p95 200 ms、編集 p95 100 ms（desktop Chromium、5 warmup＋30回）。

## 10. 要求と受け入れ条件・検証の対応

| #   | 要求（Issue #276 と設計レビュー）                                                                                                                | 受け入れ条件       | 検証                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R01 | 8ビューを1つの native model の投影にする                                                                                                         | N01, N07           | e2e: 同じ根拠を全ビューで確認・編集                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| R02 | 原文・解釈・発見・施策の区別、トレーサビリティ                                                                                                   | N02, N08           | unit: 参照検証（要素表の各参照）／e2e: 施策→原文、並べ替え・削除・再読込後の選択の追跡（N08）。アドレス（§5.7）: 同じローカルIDを持つ別の版の質問・別の記録の発言・別の回答票の回答を選択→別ビュー→再読込→原文への遡及で同じ対象、`publish`・`rebind`・Undo の後の選択の移動と解除（N08）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| R03 | 反証・少数意見・欠損・未観測の区別                                                                                                               | N02                | unit: マトリクスの決定表の全行（除外・not-applicable・unknown・skipped・記録なし・text の正常回答・選択式の正常回答（「言及なし」にならない）・記録のあるインタビュー・記録のないインタビュー・未質問・判定不能を混在させ、セル・列の人数・原文への遡及を確認）、少数意見（属性フィルタ後）、発見の表示する状態（§5.6）／e2e: セル表示。選択式の正常回答だけのセルは「判定不能（選択式の回答だけ）」                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| R04 | 集計条件・分母・版・有限の値                                                                                                                     | N02                | unit: §6 の fixture 検算、空集合の fixture（対象0、全欠損、全除外、クロスの有効0の行）と極端値の fixture を、`aggregate`・画面・集計CSV・固定参照の図のすべてで確認（`null` の表示、0件と0.0%の区別、NaN・Infinity がない）。系統の規則（反転した尺度、選択肢の意味の入れ替え、否定文への変更は `sameMeaning` なしでは同じ系統にできない、同義の表記修正は `sameMeaning` で統合できる）。互換と重複: フィルタの外の参加者の重複では集計できる、対象内の重複は理由付きで拒否、名前付き集計の保存後に回答を追加しても content は不正にならない、フィルタの変更で結果が切り替わる。`sameMeaning` を確認した後に文言を変えると K1 で拒否。`sameMeaning` は前の版があり文言が違う質問にだけ置ける、新しい系統・文言を戻した質問では外れる、確定版から作った下書きは継承した質問に `sameMeaning` を持たない                                                                                   |
| R05 | 安定ID・参照・削除時の挙動                                                                                                                       | N02, N04           | unit: 要素表の各行（同一性の値の変更は全入口で拒否、変更できる値の変更は通る、削除の連鎖・外す・拒否）、`removeEntity`・`rewriteReferences` の参照列の網羅（要素表の全参照列を列挙する試験）、下書きの確定。K1 の adapter: 同じ正常・不正の fixture で `researchProblem`（理由）・`isResearchContent`（true/false）・`assertResearchContent`（理由付きの throw）が一致し、`registerKind`・registry・`prepareOperations`・native import・保存版を開くときで同じ結果（restore は開いた時点で検証済みの保存版を使う）（型の強制で回避しない）。検証の再計算: 正常な content の object の入れ子（回答の値・原文）を書き換えて再検証すると拒否、clone・import・保存版を開くときでも同じ結果。hash の正規化（回答の順・multi の値の順が違う入力が同じ ID）。根拠の出典の一意（`rebind` の後に同じ出典の根拠を put すると拒否）                                                                |
| R06 | Command・Undo/Redo・atomic                                                                                                                       | N04, N05           | unit＋e2e。stale: CSV・記録の preview→別の編集・Undo・restore・提案の採用→確定は「内容が変わりました」で拒否し、後の編集・Undo・選択を上書きしない。同じ preview の二度目の確定の拒否、作り直した preview の確定。Surface の `prepareEdit` で準備した command を、準備後に Undo・提案の採用・restore があってから `execute` すると「内容が変わりました」で拒否（Playground と独立Host）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| R07 | Immutable version・draft・保存失敗                                                                                                               | N03, N10           | e2e（Playground・独立Host）: V1 保存→付け替え・カードの移動・テーマの統合→V2 保存→再読込→Undo/Redo→V1 の復元で、各版の内容と旧固定参照が保たれる。unit: 選択・ビュー切替で content hash が変わらない（N03）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| R08 | Native import の検証                                                                                                                             | N10                | unit＋e2e（壊れたJSON、IDが内容と一致しない要素を draft に含む import は理由（要素とID）を表示して拒否、保存版に含む import は既存 Host の文言で拒否）。native import は draft・保存版どちらの不正も理由（要素とID）を表示、保存済みの Artifact を開くときの保存版の不正は既存 Host の文言                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| R09 | Read-only を全入口で                                                                                                                             | N09                | e2e: button/shortcut/paste、unit: headless・提案                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| R10 | 外部提案 preview/apply/reject・stale                                                                                                             | C03                | unit（operations conformance、2つの `research.edits` を持つ提案の拒否、削除済みの証明付きIDを別の内容で使う提案・remove→put で回答の値を変える提案・インタビューの参加者を変える提案を準備時に理由付きで拒否し、draft・hash・Undo・選択が変わらない）＋e2e（Playground の提案の preview・apply・reject・stale）。K1 違反の提案は `command-failed` で UI と同じ理由を返す。発見の `confirmed`・質問の `sameMeaning`・根拠の `anchor` を put で書く提案（hash を合わせたものを含む）の拒否                                                                                                                                                                                                                                                                                                                                                                                                |
| R11 | CSV 入出力・式の無害化・loss                                                                                                                     | C07                | unit＋e2e（取り込み preview・Cancel・出力の再読込で回答票IDが同じ、同じCSVの再取り込みの拒否、除外の往復、回答のない回答票の往復、「このEditorが出力したCSV」のオン・オフでの `'` の扱い（オフでは無害化された text の回答が `'` 付きで取り込まれ、回答票IDが変わることを確認）。往復先の「同じ確定版を持つ別の調査」は、試験用の sample の生成関数で同じ確定版の質問票だけを持つ content を作る）。行の順を変えた同じ回答CSVの再取り込みが同じ回答票として拒否される                                                                                                                                                                                                                                                                                                                                                                                                                   |
| R12 | 固定参照                                                                                                                                         | 固定参照の既存契約 | unit: 3対象の投影、`missing-target`・`error`・`unsupported`、follow の拒否、同じ保存版から同じ図／e2e: 保存版の集計図を Document へ挿入、名前付き集計を消した新版でも挿入済みの図が残る、2 MiB 超の保存版は参照元として断られる、読取権限を失った参照元の図は表示されない（既存の参照 Host の負例を Research で実行）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| R13 | 独立Host・public API                                                                                                                             | N06                | e2e（research.embed）・build                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| R14 | Keyboard・focus・mobile・狭幅                                                                                                                    | N11, C10           | e2e desktop/mobile、スクリーンショット確認                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| R15 | 日本語入力                                                                                                                                       | C01                | e2e（composition）＋実IME確認の記録                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| R16 | Untrusted content                                                                                                                                | N12                | unit（HTML文字列・CSV式）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| R17 | 非対応能力の入口無効                                                                                                                             | N07, N09           | unit（hostKind hooks）・e2e（コメント・共有）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| R18 | 検証の再現・回帰                                                                                                                                 | N13                | lint/typecheck/unit/build/tooling/e2e:affected                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| R19 | 文書・API・能力の一致                                                                                                                            | N14                | README・status・検証報告                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| R20 | 代表シナリオ（全8ビュー横断）                                                                                                                    | N01–N11            | e2e `research-playground.spec.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| R21 | 質問票・インタビューの操作（§3 の各操作、確定版の変更拒否、記録の貼り付け書式、系統の選択）                                                      | N04                | unit（各 edit builder と貼り付けの解析）＋e2e。`confirmSameMeaning` の正例、確認済みの下書きの質問の文言をさらに変える編集の拒否。put で `confirmed`・`sameMeaning` を `null` で外せる、別の値は書けない                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| R22 | アフィニティ・マトリクスの操作（移動・別テーマへの追加・統合・付け替えで配置IDと確認が保たれる、別出典への差し替えは要再確認、発見の作成と確認） | N04, N08           | unit＋e2e。発見の確認の負例: 文・支持・反証・限定条件・名前付き集計の条件の変更、集計結果の変化、根拠の削除で「要再確認」と変わった点が出る。正例: 「確認した」、Undo、表示だけの変更（テーマ名・並び）では確認が外れない、付け替え後も確認が保たれる。T2（確認していない内容を確認済みにする提案）の拒否、`claim` の変更で確認が外れる、同じ参加者の同じ引用文の根拠を反証に追加すると確認が外れる。付け替え先に既に根拠がある場合の統合（コード・メモ・配置・発見の重複、支持と反証の衝突の拒否）、立場の違う配置を含むテーマの統合の拒否、統合で発見の `themeIds` が重複しない、付け替え・確定後の選択。観察キー: 同じインタビューの別の発言にある同じ引用文への差し替えで「要再確認」、`rebind` では確認が保たれる、既存の根拠へ統合した付け替えでは「要再確認」、同じ一括で `confirm` の後に文を変えると「要再確認」。`confirm` の後に同じ一括で文を変えると拒否されず「要再確認」 |
| R23 | ジャーニーの規則（感情の lane、観察・自己申告の根拠、推定の理由）と操作                                                                          | N02, N04           | unit＋e2e（根拠の「参照も外して削除」で観察の項目が根拠0件になる場合の拒否を含む）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| R24 | ペルソナの該当人数・セグメント外の表示と操作                                                                                                     | N02, N04           | unit＋e2e                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| R25 | 施策優先順位の並び・未評価の一覧・指標と操作                                                                                                     | N02, N04           | unit＋e2e                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| R26 | 全入口で同じ規則（§5.1）                                                                                                                         | N02, N04, N09, C03 | 契約試験 `entrances.test.ts`: 同じ fixture と同じ期待値（受理・拒否の理由）を、UI の `prepareResearchEdit`、Host の `execute`、`prepareOperations`（1つ・2つの `research.edits`）と `recheckPrepared`、CSV の取り込み、native import と開く（`validate`・`invalidReason`）、restore（Playground の既存経路）に流す。拒否では draft・hash・Undo・保存版・選択が変わらず、正常な移動・訂正・付け替え・復元・Undo が通る。e2e で UI と提案の代表例。各入口で stale（§5.8）と K1 の理由が同じ。Host が command を準備し直さないこと（Playground の Research adapter と独立Host）                                                                                                                                                                                                                                                                                                            |
| R27 | 出力の一致                                                                                                                                       | N02                | unit: 同じ条件・保存版について、ダッシュボードの表示値・集計CSV・固定参照の図・発見の定量の裏付けが同じ `aggregate` の結果（件数・分母・欠損・除外・`null`・理由）を示す。マトリクス・ペルソナ・少数意見が同じ `population`・`observation` を使う                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| R28 | 責務分離と重複の排除                                                                                                                             | N06, N14           | 実装レビュー: 業務規則が `research-core` の正本だけにあり、Surface・Host・参照 adapter・CSV 出力が規則を再実装していないこと（呼び出し経路と import の確認）。`research` から `research-core` への依存だけで逆はない（build と lint の境界）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

N10 の旧schemaの読み取りは、schema 1 が最初の版のため N/A（未知の schema は拒否する負例だけを確認する）。N12〜N14 は全段階に適用する。C02、C04–C06、C08、C09 は非対応のため N/A（入口が無効である根拠を検証報告に書く）。

## 11. 実装順序

| 段階          | 変更対象                                                                                                                                                                                                                                                                                                                                                                        | 依存 | 完了の確認                             | 失敗時                                                                                  |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | -------------------------------------- | --------------------------------------------------------------------------------------- |
| I1 pure model | `packages/research-core`（schema・identity・references・transition・edits・analysis・csv・transcript・sample）、unit と契約試験の core 部分                                                                                                                                                                                                                                     | なし | R02–R08, R11, R26 の core, R27 の unit | 規則の正本（§5）を直し、要素表と矛盾しないことを先に確認                                |
| I2 Surface    | `packages/research`（8ビュー、CSS、kind、operations、display units）、`tests/fixtures/research`、`vite.research.config.ts`、`playwright.research.config.ts`                                                                                                                                                                                                                     | I1   | R01, R13–R15 の e2e                    | 操作が設計と違う場合は設計を改訂して再レビュー                                          |
| I3 通常Host   | `apps/playground/src/model.ts`（`Kind`、content の判定）、`kinds/office.ts`・`kinds/office/research.tsx`・`surfaces.ts`・`records.ts`、`app/native.ts`、`app/reference-source.ts`、`packages/reference-adapters`、`packages/kind-catalog`、`docs/agent-operations-catalog.json`・`docs/deliverable-display-catalog.json`、`tests/playwright/suites.ts`、`scripts/e2e/areas.mjs` | I2   | R07–R12, R17                           | 既存の種類の回帰（kind-catalog・display-coverage・operations-coverage・surfaces）を直す |
| I4 検証・文書 | e2e（desktop/mobile/embed）、package README、status、利用ガイド、検証報告                                                                                                                                                                                                                                                                                                       | I3   | 全R、N01–N14                           | FAIL は記録し原因を直して再検証。NOT RUN を残さない                                     |

1つの実装PR（I1〜I4）とし、独立したレビュアーが最新HEADを確認してからマージする。

## 12. 決定事項

- kind `research`、package は core と Surface の2つ（KPIツリーと同じ形）、領域 office。
- 規則の正本は K1–K5（§5）。観察データは証明付きIDで版をまたぐ同一性を内容から保証し、保持版との照合・台帳・既存の共通契約の変更は行わない。1提案は1つの `research.edits`。
- 固定参照は図（3対象）だけ。値の引用・更新連動・他Artifactを根拠にすることは非対応（§4）。
- 共同編集・template・reuse は非対応。入口を無効にする。
- 未決事項なし（所有者の再レビュー CR-01〜06・Codex・独立レビュー10回目の指摘を 2.2 で反映。最新HEADの独立レビューで解消を確認するまで実装に着手しない）。実装中に規則や操作の設計を変える場合は本書を改訂し再レビューする。
