# Research Editor 設計

| 項目                    | 内容                                                                                                                  |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Editor / kind / package | Research Editor / `research` / `@editor-platform/research-core`（pure）・`@editor-platform/research`（Surface・kind） |
| 版・更新日              | 1.1（独立レビュー8回目と Codex レビューの反映）/ 2026-12-24                                                           |
| 担当                    | 実装: Claude（作業役）。レビュー: 独立レビュアー（作業役と別の文脈）と Codex レビュー。受け入れ判断: リポジトリ所有者 |
| 対象                    | [Issue #276](https://github.com/ryo0221/open-editor-platform/issues/276)                                              |
| 段階                    | 設計。実装・検証は未実施（[設計レビュー記録](../verification/research-editor/design-review.md)）                      |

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

作らないもの: 汎用の表・canvas・文書エンジン、第二の履歴、汎用ジョブ、独自の提案機構、共同編集codec、template/reuse adapter、新しい Region 型。Dataの `chartSvg` は選択肢・尺度の順を並べ替え、英語の見出しを書くため使わない（§8）。

## 3. 8ビュー

共通の枠: 上部に調査名と保存状態（Hostの表示）。左に8ビューのナビ（幅 720px 未満では上部の「ビュー」選択）。中央に投影、右に選択した要素の詳細と「根拠をたどる」（幅 720px 未満では中央の下に続けて表示）。選択は要素IDで持ち、ビューを切り替えても同じIDが表示されていれば保持する。ビューの選択・検索・スクロール・開閉は content に入れない。

| View                 | 表示項目                                                                                                                                                               | 代表操作（編集対象）                                                                                                                                                                                                                                                                                                                                                                                                                        | 操作後の状態                                                                                                                               |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 1 質問票             | 調査の目的、仮説、質問票の版（下書き/確定）、質問（文、型、必須、選択肢・尺度・数値範囲、関係する仮説）、回答票の件数                                                  | 目的の編集、仮説の追加・編集・削除、質問の追加・編集・並べ替え・削除（下書き版）、版の確定、確定版から新しい下書き版を作る                                                                                                                                                                                                                                                                                                                  | 確定版は変更・削除不可。回答は確定版だけを指す。新版は質問の `lineageId` と選択肢IDを引き継ぐ                                              |
| 2 インタビュー       | 参加者一覧（仮名・属性）、属性の定義、インタビュー一覧、記録（発話者・時刻・原文）と記録の版、根拠の一覧とコード                                                       | 属性の追加・名前変更・削除、参加者の追加・編集・削除、インタビューの追加・題名と質問票の変更・削除、記録の貼り付け（§5 の書式、preview 後に新しい記録の版）、発言範囲を選んで根拠を作る、コードの追加・名前変更・削除と根拠への付け外し、根拠のメモ・削除、旧版の根拠の付け替え                                                                                                                                                             | 根拠は記録の版・発言ID・範囲・引用文を固定。記録の新版では旧根拠は「旧版」と表示され、明示操作でだけ付け替える                             |
| 3 アフィニティマップ | テーマ列と根拠カード（参加者・引用・支持/反証・旧版）、未分類、発見の一覧（文、状態、支持・反証の数、反証の確認、限定条件）                                            | カードをテーマへ移動（drag、またはキーボードで「移動先」選択）、別のテーマにも追加、テーマから外す、支持/反証の切替、テーマの追加・名前変更・統合・削除、テーマから発見を作る（支持・反証を初期値に入れる）、発見の文・状態・支持/反証の根拠・定量の裏付け（名前付き集計）・反証の確認・限定条件の編集、発見の削除                                                                                                                          | 1件の根拠は1テーマに1回だけ載る。統合は重複をまとめて1編集。発見の支持・反証はテーマの配置と独立に保存され、作成時の初期値以外は同期しない |
| 4 分析マトリクス     | 行=参加者、列=テーマ。セル=支持/反証/両方/言及なし/未質問/判定不能、根拠数、少数意見の印。属性フィルタ。列ごとの支持人数・反証人数・根拠数                             | セルを選んで根拠を表示・原文へ移動、テーマの「関係する質問」を設定                                                                                                                                                                                                                                                                                                                                                                          | セル状態は導出のみ（保存しない）。人数と発言数を分けて数える                                                                               |
| 5 集計ダッシュボード | 質問（系統）ごとの回答分布、有効・対象・欠損（理由別）・除外の件数、回答票のない参加者数、平均・中央値・最小・最大、クロス集計、自由記述回答の一覧、名前付き集計の一覧 | 集計条件（系統、版、属性フィルタ、クロス軸、分母）の変更、条件を名前付きで保存・名前変更・条件の更新（参照している発見の件数を表示して確定）・削除、参加者CSV・回答CSVの取り込み（preview 後に確定）、回答票の削除（誤った取り込みの訂正は削除して新しい回答票IDで取り込み直す。回答の値の直接編集は回答の収集元である Host の責務として非対応）、回答の除外・除外解除、自由記述回答の範囲から根拠を作る、参加者CSV・回答CSV・集計CSVの出力 | 集計値は保存しない。保存されるのは名前付き集計・回答・除外                                                                                 |
| 6 ジャーニーマップ   | ステージ列×行（行動・接点・感情・課題・機会）、感情の値と根拠の種類（観察/自己申告/推定）、根拠数、対象のペルソナ                                                      | ジャーニーの追加・名前変更・対象ペルソナの設定・削除、ステージの追加・名前変更・並べ替え・削除、項目の追加・編集・削除、根拠の付け外し                                                                                                                                                                                                                                                                                                      | 空欄は「未観測」と表示。推定の項目は推定と明示                                                                                             |
| 7 ペルソナ           | 名前、セグメント条件、該当人数（導出）、目標・行動・ニーズ・課題・反例、限界、根拠                                                                                     | ペルソナの追加・削除、名前・条件・限界の編集、主張の追加・編集・削除、根拠の付け外し                                                                                                                                                                                                                                                                                                                                                        | 該当人数は参加者から導出。セグメント外の参加者の根拠には注記。常に「仮説」と表示                                                           |
| 8 施策優先順位       | 影響×工数の図、施策一覧（発見、確信度、根拠数、指標・基準値・目標、状態）、未評価                                                                                      | 施策の追加・編集・削除、発見への接続、影響・工数（1–5）・確信度・状態の設定、指標の追加・編集・削除、施策CSVの出力、「根拠をたどる」                                                                                                                                                                                                                                                                                                        | 未評価は図の外に一覧。合成スコアは作らない                                                                                                 |

「根拠をたどる」: 施策 → 発見 → 支持・反証の根拠 → 原文（インタビューの該当発言を強調）または回答（ダッシュボードの該当回答を強調）。どのビューでも同じパネルを使う。参照先が見つからない場合（壊れた内容は import で拒否されるため通常は起きない）は「見つかりません」と表示し、他の要素へ結び直さない。

## 4. 能力matrix

| 能力                                     | 状態                  | 範囲／理由                                                                                                                                                                                                                                                                                                                  |
| ---------------------------------------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Viewer / local編集                       | 実装予定              | 8ビュー、N01–N14                                                                                                                                                                                                                                                                                                            |
| Text編集・IME                            | 実装予定（C01）       | plain text の入力欄（`useEditorInput`）。Playwright の合成 composition（Chromium）と、OS の日本語IME（Windows の Microsoft IME と Chromium 系ブラウザー、所有者の端末で作業役が操作して確認）を別々に記録する。その環境で確認できなければ所有者に確認を依頼し、NOT RUN のまま受け入れない。macOS・モバイルのIMEは宣言しない |
| Selection                                | 実装予定              | 要素ID単位の選択（Host へ通知）。発言内の範囲は native の Evidence が持ち、`ElementAddress` の region には入れない                                                                                                                                                                                                          |
| Annotation（共通コメント）               | 非対応                | 根拠範囲は domain model が持つ。Hostのコメント欄は無効（`comments:false`、`commentsButton:'disabled'`）                                                                                                                                                                                                                     |
| 外部提案 / headless                      | 実装予定（C03）       | `research.edits`（§7）。UIと同じ validator。preview無変更、apply時に base revision・権限を再検証、1 Undo                                                                                                                                                                                                                    |
| Shared editing                           | 非対応                | shared入口を登録しない（`sharedSessions:false`）。codecが必要で今回の範囲外                                                                                                                                                                                                                                                 |
| Template / linked reuse / token          | 非対応                | `nativeReuse:()=>false`、template domain に登録しない。再利用の単位が未定                                                                                                                                                                                                                                                   |
| Native JSON                              | 実装予定（N10）       | schema 1、draft と全保持版の検証                                                                                                                                                                                                                                                                                            |
| 外部形式                                 | 実装予定（C07）       | UTF-8 CSV。取り込み: 参加者、回答。出力: 回答、集計表、施策。Office・音声・動画・PDF・xlsx は非対応                                                                                                                                                                                                                         |
| 固定参照（成果物間）                     | 実装予定              | 保存版を図として Document・Slide・Design・Whiteboard へ（既存の固定参照 UI）。更新連動（follow）と値の引用は非対応                                                                                                                                                                                                          |
| 他Artifactを根拠にする（参照を受ける側） | 非対応                | 根拠の出典は同じ調査内の記録と回答だけ。外部ファイルは Host が記録・回答として取り込む。Issue の「既存Editorへの参照は固定版/権限を既存契約で解決」は、Research が参照元となる固定参照（下の行）に既存契約を使うことと解釈する                                                                                              |
| React/TSX bridge、大容量asset、offline   | 非対応                | 登録しない。録音などの大容量は Host                                                                                                                                                                                                                                                                                         |
| Browser                                  | 実装予定（C10の範囲） | desktop Chromium・mobile viewport（Playwright）・keyboard/focus。実機、他browser、screen reader は宣言しない                                                                                                                                                                                                                |

## 5. Native model（schema 1）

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
  label;
  state: 'draft' | 'published';
  supersedesId?: string;
  questions: Question[];
}
interface Question {
  id;
  lineageId;
  text;
  required: boolean;
  hypothesisIds: string[];
  type: 'text' | 'single' | 'multi' | 'scale' | 'number';
  options?: { id; label }[]; // single・multi のみ（2–50件）
  scale?: { min: number; max: number; minLabel?: string; maxLabel?: string }; // scale のみ。整数、1 <= max-min <= 10
  range?: { min?: number; max?: number; unit?: string }; // number のみ
}
interface Participant {
  id;
  pseudonym;
  attributes: Record<string, string>;
} // key は study.attributes にあるもの
interface Response {
  id;
  participantId;
  questionSetId;
  answers: Answer[];
}
type Answer = { id; questionId; excluded?: { reason: string } } & (
  | { value: string | number | string[] } // text: 空白だけでない文字列 / single: 選択肢ID / scale・number: 数値 / multi: 選択肢IDの配列（1件以上、重複なし）
  | { missing: 'skipped' | 'not-applicable' | 'unknown' }
);
interface Interview {
  id;
  participantId;
  title;
  questionSetId?: string;
  transcriptId?: string;
}
interface Transcript {
  id;
  interviewId;
  supersedesId?: string;
  segments: Segment[];
}
interface Segment {
  id;
  speaker: 'participant' | 'interviewer';
  label: string;
  startMs?: number;
  endMs?: number;
  text;
}
interface Evidence {
  id;
  codeIds: string[];
  note: string;
  source:
    | { kind: 'segment'; transcriptId; segmentId; start; end; quote }
    | { kind: 'answer'; answerId; start; end; quote };
}
interface Finding {
  id;
  statement;
  themeIds: string[];
  supportIds: string[];
  counterIds: string[];
  viewIds: string[]; // 定量の裏付けとして参照する名前付き集計
  state: 'hypothesis' | 'supported' | 'needs-review';
  counterChecked: boolean;
  qualification: string;
}
interface Journey {
  id;
  label;
  personaId?: string;
  stages: { id; label }[];
  entries: {
    id;
    stageId;
    lane: 'action' | 'touchpoint' | 'emotion' | 'pain' | 'opportunity';
    text;
    note: string; // inferred のとき推定の理由
    emotion?: -2 | -1 | 0 | 1 | 2;
    basis: 'observed' | 'self-reported' | 'inferred';
    evidenceIds: string[];
  }[];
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

### ID と参照

- 要素の ID は `^[A-Za-z0-9_-]{1,64}$`。次の要素の ID は Artifact 内で型をまたいで一意: 仮説、質問票、質問、参加者、回答票、回答、インタビュー、記録、発言、根拠、コード、テーマ、配置、発見、ジャーニー、ステージ、ジャーニー項目、ペルソナ、主張、施策、指標、名前付き集計。
- 例外: **選択肢ID** は1つの質問の中で一意で、全体の一意性の対象外。同じ系統の版の間で同じ選択肢IDは同じ選択肢を表す。新版は選択肢IDをそのまま引き継ぎ、同じIDは同じ選択肢を表す（文言の変更は許す）。`lineageId` も全体の一意性の対象外（同じ版の中では一意）。属性キーは `^[a-z][a-z0-9_]{0,31}$`。
- 新規IDは UI・提案側が `crypto.randomUUID()` で作り、編集の入力として渡す（command は pure）。ID の再利用は「同一性」で判定する。各要素の同一性 = 要素の種類＋種類ごとの同一性の値（質問票: 種類だけ、質問: `lineageId`、回答票: 参加者・版・各回答の質問と値または欠損理由（`excluded` は含めない）、回答: 回答票と質問、記録: 内容全体、インタビュー: 参加者、発言: 発話者と本文、根拠: 出典、配置: 根拠とテーマ、その他の種類: 種類だけ）。保持版のいずれかと現在の content に同じ ID があれば、同一性が一致しなければならない。一致すれば復元・削除の Undo・同じ要素の再追加として受け付け、一致しなければ（別の種類、別の出典の根拠など）「IDが以前の別の要素と同じです」で拒否する。同一性が種類だけの要素（発見・施策・テーマなど）は、同じ種類の新しい要素に削除済みIDを使うことを復元と区別できないため受け付ける（他の成果物の参照は保存版を持つので結び直しは起きない）。KPIツリーの意味の照合と同じ考え方。UI の編集はこの照合を準備する時点で行う（`prepareResearchEdit(content, edits, retainedVersions)`、KPIツリーの `prepareKpiEdit` と同じ形）。外部提案・headless の経路（`editBatchOperations`）は保持版を受け取らないため、現在の content との重複だけを apply 時に拒否し、保持版との照合は版の確定前（`beforeVersion`）と復元時（`restore`）の `assertResearchHistory` が行う。照合に失敗した draft は版として確定できず、理由（再利用されたID）を表示する。利用者は提案の採用を Undo して戻せる（R10 の負例）。復元と、版の保存後の削除の Undo は照合を通る（R05 の正例）。
- 下書き版の質問は `type` を含めて自由に変えられる（系統の互換は集計時に §6 で判定）。
- 移動など同一性の値（配置の根拠・テーマ、根拠の出典）を変える編集は、古い要素の remove と新しいIDの要素の put で表す。同じIDの put で同一性を変えると拒否する。
- 確定版の質問票は、確定版として現れる保持版・現在の draft のすべてで内容が同じでなければならない（下書きとして保存された版との比較はしない）。記録は、保持版と現在の draft の両方に残っている限り内容が同じでなければならない（確定後・追加後の変更を版の比較でも拒否。削除は §5 の表に従う）。

| 参照                                                   | 参照先                                                                      | 不変条件                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------ | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Question.hypothesisIds                                 | 仮説                                                                        | 重複なし                                                                                                                                                                                                                                                                                                     |
| QuestionSet.supersedesId                               | 確定版の質問票                                                              | 循環なし。1つの質問票を置き換える版は高々1つ（版の分岐なし）                                                                                                                                                                                                                                                 |
| Response.participantId / questionSetId                 | Participant / 確定版                                                        | 参加者×版で回答票は1件                                                                                                                                                                                                                                                                                       |
| Answer.questionId                                      | 同じ版の Question                                                           | 回答票の中で質問ごとに1件。値は型・選択肢・尺度・範囲に一致                                                                                                                                                                                                                                                  |
| Interview.participantId / questionSetId / transcriptId | Participant / 確定版の質問票（聞いた質問を固定するため） / 自分の最新の記録 | 記録の `interviewId` は自分。`supersedesId` は同じインタビューの記録（循環なし）。1つのインタビューの記録は1本の鎖（根は1つ、各記録を置き換える記録は高々1つ）で、`transcriptId` は鎖の末尾で、記録が1件以上あれば必須                                                                                       |
| Evidence.source                                        | 参加者の発言、または text 型の回答                                          | `speaker:'participant'` の発言、または除外されていない回答だけ（根拠のある回答は除外できない）。範囲は UTF-16 単位の半開区間 `0<=start<end<=長さ`、surrogate pair を切らず、`quote` が範囲の文字列と一致                                                                                                     |
| Evidence.codeIds                                       | Code                                                                        | 重複なし                                                                                                                                                                                                                                                                                                     |
| Theme.questionLineageIds                               | いずれかの質問票にある系統                                                  | 重複なし                                                                                                                                                                                                                                                                                                     |
| Placement                                              | Evidence・Theme                                                             | (evidenceId, themeId) は一意                                                                                                                                                                                                                                                                                 |
| Finding.supportIds / counterIds / themeIds             | Evidence / Evidence / Theme                                                 | 重複なし。同じ根拠を支持と反証に同時に入れない。`supported` は支持1件以上かつ `counterChecked`。反証があって `supported` なら `qualification` は空にできない                                                                                                                                                 |
| Journey.personaId、entry.stageId、evidenceIds          | Persona、同じジャーニーのステージ、Evidence                                 | `emotion` は `lane:'emotion'` に必須、他の lane には置けない。`observed`・`self-reported` は根拠1件以上。`inferred` は根拠なしでもよいが `note`（推定の理由）は空にできない                                                                                                                                  |
| Persona.criteria.attribute                             | study.attributes                                                            | values は1件以上                                                                                                                                                                                                                                                                                             |
| Participant.attributes                                 | study.attributes                                                            | 値は空でない文字列                                                                                                                                                                                                                                                                                           |
| Finding.viewIds                                        | NamedView                                                                   | 重複なし。発見の「定量の裏付け」として表示し、根拠をたどるとその条件のダッシュボードを開く。支持・反証の根拠（Evidence）の件数には数えない                                                                                                                                                                   |
| Action.findingIds                                      | Finding                                                                     | 重複なし                                                                                                                                                                                                                                                                                                     |
| NamedView                                              | 系統・確定版・属性                                                          | `questionSetIds` は1件以上・重複なし。`filters[].values` は1件以上・重複なし。対象の系統は single・scale・multi・number・text のいずれでもよいが、`crossBy` があれば対象は single・scale・multi、`crossBy.lineageId` は single・scale で対象と別の系統。選んだ版の系統（と `crossBy.lineageId`）が互換（§6） |

数値は finite。時刻は整数ms、非負、`startMs<=endMs`。文字数上限: 発言 20,000、その他の文字列 4,000（UTF-16）。件数上限: 参加者 5,000、質問票 100（各質問 200）、回答票 20,000（回答の合計 200,000）、インタビュー 2,000、記録 4,000（1記録の発言 5,000、発言の合計 100,000）、根拠 20,000、コード・テーマ各 500、配置 50,000、発見・施策各 2,000、ジャーニー・ペルソナ各 200。native content の JSON は 16 MiB 以下。超過は保存・取り込み前に拒否し、途中保存しない。未知の field・schema・型は拒否。

上限の関係: Host の native artifact（draft と全保持版）は 64 MiB（`hostNativeArtifactByteLimit`）で、超える保存は Host の既存の拒否になる。固定参照の参照元は保存版 2 MiB・JSON 150,000 要素以下（`referenceLimits`）で、超える保存版は参照の作成時に既存の参照 Host がエラーとして断る（§8）。

### 記録の貼り付け書式

1行に1発言: `[時刻] 話者: 本文`。時刻（`h:mm:ss` または `mm:ss`）は省略可で、ある場合は `startMs`。`話者:` も省略可（コロンは半角 `:` と全角 `：` のどちらでもよい）。話者が `I`・`インタビュアー`・`Interviewer` なら `speaker:'interviewer'`、それ以外は `participant`（`label` に話者名を保持、省略時は空）。`話者:` のない行は直前の発言の続き（改行で連結）。空行は無視。preview で発言の件数と話者の内訳を見せてから確定する。

### 削除と変更の挙動

| 対象                       | 削除・変更                                                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 確定版の質問票・質問       | 変更不可。削除は回答票・インタビュー・名前付き集計・新版（`supersedesId`）が参照せず、テーマの関係する質問の系統がその版だけにある場合でもない場合だけ                                                                                                                                                                                                                                                                                |
| 下書き版の質問票           | テーマの関係する質問の系統がその版だけにある場合は削除を拒否                                                                                                                                                                                                                                                                                                                                                                          |
| 下書き版の質問             | 自由に編集・削除。ただしその系統をテーマが参照し、他の版に同じ系統がなければ削除を拒否                                                                                                                                                                                                                                                                                                                                                |
| 仮説                       | 質問が参照していれば拒否                                                                                                                                                                                                                                                                                                                                                                                                              |
| 属性                       | 参加者の値・ペルソナの条件・名前付き集計が使っていれば拒否。名前変更（label）は自由                                                                                                                                                                                                                                                                                                                                                   |
| インタビューの参加者の変更 | 根拠または記録があれば拒否（根拠の参加者が変わるため）                                                                                                                                                                                                                                                                                                                                                                                |
| 参加者                     | 回答票・インタビューがあれば拒否                                                                                                                                                                                                                                                                                                                                                                                                      |
| 回答票                     | 根拠が参照していれば拒否。回答票ごとの削除だけで、回答単位の削除・値の変更は非対応。既存の回答票の put は `answers[].excluded` の変更だけを受け付け、それ以外の変更は拒否する（UI・headless・提案のすべて）                                                                                                                                                                                                                           |
| インタビュー               | 根拠が参照していれば拒否。参照がなければ記録もまとめて削除（1編集）                                                                                                                                                                                                                                                                                                                                                                   |
| 記録（Transcript）         | 単独の削除は拒否（記録はインタビューの削除と一緒にだけ消える）。不変。訂正は新しい記録の追加（`supersedesId`）とインタビューの切替を1編集で行う                                                                                                                                                                                                                                                                                       |
| 根拠                       | 配置・発見・ジャーニー・ペルソナが参照していれば拒否。「参照も外して削除」は外す件数を表示して確定する1編集。支持が0件になる発見は同じ編集で `hypothesis` に戻す。根拠が0件になる観察・自己申告のジャーニー項目が出る場合は拒否し、その項目を示す                                                                                                                                                                                     |
| コード                     | 根拠から外して削除（件数表示、1編集）                                                                                                                                                                                                                                                                                                                                                                                                 |
| テーマ                     | 発見が参照していれば拒否。参照がなければ配置もまとめて削除し、根拠は未分類に戻る（1編集）                                                                                                                                                                                                                                                                                                                                             |
| 統合（テーマA→B）          | Aの配置をBへ移し（新しいIDの配置に置き換える）、同じ根拠の配置が両方にあればBの配置を残す（支持と反証が食い違えば統合を拒否）。発見の themeIds の A は B へ置き換え、重複は1つにする。Bの関係する質問は A と B の和集合（重複なし）にする。Aを削除（1編集）                                                                                                                                                                           |
| 発見                       | 施策が参照していれば拒否                                                                                                                                                                                                                                                                                                                                                                                                              |
| ペルソナ                   | ジャーニーが参照していれば拒否                                                                                                                                                                                                                                                                                                                                                                                                        |
| 名前付き集計               | 発見が参照していれば拒否                                                                                                                                                                                                                                                                                                                                                                                                              |
| ジャーニー・施策・指標     | 参照されないので削除できる（他の成果物の固定参照は保存版の図を持つので影響しない）                                                                                                                                                                                                                                                                                                                                                    |
| ステージ                   | 項目があれば項目もまとめて削除（件数表示、1編集）                                                                                                                                                                                                                                                                                                                                                                                     |
| 旧版の記録を指す根拠       | 「旧版」と表示し、集計・マトリクス・発見の根拠数には数える（その時点の観察として有効）。付け替えは新しい記録で同じ引用文が1か所だけ見つかる場合に preview して確定する1編集: 新しいIDの根拠（コード・メモを引き継ぐ）を put し、配置・発見の支持/反証・ジャーニー・ペルソナの参照を新しいIDへ書き換え、古い根拠を remove する。引用文が同じなので反証の確認（`counterChecked`）は変えない。見つからない・複数なら手動で範囲を選び直す |

## 6. 分析の定義（決定的、保存しない）

**質問の互換**: 選んだすべての版にその系統の質問があること（ない版があれば「選んだ版に質問がありません」で拒否。クロス軸の系統も同じ）。版の間で、同じ `lineageId` で `type` が同じ、single/multi は選択肢IDの集合が同じ、scale は min/max が同じ、number は unit が同じ。文言だけの違いは「版によって文言が違います」と注記して集計できる。互換でない版を一緒に選ぶと集計を拒否する。ここまでは確定版の内容だけで決まるので、名前付き集計の保存時に検査する（§5）。同じ参加者が選んだ複数の版に回答している場合は回答によって後から起こりうるため、保存の不変条件にはせず集計の時点で拒否する: ダッシュボードはその条件で「集計できません（参加者 P.. が複数の版に回答）」を表示し、発見の定量の裏付けは名前付き集計に同じ注記を付け、固定参照の作成は `error` で断る（作成済みの参照は保存版の図を持つので変わらない）。R04 に単体試験。

**集計**（条件 = 系統、版、属性フィルタ、分母 `base`）

- 対象 = 属性フィルタに合う参加者の、選んだ版の回答票。フィルタに合うのに選んだ版の回答票がない参加者は「回答票なし」として別に数え、対象に入れない。属性が未設定の参加者は、その属性のフィルタに合わない。1つのフィルタの値は「いずれか」、複数のフィルタは「すべて」で組み合わせる（ペルソナの条件も同じ）。
- 各回答票の当該質問は、`excluded` があれば除外（除外は「聞かれた」には数える）、そうでなく `missing` または回答がなければ欠損（理由別、回答なしは「記録なし」）、それ以外は有効。
- 互換な版で選択肢の順・文言・尺度の端の文言が違うときは、選んだ版のうち `questionSets` の配列で最後の版の定義を表示に使う。分母が0のときの割合は「—」。
- 分母: `base:'valid'` は有効の件数、`base:'target'` は対象の件数（除外・欠損を含む）。
- single・scale: 選択肢（定義順）・尺度の点（小さい順）ごとの件数と分母に対する割合。
- multi: 選択肢ごとの選んだ件数と分母に対する割合。合計が100%を超えることを表示。
- scale・number: 有効の平均・中央値（偶数件は中央2値の平均）・最小・最大。
- text: 有効件数と回答一覧。
- クロス集計: 列は対象の質問（single・scale・multi。number・text は拒否）。行は属性値（出現する値を `localeCompare('ja')` の順、未設定の「（属性なし）」は最後）または別の質問（single・scale のみ。同じ回答票の回答。除外・欠損・記録なしは「（欠損）」行）。行の質問も選んだ版の間で互換でなければ拒否。セルは件数、行の割合の分母は `base` をその行に当てはめたもの。`base:'target'` では「除外」「欠損」の列を加え、行の合計が対象の件数になる（multi を除く）。multi では1人が複数の列に数えられる。
- 割合は画面・CSVとも小数1桁（四捨五入）、件数は整数のまま。
- fixture 検算（R04）: Q01（scale 1–5）対象12・有効10・欠損2（skipped 1、記録なし1）、度数 1:1、2:3、3:2、4:3、5:1、平均 3.0、中央値 3、`base:'target'` の割合は 12 が分母。Q02（multi）の合計割合が100%を超える。P10 の Q01 を除外すると有効9・除外1。

**マトリクスのセル**（参加者 p × テーマ t）: 根拠の参加者は記録→インタビュー、回答→回答票から導出。p の根拠が t に支持のみ→支持、反証のみ→反証、両方→両方。根拠がない場合、t の関係する質問（系統）を p が聞かれていれば「言及なし」、関係する質問があるのに聞かれていなければ「未質問」、関係する質問が設定されていなければ「判定不能」。「聞かれた」= その系統を含む質問票を持つインタビューがある、または p の回答票にその系統の回答があり `missing:'not-applicable'` でない（いずれも p 自身のインタビュー・回答票に限る）。

**少数意見**: マトリクスの属性フィルタを通った参加者（表示している行）だけで、テーマごとに支持の人数 S（支持または両方の参加者）と反証の人数 C（反証または両方の参加者）を数える。両方が1以上で数が異なるとき、少ない側だけの状態のセル（支持のみ、または反証のみ）に「少数意見」を付け、両方のセルには付けない。根拠のある参加者が1名だけのテーマ（重複なしで数える）には「1名のみ」と表示する。どちらの場合もセルや根拠を隠さない。列ごとの支持人数・反証人数・根拠数も同じく表示している行だけで数える。

**発見の表示**: 状態 `hypothesis`=仮説、`supported`=根拠で支持（支持1件以上、反証を確認済み）、`needs-review`=要再確認（利用者が付ける。旧版の根拠や新しい反証があるとき用）。反証の欄は「反証 n件」「反証を確認済み（反証なし）」（反証0件で counterChecked）・「反証を確認済み」（反証あり）「反証は未確認」を区別する。`qualification` は限定条件（対象・条件の範囲）。

**必須の質問**: `required` の質問の欠損は回答として受け付け、ダッシュボードで「必須の欠損 n件」（`missing` と記録なしの合計。除外は含めない）と表示する（収集時の検査は Host の責務）。

**ペルソナ**: 該当人数 = 条件すべてを満たす参加者の数。条件外の参加者の根拠には「セグメント外」と表示。

**施策優先順位**: 影響と工数が両方ある施策だけを図に置く。一覧の並びは影響の降順、同じなら工数の昇順、同じなら配列の順。影響・工数のどちらかがない施策は「未評価」として一覧の最後に配列の順で並べる。合成スコアは作らない。

## 7. 操作と履歴

全ての編集は `research.edits`（一括）を `prepareResearchEdit` で pure command に変換し、適用後の content 全体を validator で検査する。UI の各操作はこの一括を組み立てる関数を通る。headless と提案も同じ一括。

一括の要素（上から順に適用し、途中で失敗すれば全体を拒否）。削除の拒否条件と「既存の回答票の put は除外の変更だけ」は各要素を適用する時点の content で検査する。同じ一括の中で remove した ID を put することは拒否する（作り直しは新しいID）。

- `{ type: 'study', study }`: `study` 全体を置き換える（目的・仮説・属性）。
- `{ type: 'put', collection, item }`: top-level の要素を ID で追加・置換する。`collection` は `questionSets`・`participants`・`responses`・`interviews`・`transcripts`・`evidence`・`codes`・`themes`・`placements`・`findings`・`journeys`・`personas`・`actions`・`namedViews`。入れ子（質問、回答、発言、ステージ・項目、主張、指標）は親を丸ごと put する。新規は末尾に追加、置換は位置を保つ。
- `{ type: 'remove', collection, id }`: §5 の削除表のまとめて消す挙動（インタビュー→その記録、テーマ→その配置、コード→根拠から外す）は、この1つの remove が行う（UI・headless・提案のすべて）。`remove transcripts` は常に拒否。既に存在しない ID（同じ一括の前の要素で消えたものを含む）の remove は拒否。根拠の「参照も外して削除」は、参照する要素の put を先に並べてから根拠を remove する一括として UI が組み立てる。
- `{ type: 'order', collection, ids }`: その collection の全IDの並べ替え。`questionSets`・`themes`・`journeys`・`personas`・`actions` だけで、他の collection は拒否。入れ子の並べ替えは親の put。

| 操作                             | 一括の中身                      | Undo                                   | 拒否                                                                                                                          |
| -------------------------------- | ------------------------------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| 質問の編集・並べ替え             | 下書き版の put                  | 1編集                                  | 確定版、型と選択肢の不整合                                                                                                    |
| 版の確定・新版                   | 版の put（状態）／新版の put    | 1編集                                  | 質問0件、既に確定                                                                                                             |
| 回答CSV・参加者CSV               | 回答票・参加者の put を全行     | preview後に1編集                       | 列不足、未知ID、型・選択肢不一致、重複、上限。1行でも誤りがあれば全体を拒否、Cancel は無変更                                  |
| 根拠作成・コード                 | 根拠・コードの put              | 1編集                                  | 引用文不一致、面接者の発言、新しい根拠（一括の前にない ID）の出典が置き換えられた記録（全経路。既存の旧版の根拠は有効なまま） |
| 配置・統合                       | 配置・テーマ・発見の put/remove | drag中はpreview、確定で1編集           | 存在しない対象、統合の立場の食い違い                                                                                          |
| 発見・施策・ジャーニー・ペルソナ | 対象の put                      | 1編集（文字入力は入力欄の確定まで1つ） | §5 の不変条件                                                                                                                 |
| 名前付き集計                     | NamedView の put/remove         | 1編集                                  | 互換でない版                                                                                                                  |
| 外部提案                         | 同じ一括                        | apply で1編集                          | base revision 不一致、read-only、検証失敗、上限超過                                                                           |

- `prepareResearchEdit` 自体には要素数の上限を設けない（CSV の取り込みは1編集で最大5,000行の回答票を put する）。件数・byte の上限は §5 の content の上限で検査する。
- 新しい反証の規則（一括の結果に対する検査で、`prepareResearchEdit` が UI・headless・提案のすべてで行う）: 発見ごとに、一括の前の content のその発見の `counterIds` になかった ID（新しい発見ではすべての ID）を新しい反証とする。付け替えは除く: 一括の前にその発見の `counterIds` にあった根拠 E1 が同じ一括で remove され、その位置を引用文が同じ根拠 E2 が置き換えた場合だけ。新しい反証があれば、結果の `counterChecked` は false、`state` は `supported` 以外でなければならない。UI で反証を加える操作はこれに合わせて `counterChecked:false` にし、`supported` なら `needs-review` にする。
- 提案・headless の上限は既存の `editBatchOperations` のまま（1つの `research.edits` 操作は 64 要素・edits 文字列 20,000 字まで、1提案は既存の上限どおり複数の操作を持てる。提案の採用は既存の契約どおり全操作をまとめて1つの transaction・1 Undo）。大きな取り込み（CSV、長い記録）は UI だけの操作で、提案では扱わない（上限超過は理由付きで拒否）。
- 提案の差分（`entriesDiff`）は、根の項目（id `''`、`study` と各 collection のID順）と、要素ごとの項目 `collection:id`。入れ子の変更は親の項目の properties の差として示す。表示単位（`display.units`）は根の項目「調査の設定」と、top-level の collection ごとに1つ: 質問票、参加者、回答票、インタビュー、記録、根拠、コード、テーマ、配置、発見、ジャーニー、ペルソナ、施策、名前付き集計。
- 文字入力は `useEditorInput` の入力欄が持ち、Enter（複数行は Ctrl/⌘+Enter）・blur・ビュー切替で確定し、Esc で取り消す。IME変換中の Enter は確定しない。入力が未確定のままの保存・Undo・ビュー切替は既存の入力境界が先に確定させるか、拒否文言（`pendingInputs`）を出す。
- 選択・フィルタ・検索・drag の途中・開いているパネルは content と履歴に入れない。
- Read-only では編集UIを無効にし、command 入口（Host の execute、headless、提案の apply）でも拒否する。選択・フィルタ・根拠をたどる・CSV出力・保存版の閲覧はできる。
- AI は Host が実行し、結果は `research.edits` の提案として届く。

## 8. Surface・Host・保存・形式

- `research-core`: model、validation（`researchProblem`、`assertResearchContent`、`assertResearchHistory`、`assertResearchVersions`）、edits（`prepareResearchEdit`）、analysis、csv、transcript の貼り付け、sample。React/DOM 非依存。
- `research`: `ResearchSurface`（props: `content`、`readOnly`、`inputs`、`execute(edits)`（拒否は理由の文字列を返す）、`onSelection(id)`、`onDownload(fileName, text)`、`EditorWorkspaceProps<ResearchView>`（`workspace`・`onWorkspaceRequest`・`onWorkspaceTransition`。`ResearchView` は `questionnaire`・`interview`・`affinity`・`matrix`・`dashboard`・`journey`・`persona`・`priority`））、package CSS（`.research-*`、container に閉じる）、`./kind`（`researchKind`、operations、display units）、`./sample`。
- 通常Host（Playground）: `researchKind` を office の種類に登録し、`hostKind` で `session:'local'`、`sharedSessions:false`、`nativeReuse:()=>false`、`comments:false`、`commentsButton:'disabled'`、`flushBeforeReadOnly:true`、`pendingInputs`、`beforeVersion`・`restore` で `assertResearchHistory`。`strictCapture` は使わない。この flag は版の取り込みで付随データや固定参照の写しを厳密に照合するためのもので、Research の版は draft の content だけを確定し、その draft を `beforeVersion` の `assertResearchHistory` がそのまま検査する。`kinds/office/records.ts` に `recordKind(researchKind, { storedVersionHashes: true, reusableAdapter: noReusable, verifyStored, importExtras })` を登録する。`verifyStored`・`importExtras` は `assertResearchVersions`（draft と全保持版の content の検証と、保持版どうしの同一性・確定版・記録の照合。draft とは比べない）を呼ぶ（R08/N10）。draft と保持版を比べる検査（同一性、確定版の質問票の内容、記録の内容）は UI の編集の準備・`beforeVersion`・`restore` だけで行う（開く・import では行わない）ので、提案で再利用されたIDを含む draft も再読込後に開ける。その draft は版として確定できず、理由とIDが表示される。その間は UI の編集の準備でも同じ理由で拒否されるため、編集画面に理由とIDを表示し、利用者は該当の要素を削除するか保存版を復元して戻す（R10 の負例に再読込と、確定版の質問票を消して別の内容で戻す提案を含める）。KPIツリー固有の別タブ保護（`putIfUnchanged`）には加えない。別のタブが保存した版を上書きしうるのは他の種類と同じ既存の Playground の制限で、Research が追加で保証するものではない（検証報告に制限として記載）。native JSON の保存・版・restore・import/export は Playground の既存経路。
- 独立Host: `tests/fixtures/research`（public API と package CSS だけ、自前の `EditorSession`・保存失敗の模擬・read-only 切替・ダウンロード）、`vite.research.config.ts`、`playwright.research.config.ts`、Playwright suite `research.embed`。
- 保存失敗: Host の既存表示（未保存・retry）。遅延した保存結果は新しい draft を上書きしない（既存の StorageAdapter 経路）。
- CSV（UTF-8、BOM可、RFC 4180、`parseCsvText`）:
  - 参加者: `participant_id, pseudonym, <属性キー>...`。未知の属性キー列は拒否。空の属性セルは未設定。既存の参加者IDは拒否（追加のみ）。
  - 回答（縦持ち）: `response_id, participant_id, question_set_id, question_id, answer_id, value, missing, excluded_reason`。1行が1回答。`question_id` 以降がすべて空の行は回答のない回答票（`answers: []`）を表す。multi は選択肢IDの JSON 配列（重複は拒否）、scale/number は数値、`missing` は `skipped|not-applicable|unknown`（value と同時に書けない。回答の行で value と missing が両方空なら拒否。text の空白だけの値は拒否）。`excluded_reason` が空でなければその回答は除外。同じ回答票の行は版と参加者が一致すること。`answer_id` が空なら取り込み時に UI が新しいIDを作る（出力には必ず書く）。ID の規則（64字以内）を満たさない、または既存・保持版のIDと重なる行があれば全体を拒否。既存の回答票IDも拒否（追加のみ）。削除した回答票と同じIDでは取り込めないため、訂正は新しい `response_id` で行う。
  - 出力は Surface の操作（ダッシュボードの「回答CSV」「この集計のCSV」、施策優先順位の「施策CSV」）で作り、Host の `onDownload` に渡す（Playground と独立Host がファイルとして保存）。参加者CSV・回答CSVは同じ形で取り込める（往復の対象は、同じ質問票を持つ別の調査。参加者CSV→回答CSVの順に取り込む）。取り込みの画面に「このEditorが出力したCSV」の選択（既定はオフ）があり、オンのときだけ `parseCsvText` の `decodeFormulaGuard` で式の無害化の `'` を戻す。オフでは先頭の `'` も文字として残る（loss の表示に記載）。集計CSVは1行目 `条件,<系統>,<版ID;…>,<フィルタのJSON>,<base>,<クロス軸（属性キーまたは系統、なければ空）>`、2行目 `件数,対象 n,有効 n,欠損 n,除外 n,回答票なし n`、3行目以降は単純集計なら `区分,件数,割合(%)`、クロス集計なら `行,<列の区分…>`（件数）。施策CSVは `action_id,title,state,impact,effort,confidence,finding_ids,measure_id,measure_name,unit,baseline,baseline_basis,target`（指標ごとに1行、指標がない施策は指標の欄を空にした1行、`finding_ids` は JSON 配列）。参加者CSVは取り込みと同じ列。`csvField` で式を無害化。ボタンの横に「CSVには根拠・配置・発見・履歴は含まれません」と表示する。Read-only でも出力できる。Host の export メニュー（`hooks.exports`）は使わない。
- 固定参照（`researchReferenceAdapter`、domain `research`、`modes:['fixed']`）: 対象 `{kind:'research-aggregate', viewId:<NamedView id>}`（single・scale・multi は選択肢・尺度の順の横棒、number は平均・中央値・最小・最大の表、text は有効件数のみ。どれも n・欠損・除外の注記つき。クロス軸がある名前付き集計は件数のクロス表）、`{kind:'research-findings', viewId:'findings'}`（発見の一覧と支持・反証の数・状態）、`{kind:'research-priority', viewId:'actions'}`（影響×工数の図と未評価の一覧）。図は `drawingSvg` で描き、選択肢・尺度の順を保ち日本語の見出しを使う。保存版だけを読み、存在しない名前付き集計は `missing-target`、互換でない集計・不正な保存版は `error`、その他の対象は `unsupported`。権限・版の検証、失効時の非表示、参照元の大きさの上限は既存の参照 Host が行う。Playground の参照元一覧に Research の3対象を追加する。

## 9. 安全性・performance

- 文字列はすべて text として描画（HTML・eval・URL取得なし）。CSV は `csvField` で式を無害化。提案内の文章はデータ。
- 参加者は仮名ID。連絡先・録音同意・匿名化は Host。新しい第三者依存は追加しない。
- 測定の仮budget（未測定、OEP全体の性能受け入れ停止を解除しない）: 1,000名×20問・根拠5,000・テーマ30で、集計 p95 300 ms、ビュー切替 p95 200 ms、編集 p95 100 ms（desktop Chromium、5 warmup＋30回）。

## 10. 要求と受け入れ条件・検証の対応

| #   | 要求（Issue #276）                                                                                                                           | 受け入れ条件       | 検証                                                                                                                                                                                                                                                                                                                  |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R01 | 8ビューを1つの native model の投影にする                                                                                                     | N01, N07           | e2e: 同じ根拠を全ビューで確認・編集                                                                                                                                                                                                                                                                                   |
| R02 | 原文・解釈・発見・施策の区別、トレーサビリティ                                                                                               | N02, N08           | unit: 参照検証／e2e: 施策→原文、並べ替え・削除・再読込後の選択の追跡（N08）                                                                                                                                                                                                                                           |
| R03 | 反証・少数意見・欠損・未観測の区別                                                                                                           | N02                | unit: マトリクス6状態・少数意見・発見の反証表示（新しい反証で確認済みが外れる）・集計の欠損、属性フィルタ後の少数意見／e2e: セル表示                                                                                                                                                                                  |
| R04 | 集計条件・分母・版                                                                                                                           | N02                | unit: §6 の fixture 検算（target/valid、除外、multi、中央値、クロス、回答票なし、互換拒否）                                                                                                                                                                                                                           |
| R05 | 安定ID・参照・削除時の挙動                                                                                                                   | N02, N04           | unit: §5 の表の各行、保持版との照合、回答票の put は除外だけ（headless・提案でも）、下書きで保存した質問票の確定、復元と保存後の削除の Undo が通る                                                                                                                                                                    |
| R06 | Command・Undo/Redo・atomic                                                                                                                   | N04, N05           | unit＋e2e                                                                                                                                                                                                                                                                                                             |
| R07 | Immutable version・draft・保存失敗                                                                                                           | N03, N10           | e2e（Playground・独立Host）・unit（history、選択・ビュー切替で content hash が変わらない（N03））                                                                                                                                                                                                                     |
| R08 | Native import の検証                                                                                                                         | N10                | unit＋e2e（壊れたJSONの拒否）                                                                                                                                                                                                                                                                                         |
| R09 | Read-only を全入口で                                                                                                                         | N09                | e2e: button/shortcut/paste、unit: headless・提案                                                                                                                                                                                                                                                                      |
| R10 | 外部提案 preview/apply/reject・stale                                                                                                         | C03                | unit（operations conformance、削除済みIDを再利用する提案は版の確定で拒否）＋e2e（Playground の提案）                                                                                                                                                                                                                  |
| R11 | CSV 入出力・式の無害化・loss                                                                                                                 | C07                | unit＋e2e（取り込み preview・Cancel・出力の再読込、「このEditorが出力したCSV」のオン・オフでの `'` の扱い）                                                                                                                                                                                                           |
| R12 | 固定参照                                                                                                                                     | 固定参照の既存契約 | unit: 3対象の投影、`missing-target`・`error`・`unsupported`、follow の拒否、同じ保存版から同じ図／e2e: 保存版の集計図を Document へ挿入、名前付き集計を消した新版でも挿入済みの図が残る、2 MiB 超の保存版は参照元として断られる、読取権限を失った参照元の図は表示されない（既存の参照 Host の負例を Research で実行） |
| R13 | 独立Host・public API                                                                                                                         | N06                | e2e（research.embed）・build                                                                                                                                                                                                                                                                                          |
| R14 | Keyboard・focus・mobile・狭幅                                                                                                                | N11, C10           | e2e desktop/mobile、スクリーンショット確認                                                                                                                                                                                                                                                                            |
| R15 | 日本語入力                                                                                                                                   | C01                | e2e（composition）＋実IME確認の記録                                                                                                                                                                                                                                                                                   |
| R16 | Untrusted content                                                                                                                            | N12                | unit（HTML文字列・CSV式）                                                                                                                                                                                                                                                                                             |
| R17 | 非対応能力の入口無効                                                                                                                         | N07, N09           | unit（hostKind hooks）・e2e（コメント・共有）                                                                                                                                                                                                                                                                         |
| R18 | 検証の再現・回帰                                                                                                                             | N13                | lint/typecheck/unit/build/tooling/e2e:affected                                                                                                                                                                                                                                                                        |
| R19 | 文書・API・能力の一致                                                                                                                        | N14                | README・status・検証報告                                                                                                                                                                                                                                                                                              |
| R20 | 代表シナリオ（全8ビュー横断）                                                                                                                | N01–N11            | e2e `research-playground.spec.ts`                                                                                                                                                                                                                                                                                     |
| R21 | 質問票・インタビューの操作（§3 の各操作、確定版の変更拒否、記録の貼り付け書式）                                                              | N04                | unit（各 edit builder と貼り付けの解析）＋e2e                                                                                                                                                                                                                                                                         |
| R22 | アフィニティ・マトリクスの操作（移動・別テーマへの追加・統合・発見の作成と反証の確認のリセット、旧版の根拠の付け替えで参照が新しいIDへ移る） | N04, N08           | unit＋e2e                                                                                                                                                                                                                                                                                                             |
| R23 | ジャーニーの規則（感情の lane、観察・自己申告の根拠、推定の理由）と操作                                                                      | N02, N04           | unit＋e2e                                                                                                                                                                                                                                                                                                             |
| R24 | ペルソナの該当人数・セグメント外の表示と操作                                                                                                 | N02, N04           | unit＋e2e                                                                                                                                                                                                                                                                                                             |
| R25 | 施策優先順位の並び・未評価の一覧・指標と操作                                                                                                 | N02, N04           | unit＋e2e                                                                                                                                                                                                                                                                                                             |

N10 の旧schemaの読み取りは、schema 1 が最初の版のため N/A（未知の schema は拒否する負例だけを確認する）。N12〜N14 は全段階に適用する。C02、C04–C06、C08、C09 は非対応のため N/A（入口が無効である根拠を検証報告に書く）。

## 11. 実装順序

| 段階          | 変更対象                                                                                                                                                                                                                                                                                                                                                                        | 依存 | 完了の確認           | 失敗時                                                                                  |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | -------------------- | --------------------------------------------------------------------------------------- |
| I1 pure model | `packages/research-core`（model・validation・edits・analysis・csv・transcript・sample）、unit                                                                                                                                                                                                                                                                                   | なし | R02–R08, R11 の unit | validator を直し、§5 の表と矛盾しないことを先に確認                                     |
| I2 Surface    | `packages/research`（8ビュー、CSS、kind、operations、display units）、`tests/fixtures/research`、`vite.research.config.ts`、`playwright.research.config.ts`                                                                                                                                                                                                                     | I1   | R01, R13–R15 の e2e  | 操作が設計と違う場合は設計を改訂して再レビュー                                          |
| I3 通常Host   | `apps/playground/src/model.ts`（`Kind`、content の判定）、`kinds/office.ts`・`kinds/office/research.tsx`・`surfaces.ts`・`records.ts`、`app/native.ts`、`app/reference-source.ts`、`packages/reference-adapters`、`packages/kind-catalog`、`docs/agent-operations-catalog.json`・`docs/deliverable-display-catalog.json`、`tests/playwright/suites.ts`、`scripts/e2e/areas.mjs` | I2   | R07–R12, R17         | 既存の種類の回帰（kind-catalog・display-coverage・operations-coverage・surfaces）を直す |
| I4 検証・文書 | e2e（desktop/mobile/embed）、package README、status、利用ガイド、検証報告                                                                                                                                                                                                                                                                                                       | I3   | 全R、N01–N14         | FAIL は記録し原因を直して再検証。NOT RUN を残さない                                     |

1つの実装PR（I1〜I4）とし、独立したレビュアーが最新HEADを確認してからマージする。

## 12. 決定事項

- kind `research`、package は core と Surface の2つ（KPIツリーと同じ形）、領域 office。
- 固定参照は図（3対象）だけ。値の引用・更新連動・他Artifactを根拠にすることは非対応（§4）。
- 共同編集・template・reuse は非対応。入口を無効にする。
- 未決事項なし。実装中に操作設計を変える場合は本書を改訂し再レビューする。
