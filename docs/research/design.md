# Research Editor 設計

| 項目                    | 内容                                                                                                                  |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Editor / kind / package | Research Editor / `research` / `@editor-platform/research-core`（pure）・`@editor-platform/research`（Surface・kind） |
| 版・更新日              | 0.2（設計レビュー反映）/ 2026-12-24                                                                                   |
| 対象                    | [Issue #276](https://github.com/ryo0221/open-editor-platform/issues/276)                                              |
| 段階                    | 設計。実装・検証は未実施（[設計レビュー記録](../verification/research-editor/design-review.md)）                      |

[開発ガイド](../editor-development.md)・[受け入れ条件](../editor-acceptance.md)・[固定参照](../artifact-references.md)に従う。0.1（PR #277）からの変更点と理由はレビュー記録にまとめる。

## 1. 目的、利用者、境界

UXリサーチャー、PM、コンサルタント、業務改善担当が、質問設計、聞き取り・回答の取り込み、分類・比較、根拠付き発見、施策と検証指標の整理を一つの調査（1 Artifact）として行う。観察（原文・回答）、解釈（コード・テーマ）、発見、施策を区別し、頻度だけで重要性を断定せず、反証・少数意見・欠損・未観測を保持する。

既存Editorとの差: Dataのレコード／Chart、Documentの本文、Whiteboardのcanvas、Graphの関係だけでは、質問版と回答の対応、原文範囲と分類・発見・反証の意味、集計の分母と条件、同一IDのビュー間同期を保証できない。そのため独立した research native model を一つ持ち、8つのビューはその投影とする。ビューは別Artifactでも別正本でもない。Dataの表・Chartなど汎用の表示部品が適合する箇所は public API を再利用する（§2）。

正常操作例: (1) 確定した質問票の回答CSVを取り込み集計する、(2) 発言範囲を選択して根拠を作りコードを付け、テーマへ分類してマトリクスで比較する、(3) 支持・反証を添えて発見を作り、施策と検証指標へ接続し、施策から原文まで遡る。
拒否例: (1) 出典範囲と引用文が一致しない根拠、確定版でない質問票への回答、選択肢にない値、(2) 古い提案の採用、読取権限を失った参照の表示、(3) 依存のある根拠の黙示削除、欠損をゼロとして数える集計、read-only中の変更。

**OEPの責務**: 入力済みデータのローカル編集、決定的な集計・判定、native検証、提案の preview/apply/reject、CSV入出力、保存版を図として渡す固定参照 adapter。
**Hostの責務**: 認証、組織・権限、永続化、録音・音声認識（文字起こし）、外部アンケートの配信・回答収集、AI実行・費用・承認、匿名化運用、PIIの扱いの判断、プロジェクト・要求管理。製品固有の名称・工程は native model に入れない。公開サンプルは合成データのみ。

## 2. 再利用するものと新しく作るもの

| 必要なもの                                  | 使う既存部品（public entry）                                                                                                                                                        | 新規に作るもの                      |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| 種類の登録・作成・検証・表示単位            | `@editor-platform/artifact-kinds`（`defineKind`、`display.units`）                                                                                                                  | `researchKind`                      |
| Headless・外部提案・差分レビュー            | `@editor-platform/artifact-kinds/operations`（`editBatchOperations`、`entriesDiff`、conformance）                                                                                   | `research.edits`（put/remove 一括） |
| 履歴・Undo/Redo・transaction                | `@editor-platform/editor-core`（`EditorSession`、`EditorCommand`、`EditorInputs`）                                                                                                  | なし                                |
| ビュー切替（IME・drag中の保留、入力の確定） | `@editor-platform/editor-ui`（`useEditorWorkspace`、`useEditorInput`、`CommitInput`、`IconButton`、`Menu`、`Dialog`）                                                               | 8ビューのタブ／狭幅メニュー         |
| CSV の解析・出力と式の無害化                | `@editor-platform/structured-data/model`（`parseCsvText`、`csvField`）                                                                                                              | 回答・参加者の列対応と検証          |
| 集計図                                      | `@editor-platform/structured-data/charts`（`chartSvg`）に集計表を一時 Data として渡す                                                                                               | 集計表                              |
| 固定参照（図）                              | `@editor-platform/artifact-references`（`ReferenceAdapter`、`svgReferenceProjection`）、`@editor-platform/reference-adapters`（`nativeReferenceAdapters`）、Playground の参照元一覧 | `researchReferenceAdapter`（§8）    |
| 通常Host                                    | Playground の `hostKind`（`session:'local'`、`sharedSessions:false`、`nativeReuse:false`、`beforeVersion`、`restore`、`exports.download`）、native import（`app/native.ts`）        | 登録と hooks                        |
| 独立Host                                    | KPIツリーと同じ形（`tests/fixtures/<kind>`、`vite.<kind>.config.ts`、Playwright suite）                                                                                             | `tests/fixtures/research`           |

作らないもの: 汎用の表・canvas・文書エンジン、第二の履歴、汎用ジョブ、独自の提案機構、共同編集codec、template/reuse adapter、新しい Region 型。

## 3. 8ビュー

共通の枠: 上部に調査名と保存状態（Hostの表示）。左に8ビューのナビ（幅 720px 未満では上部の「ビュー」選択）。中央に投影、右に選択した要素の詳細と「根拠をたどる」（幅 720px 未満では下部の折りたたみ）。選択は要素IDで持ち、ビューを切り替えても同じIDが表示されていれば保持する。ビューの選択・検索・スクロールは content に入れない。

| View                 | 表示項目                                                                                                          | 代表操作（編集対象）                                                                                                                                                                 | 操作後の状態                                                                                                   |
| -------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| 1 質問票             | 調査の目的・仮説、質問票の版（下書き/確定）、質問（文、型、必須、選択肢・尺度・数値範囲、関係する仮説）、回答件数 | 質問の追加・編集・並べ替え・削除（下書き版の `questions`）、仮説の追加、版の確定（`state: published`）、確定版から新しい下書き版を作る                                               | 確定版は変更・削除不可。回答は確定版だけを指す。新版の質問は同じ `lineageId` を引き継ぐ                        |
| 2 インタビュー       | 参加者一覧（仮名・属性）、記録（発話者・時刻・原文）、記録の版、根拠の一覧とコード                                | 参加者・インタビューの追加、記録の貼り付け（新しい記録の版）、発言範囲を選んで根拠を作る、根拠にコードを付ける・外す、根拠の削除                                                     | 根拠は記録の版・発言ID・範囲・引用文を固定。記録の新版では旧根拠は「旧版」と表示され、明示操作でだけ付け替える |
| 3 アフィニティマップ | テーマ列と根拠カード（参加者・引用・支持/反証）、未分類                                                           | カードをテーマへ移動（drag、またはキーボードで「移動先」選択）、支持/反証の切替、テーマの追加・名前変更・統合・削除                                                                  | 1件の根拠は1テーマに1回だけ載る（同じ組の重複なし）。統合は根拠の重複をまとめて1編集                           |
| 4 分析マトリクス     | 行=参加者、列=テーマ。セル=支持/反証/両方/言及なし/未質問/判定不能、根拠数。属性フィルタ。列ごとの人数と根拠数    | セルを選んで根拠を表示・原文へ移動、テーマの「関係する質問」を設定（未質問の判定に使う）                                                                                             | セル状態は導出のみ（保存しない）。人数と発言数を分けて数える                                                   |
| 5 集計ダッシュボード | 質問（系統）ごとの回答分布、有効回答数・対象数・欠損（理由別）・除外、平均等、クロス集計、自由記述回答の一覧      | 集計条件（版、属性フィルタ、クロス軸、分母）の変更、条件を名前付きで保存、回答CSV・参加者CSVの取り込み（preview後に確定）、回答の除外・除外解除、自由記述回答から根拠を作る、CSV出力 | 集計値は保存しない。保存されるのは明示保存した条件（NamedView）と回答・除外だけ                                |
| 6 ジャーニーマップ   | ステージ列×行（行動・接点・感情・課題・機会）、感情の値と根拠の種類（観察/自己申告/推定）、根拠数                 | ジャーニー・ステージの追加・並べ替え、項目の追加・編集・削除、根拠の付け外し                                                                                                         | 空欄は「未観測」と表示。推定の感情は注記を必須にする                                                           |
| 7 ペルソナ           | 名前、セグメント条件、該当人数（導出）、目標・行動・ニーズ・課題・反例、限界、根拠                                | ペルソナの追加、条件・主張・限界の編集、根拠と反例の付け外し                                                                                                                         | 該当人数は参加者から導出。セグメント外の参加者の根拠には注記。常に「仮説」と表示                               |
| 8 施策優先順位       | 影響×工数の図、施策一覧（発見、確信度、根拠数、指標・基準値・目標、状態）、未評価                                 | 施策の追加・編集、発見への接続、影響・工数（1–5）・確信度の設定、指標の追加、状態の変更、「根拠をたどる」                                                                            | 未評価は図の外に一覧。合成スコアは作らない                                                                     |

「根拠をたどる」: 施策 → 発見 → 支持・反証の根拠 → 原文（インタビューの該当発言を強調）または回答（ダッシュボードの該当回答を強調）。どのビューからでも同じパネルを使う。

## 4. 能力matrix

| 能力                                   | 状態              | 範囲／理由                                                                                                           |
| -------------------------------------- | ----------------- | -------------------------------------------------------------------------------------------------------------------- |
| Viewer / local編集                     | 対応              | 8ビュー、N01–N14                                                                                                     |
| Text編集・IME                          | 対応（C01）       | plain text の入力欄（`useEditorInput`）。合成 composition とブラウザの実IMEを別々に記録する                          |
| Selection                              | 対応              | 要素ID単位の選択（`host.select`）。発言内の範囲は native の Evidence が持ち、`ElementAddress` の region には入れない |
| Annotation（共通コメント）             | 非対応            | 根拠範囲は domain model が持つ。Hostのコメント欄は無効（`commentsButton:'disabled'`）                                |
| 外部提案 / headless                    | 対応（C03）       | `research.edits`。UIと同じ validator。preview無変更、apply時に base revision・権限を再検証、1 Undo                   |
| Shared editing                         | 非対応            | shared入口を登録しない（`sharedSessions:false`）。codecを作る必要があり今回の範囲外                                  |
| Template / linked reuse / token        | 非対応            | `nativeReuse:false`、template domain に登録しない。調査ごとの内容で再利用の単位が未定                                |
| Native JSON                            | 対応（N10）       | schema 1、draft と全保持版の検証                                                                                     |
| 外部形式                               | 対応（C07）       | UTF-8 CSV。取り込み: 参加者、回答。出力: 回答、集計表、施策。Office・音声・動画・PDF・xlsx は非対応                  |
| 固定参照（成果物間）                   | 対応              | 保存版を図として Document・Slide・Design・Whiteboard へ（既存の固定参照 UI）。更新連動（follow）と値の引用は非対応   |
| 他Artifactを根拠にする                 | 非対応            | 根拠の出典は同じ調査内の記録と回答だけ。外部ファイルは Host が記録・回答として取り込む                               |
| React/TSX bridge、大容量asset、offline | 非対応            | 登録しない。録音などの大容量は Host                                                                                  |
| Browser                                | 対応（C10の範囲） | desktop Chromium・mobile viewport（Playwright）・keyboard/focus。実機、他browser、screen reader は宣言しない         |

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
  options?: { id; label }[]; // single / multi（2–50件）
  scale?: { min: number; max: number; minLabel?: string; maxLabel?: string }; // 整数、max-min 1–10
  range?: { min?: number; max?: number; unit?: string }; // number
}
interface Participant {
  id;
  pseudonym;
  attributes: Record<string, string>;
} // key は study.attributes
interface Response {
  id;
  participantId;
  questionSetId;
  answers: Answer[];
}
type Answer = { id; questionId; excluded?: { reason } } & (
  | { value: string | number | string[] } // text / single / scale・number / multi
  | { missing: 'skipped' | 'not-applicable' | 'unknown' }
);
interface Interview {
  id;
  participantId;
  title;
  questionSetId?: string;
  transcriptId: string;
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

- ID は `^[A-Za-z0-9_-]{1,64}$`、Artifact 内で型をまたいで一意（入れ子の質問・回答・発言・ステージ・項目・主張・指標を含む）。新規IDは UI・提案側が `crypto.randomUUID()` で作り command の入力として渡す（command は pure）。
- 保持版のどこかで別の型に使われた ID を新しい要素に使えない（`assertResearchHistory`、保存時に Host が保持版と照合）。削除したIDが別の要素へ再接続されることはない。
- `lineageId` は版をまたいで同じ質問を表す（ID の一意性の対象外。同じ版の中では一意）。`study.attributes` のキーは `^[a-z][a-z0-9_]{0,31}$`。

| 参照                                                   | 参照先                                      | 不変条件                                                                                                                          |
| ------------------------------------------------------ | ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Response.participantId / questionSetId                 | Participant / 確定版 QuestionSet            | 参加者×版で回答票は1件。下書き版への回答は不可                                                                                    |
| Answer.questionId                                      | 同じ版の Question                           | 回答票の中で質問ごとに1件。値は型・選択肢・尺度・範囲に一致。`required` の質問の `missing` は許すが集計で欠損として数える         |
| Interview.participantId / questionSetId / transcriptId | Participant / QuestionSet / 自分の最新記録  | 記録の `interviewId` は自分。`supersedesId` は同じインタビューの古い記録（循環なし）                                              |
| Evidence.source                                        | Transcript・Segment または text 型の Answer | `speaker:'participant'` の発言だけ。`start<end` は UTF-16 単位の半開区間で、surrogate pair を切らず、`quote` が範囲の文字列と一致 |
| Evidence.codeIds                                       | Code                                        | 重複なし                                                                                                                          |
| Placement                                              | Evidence・Theme                             | (evidenceId, themeId) は一意                                                                                                      |
| Finding.supportIds / counterIds / themeIds             | Evidence / Evidence / Theme                 | 重複なし、同じ根拠を支持と反証に同時に入れない。`supportIds` が空なら `state` は `hypothesis` のみ                                |
| Journey.personaId、entry.stageId、evidenceIds          | Persona、同じジャーニーのステージ、Evidence | 推定（`inferred`）の感情は `text`（推定の理由）を空にできない                                                                     |
| Persona.criteria.attribute                             | study.attributes                            | values は1件以上                                                                                                                  |
| Action.findingIds                                      | Finding                                     | 重複なし                                                                                                                          |
| NamedView.lineageId / questionSetIds / crossBy         | Question の系統 / 確定版                    | 選んだ版の当該系統が互換（§6）                                                                                                    |

数値は finite。時刻は整数ms、非負、`startMs<=endMs`。文字数上限: 発言 20,000、その他の文字列 4,000（UTF-16）。件数上限: 参加者 5,000、質問票 100（各質問 200）、回答票 20,000（回答の合計 200,000）、記録 2,000（発言の合計 20,000）、根拠 20,000、コード・テーマ各 500、配置 50,000、発見・施策各 2,000、ジャーニー・ペルソナ各 200。JSON全体 16 MiB。超過は保存・取り込み前に拒否し、途中保存しない。未知の field・schema・型は拒否。

### 削除と変更の挙動

| 対象                 | 削除・変更                                                                                                                             |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| 確定版の質問票・質問 | 変更・削除不可。回答票がない確定版の質問票だけ削除できる                                                                               |
| 下書き版の質問       | 自由に編集・削除（回答・名前付き集計の参照はない）                                                                                     |
| 参加者               | 回答票・インタビューがあれば拒否                                                                                                       |
| 回答票・回答         | 根拠が参照していれば拒否                                                                                                               |
| インタビュー         | 根拠が参照していれば拒否。参照がなければ記録もまとめて削除（1編集）                                                                    |
| 記録（Transcript）   | 版は不変。訂正は新しい記録の追加（`supersedesId`）とインタビューの切替を1編集で行う                                                    |
| 根拠                 | 配置・発見・ジャーニー・ペルソナが参照していれば拒否。「参照も外して削除」は外す件数を表示して確定する1編集                            |
| コード               | 根拠から外して削除（件数表示、1編集）                                                                                                  |
| テーマ               | 発見が参照していれば拒否。参照がなければ配置もまとめて削除し、根拠は未分類に戻る（1編集）                                              |
| 統合（テーマA→B）    | Aの配置をBへ移し、同じ根拠の重複はまとめる。発見の themeIds の A は B へ置き換える。Aを削除（1編集）                                   |
| 発見                 | 施策が参照していれば拒否                                                                                                               |
| ペルソナ             | ジャーニーが参照していれば拒否                                                                                                         |
| 名前付き集計         | 削除できる。他の成果物の固定参照は保存版の図を持つので影響しない                                                                       |
| 旧版の記録を指す根拠 | 「旧版」と表示。付け替えは新しい記録で同じ引用文が1か所だけ見つかる場合に preview して確定。見つからない・複数なら手動で範囲を選び直す |

## 6. 分析の定義（決定的、保存しない）

**質問の互換**: 同じ `lineageId` で `type` が同じ、single/multi は選択肢IDの集合が同じ、scale は min/max が同じ、number は unit が同じ。文言だけの違いは「版によって文言が違います」と注記して集計できる。互換でない版を一緒に選ぶと集計を拒否する。同じ参加者が選んだ複数の版に回答していれば拒否する。

**集計**（条件 = 系統、版、属性フィルタ、分母）: 対象 = 条件に合う参加者の、選んだ版の回答票。各回答票の当該質問について、値あり→有効、`excluded`→除外、`missing` または回答なし→欠損（理由別、回答なしは「記録なし」）。

- single・scale: 選択肢・尺度の点ごとの件数。割合の分母は `base`（有効 n、または対象 n）。
- multi: 選択肢ごとの件数。割合の分母は回答者数で、合計が100%を超えることを表示。
- scale・number: 平均・中央値・最小・最大（有効のみ）。
- text: 有効件数と回答一覧。
- クロス集計: 行 = 属性値（未設定は「（属性なし）」）または別の質問の選択肢（同じ回答票。欠損は「（欠損）」行）、列 = 対象の質問の選択肢・尺度。セルは件数と行の割合。
- fixture 検算: Q01 対象12、有効10、欠損2、度数 1:1、2:3、3:2、4:3、5:1、平均 3.0。

**マトリクスのセル**（参加者 p × テーマ t）: 根拠の参加者は記録→インタビュー、回答→回答票から導出。p の根拠が t に支持のみ→支持、反証のみ→反証、両方→両方。根拠がない場合、t の関係する質問（系統）を p が聞かれている（インタビューの質問票、または回答票の版に含まれる）なら「言及なし」、関係する質問があるのに聞かれていなければ「未質問」、関係する質問が設定されていなければ「判定不能」。

**ペルソナ**: 該当人数 = 条件すべてを満たす参加者の数。条件外の参加者の根拠には「セグメント外」と表示。

**施策優先順位**: 影響と工数が両方ある施策だけを図に置く。並びは影響の降順、同じなら工数の昇順、同じなら作成順。合成スコアは作らない。

## 7. 操作と履歴

全ての編集は `research.edits`（put / remove の一括）を pure command に変換し、適用後の content 全体を validator で検査する。UI の各操作はこの一括を組み立てる関数（`researchEdits.*`）を通る。headless と提案も同じ一括。

| 操作                             | 一括の中身                      | Undo                                   | 拒否                                                                                         |
| -------------------------------- | ------------------------------- | -------------------------------------- | -------------------------------------------------------------------------------------------- |
| 質問の編集・並べ替え             | 下書き版の put                  | 1編集                                  | 確定版、型と選択肢の不整合                                                                   |
| 版の確定・新版                   | 版の put（状態）／新版の put    | 1編集                                  | 質問0件、既に確定                                                                            |
| 回答CSV・参加者CSV               | 回答票・参加者の put を全行     | preview後に1編集                       | 列不足、未知ID、型・選択肢不一致、重複、上限。1行でも誤りがあれば全体を拒否、Cancel は無変更 |
| 根拠作成・コード                 | 根拠の put                      | 1編集                                  | 引用文不一致、面接者の発言、旧版の記録                                                       |
| 配置・統合                       | 配置・テーマ・発見の put/remove | drag中はpreview、確定で1編集           | 存在しない対象                                                                               |
| 発見・施策・ジャーニー・ペルソナ | 対象の put                      | 1編集（連続入力は入力欄の確定まで1つ） | 根拠なしの supported、不正な値                                                               |
| 名前付き集計                     | NamedView の put/remove         | 1編集                                  | 互換でない版                                                                                 |
| 外部提案                         | 同じ一括                        | apply で1編集                          | base revision 不一致、read-only、検証失敗                                                    |

- 文字入力は `useEditorInput` の入力欄が持ち、Enter・blur・ビュー切替で確定する。IME変換中の Enter は確定しない。入力が未確定のままの保存・Undo・ビュー切替は既存の入力境界が先に確定させる（未確定入力の拒否文言は hooks.pendingInputs）。
- 選択・フィルタ・検索・drag の途中・開いているパネルは content と履歴に入れない。
- Read-only では編集UIを無効にし、command 入口（Host の execute、headless、提案の apply）でも拒否する。選択・フィルタ・根拠をたどる・CSV出力・保存版の閲覧はできる。
- AI はHostが実行し、結果は `research.edits` の提案として届く。

## 8. Surface・Host・保存・形式

- `research-core`: model、validation（`researchProblem`／`assertResearchContent`／`assertResearchHistory`）、edits、analysis、csv、sample。React/DOM 非依存。
- `research`: `ResearchSurface`（props: `content`、`readOnly`、`inputs`、`execute(edits)`、`onSelection(id)`、`view?`／`onViewRequest?`）、package CSS（`.research-*`、container に閉じる）、`./kind`（`researchKind`、operations、display units）、`./sample`。
- 通常Host（Playground）: `researchKind` を office の種類に登録、`hostKind`（`session:'local'`、`sharedSessions:false`、`nativeReuse:()=>false`、`comments:false`、`commentsButton:'disabled'`、`flushBeforeReadOnly`、`pendingInputs`、`beforeVersion`・`restore` で `assertResearchHistory`、`exports.download` で CSV 出力）。native JSON の保存・版・restore・import/export は Playground の既存経路。
- 独立Host: `tests/fixtures/research`（public API と package CSS だけ、自前の `EditorSession`・保存失敗の模擬・read-only 切替）、`vite.research.config.ts`、Playwright suite `research.embed`。
- 保存失敗: Host の既存表示（未保存・retry）。遅延した保存結果は新しい draft を上書きしない（既存の StorageAdapter 経路）。
- CSV（UTF-8、BOM可、RFC 4180、`parseCsvText`）:
  - 参加者: `participant_id, pseudonym, <属性キー>...`（未知の属性キー列は拒否）。
  - 回答（縦持ち）: `response_id, participant_id, question_set_id, question_id, value, missing`。multi は選択肢IDの JSON 配列、scale/number は数値、`missing` は `skipped|not-applicable|unknown`。同じ回答票の行は版と参加者が一致すること。既存の回答票IDは拒否（追加のみ）。
  - 出力: 回答（同じ形）、集計表（条件と分母を先頭行に書く）、施策（指標を含む）。`csvField` で式の無害化。CSV は根拠・配置・履歴を含まない（loss として出力ダイアログに表示）。
- 固定参照（`researchReferenceAdapter`、domain `research`、`modes:['fixed']`）: 対象 `{kind:'research-aggregate', viewId:<NamedView id>}`（集計図と n・欠損の注記）、`{kind:'research-findings', viewId:'findings'}`（発見の一覧と支持・反証の数）、`{kind:'research-priority', viewId:'actions'}`（影響×工数の図）。保存版だけを読み、存在しない名前付き集計は `missing-target`、不正な保存版は `error`。権限・版の検証、失効時の非表示は既存の参照 Host が行う。Playground の参照元一覧に Research を追加する。

## 9. 安全性・performance

- 文字列はすべて text として描画（HTML・eval・URL取得なし）。CSV は `csvField` で式を無害化。提案内の文章はデータ。
- 参加者は仮名ID。連絡先・録音同意・匿名化はHost。新しい第三者依存は追加しない。
- 測定の仮budget（未測定、OEP全体の性能受け入れ停止を解除しない）: 1,000名×20問・根拠5,000・テーマ30で、集計 p95 300 ms、ビュー切替 p95 200 ms、編集 p95 100 ms（desktop Chromium、5 warmup＋30回）。

## 10. 要求と受け入れ条件・検証の対応

| #   | 要求（Issue #276）                             | 受け入れ条件       | 検証（予定）                                             |
| --- | ---------------------------------------------- | ------------------ | -------------------------------------------------------- |
| R01 | 8ビューを1つの native model の投影にする       | N01, N07           | e2e: 同じ根拠を全ビューで確認・編集                      |
| R02 | 原文・解釈・発見・施策の区別、トレーサビリティ | N02, N08           | unit: 参照検証／e2e: 施策→原文                           |
| R03 | 反証・少数意見・欠損・未観測の区別             | N02                | unit: マトリクス状態・集計の欠損／e2e: セル表示          |
| R04 | 集計条件・分母・版                             | N02                | unit: fixture 検算、互換拒否、multi の分母               |
| R05 | 安定ID・参照・削除時の挙動                     | N02, N04           | unit: §5 の表の各行                                      |
| R06 | Command・Undo/Redo・atomic                     | N04, N05           | unit＋e2e                                                |
| R07 | Immutable version・draft・保存失敗             | N03, N10           | e2e（Playground）・unit（history）                       |
| R08 | Native import の検証                           | N10                | unit＋e2e（壊れたJSONの拒否）                            |
| R09 | Read-only を全入口で                           | N09                | e2e: button/shortcut/paste、unit: headless・提案         |
| R10 | 外部提案 preview/apply/reject・stale           | C03                | unit（operations conformance）＋e2e（Playground の提案） |
| R11 | CSV 入出力・式の無害化・loss                   | C07                | unit＋e2e（取り込み preview・Cancel・出力の再読込）      |
| R12 | 固定参照                                       | 固定参照の既存条件 | unit（adapter）＋e2e（Document へ挿入）                  |
| R13 | 独立Host・public API                           | N06                | e2e（research.embed）・build                             |
| R14 | Keyboard・focus・mobile・狭幅                  | N11, C10           | e2e desktop/mobile、スクリーンショット確認               |
| R15 | 日本語入力                                     | C01                | e2e（composition）＋実IME確認の記録                      |
| R16 | Untrusted content                              | N12                | unit（HTML文字列・CSV式）                                |
| R17 | 非対応能力の入口無効                           | N07, N09           | unit（hostKind hooks）・e2e（コメント・共有）            |
| R18 | 検証の再現・回帰                               | N13                | lint/typecheck/unit/build/tooling/e2e:affected           |
| R19 | 文書・API・能力の一致                          | N14                | README・status・検証報告                                 |
| R20 | 代表シナリオ（全8ビュー横断）                  | N01–N11            | e2e `research-playground.spec.ts`                        |

N12〜N14 は全段階に適用する。C02、C04–C06、C08、C09 は非対応のため N/A（入口が無効である根拠を検証報告に書く）。

## 11. 実装順序

| 段階          | 変更対象                                                                          | 依存 | 完了の確認           | 失敗時                                                                          |
| ------------- | --------------------------------------------------------------------------------- | ---- | -------------------- | ------------------------------------------------------------------------------- |
| I1 pure model | `packages/research-core`（model・validation・edits・analysis・csv・sample）、unit | なし | R02–R08, R11 の unit | validator を直し、§5 の表と矛盾しないことを先に確認                             |
| I2 Surface    | `packages/research`（8ビュー、CSS、kind、operations、display units）、独立Host    | I1   | R01, R13–R15 の e2e  | ビューの操作が設計と違う場合は設計を改訂して再レビュー                          |
| I3 通常Host   | Playground 登録・hooks・CSV出力・参照元一覧、`reference-adapters` に adapter      | I2   | R07–R12, R17         | 既存の kind の回帰（kind-catalog・display-coverage・operations-coverage）を直す |
| I4 検証・文書 | e2e（desktop/mobile/embed）、文書、status、検証報告                               | I3   | 全R、N01–N14         | FAIL は記録し原因を直して再検証。NOT RUN を残さない                             |

1つの実装PR（I1〜I4）とし、独立したレビュアーが最新HEADを確認してからマージする。

## 12. 決定事項

- kind `research`、package は core と Surface の2つ（KPIツリーと同じ形）、領域 office。
- 固定参照は図（3対象）だけ。値の引用・更新連動・他Artifactを根拠にすることは非対応（§4）。
- 共同編集・template・reuse は非対応。入口を無効にする。
- 未決事項なし。実装中に操作設計を変える場合は本書を改訂し再レビューする。
