# 外の AI からの Editor の操作：全 Editor に共通の操作の約束

設計の版 2（Ryo 2026-12-12 の見直しを反映）、2026-12-12 JST。元の main は `69daf37d`。段 O1 は、この設計と同じ PR で `packages/artifact-kinds/src/operations.ts` に入れた。
PaoBub の外の操作役（AI の代理、PaoBub #730）から、OEP の全 Editor の中身を「操作の案」として扱えるようにする。
Editor ごとに専用の口（PaoBub の MCP の道具・Editor ごとの JSON の形）を作らず、今ある `operations@0-draft` の約束を
組み込みの Editor にも広げて、ひとつの形にそろえる（Ryo 2026-12-12「全Editorを進めて、なるべく共通化して」）。

## 0. 何をしたいか

- 外の AI が、成果物（文書・表・図・マインドマップ・スライド・CAD・BIM など全 29 種類）を、Editor の意味で操作する案を出せる。
- 案は Host が確かめ（形・元の版・中身の確かめ）、人が Editor の画面で差分を見て採る。採ると、今までどおり 1 回の Undo で戻る。
- Editor が増えても、Host（PaoBub）の側は変えずに済む。どの操作があるかは Editor の宣言（データ）から読む。

OEP は今までどおり、AI を動かさない・prompt を作らない・権限と承認を持たない（[architecture.md](architecture.md)）。
コマンドは package のコード、外から来る JSON はデータで、package の `checkInput`・`command` を通してだけコマンドになる。

## 1. 今あるもの（main `69daf37d`）

| もの                                   | 場所                                                                                                                                                                                       | 今の範囲                                                                                        |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| 操作の宣言と入力の確かめ（データだけ） | `operations@0-draft`（`extension-contract` の `OperationDeclaration`・`OperationsAdapter`、`extension-runtime/operations.ts` の `operationDeclarationProblems`・`operationInputProblems`） | 外の Extension の manifest だけ。組み込みの Editor で宣言しているものは無い                     |
| 全 Editor に効く文字の置き換え         | `editor-host` の `HOST_TEXT_REPLACEMENT`（`text.replace`）                                                                                                                                 | `capabilities.proposals` と `native.text` を持つ Editor（Design・Document）                     |
| Editor ごとの JSON の指示              | Design（`parseDesignIntents`・`previewDesignIntents`）、Structured Graph、Workflow Definition（`WorkflowDefinitionIntent`、#176 でゲートも）                                               | 3 つ。形はそれぞれ別                                                                            |
| 中身の確かめ                           | 全 29 種類の `./kind`（`KindDefinition.validate`、React なし）                                                                                                                             | 全部                                                                                            |
| 提案の差分                             | `reviewProposedCommands` と domain の adapter（[proposal-review.md](proposal-review.md)）                                                                                                  | Document・Structured Data・Whiteboard・Schedule。ほかは `unsupported-domain`（JSON の写しだけ） |
| 提案の採用                             | `ArtifactEditor.propose`・`acceptProposal`、`previewHostProposal`・`applyHostProposal`（読んだ版の照合）                                                                                   | `capabilities.proposals: true` の Editor                                                        |

足りないのは、(1) 組み込みの Editor が操作を宣言する口、(2) 全 Editor に効く「中身を少し変える」操作、
(3) 差分の adapter が無い Editor でも人が読める差分、(4) Host が種類ごとの操作の一覧を 1 か所で読む口、の 4 つ。

## 2. 形：「宣言はデータ、作るのは package、採るのは人」

```
外の AI ──(JSON の操作の並び)──▶ Host（PaoBub）
   Host: 宣言（データ）で入力の形を確かめる   … operationInputProblems（package のコードを動かさない）
   Host: 全件の検査が通ったら入力の写しを凍結し、案全体の制限を checkRequest で確かめる
   Host: 種類の操作で checkInput → command    … package のコード（headless）
   Host: 写しに適用 → kind.validate → 差分     … reviewProposedCommands + adapter（無ければ構造の差分）
   Host: 案として残す（保存しない）
人 ──(Editor の画面)──▶ propose → 差分を見る → acceptProposal（1 回の Undo）→ 普通の保存
```

### 2.1 組み込みの Editor も同じ宣言を持つ（K1）

`KindDefinition` に、任意の `operations` を足す。宣言と package のコードは `operations@0-draft` の Extension とまったく同じ形。

```ts
interface KindOperations<C> {
  declarations: readonly OperationDeclaration[]; // operations@0-draft と同じ
  adapter: OperationsAdapter<C>; // checkInput・command（headless）
  /** content.patch で書き換えてよい場所（JSON Pointer。* は 1 段、末尾の /** は下の全部）。無ければ content.patch を出さない */
  patch?: { writable: readonly string[] };
  /** 種類ごとの制限。どの操作（content.patch も）の前後にも呼ぶ。理由を返せば断る */
  checkChange?(before: C, after: C): string[];
}
```

- 宣言は `operationDeclarationProblems` で登録の時に確かめる（数・大きさ・形の上限も Extension と同じ）。`content.patch` を自分で宣言し直すのは断る。
- `registerKind` は宣言・書き換えてよい場所の写しを**下まで凍結**して出す。登録した後に、呼んだ側が持つ値を変えても宣言は変わらない。
- `KindRegistry.operationsOf(kind)` で、その種類で使える操作の宣言（共通の操作を含む）を 1 か所で読める。Host が手で一覧を持たない。
- `./kind` は今までどおり React を読まない。`adapter` も headless（Node で動く）でなければならない。

### 2.2 共通の操作 `content.patch`：種類が開いた場所だけ（K2）

| ID              | 版      | 入力                                                                                                                      | 何をするか                                                                        |
| --------------- | ------- | ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `content.patch` | `1.0.0` | `ops`：JSON Patch（RFC 6902、`value` は JSON の文字列）の `test`・`add`・`remove`・`replace`・`move`・`copy`、最大 200 件 | native の中身の JSON を直に変える。種類が `patch.writable` を宣言したときだけ出る |
| `text.replace`  | `1.0.0` | `selector`・`before`・`after`                                                                                             | 今の `editor-host` のもの。`native.text` を持つ種類だけ                           |

`content.patch` は「種類の制限の外から中身を書き換える裏口」にしない（Ryo 見直し P1）。次をすべて通らなければ断る。

1. **書き換えてよい場所**：前後を比べて変わった場所（JSON Pointer）が、全部 `patch.writable` の中にあること（`not-writable`）。
   たとえば Whiteboard が `/nodes/*/text` だけを開けば、`content.patch` で図形を増やしたり消したりはできない。
2. **種類ごとの制限**：`checkChange(before, after)`（`not-writable`）。宣言した意味の操作にも同じものを通す。
3. **中身の確かめ**：`kind.validate`（`invalid-content`）。
4. **元の値**（P2）：`remove`・`replace`・`move` の元、`copy`・`add` で既にある欄を上書きする先は、先に同じ場所（かその上）を `test` で言うこと。
   無ければ入力の形で断り、`test` が今の値と合わなければ `stale-value`。`__proto__` などの名前と data URL の値は断る。

意味の操作（§2.3）がある種類では、Host は意味の操作を先に勧める（MCP の道具の説明と、案の一覧で「中身の直の書き換え」と分けて出す）。

### 2.3 Editor ごとの意味の操作（K3）

指示の並び（`*.intents`）は、宣言の入力の形が欄ごとに 1 つの型しか書けないので、`{ intents: string }`（JSON の文字列）で受け、package の parse で確かめる。
採る前に同じ操作をもう一度準備して照らし直すので、操作は決定的でなければならない。新しい要素・部品の ID を自動で作る指示（Design の `insert` で `options.id` が無いもの、`create-component` で `componentId` が無いもの）は入力の確かめで断る。

各 package が、自分の model の言葉で操作を宣言する。1 package 16 件まで（今の上限）。名前は `<対象>.<動詞>`。
今ある JSON の指示（Design・Structured Graph・Workflow Definition）は、指示の並びをそのまま入力にする操作
（`design.intents`・`graph.intents`・`definition.intents`）として載せ、形を作り直さない。

最初の段で宣言するもの（例。細かい入力の形は各段の PR で決める）：

| 種類                                                                                                                     | 操作                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| document                                                                                                                 | `block.insert`・`block.replace-text`・`block.delete`・`block.move`・`list-item.insert`・`table.set-cell`                                                           |
| structured-data                                                                                                          | `record.add`・`record.set-field`・`record.delete`・`column.add`・`view.set`                                                                                        |
| whiteboard                                                                                                               | `node.add`・`node.move`・`node.set-text`・`node.delete`・`edge.add`・`section.add`                                                                                 |
| mindmap                                                                                                                  | `topic.add-child`・`topic.rename`・`topic.move`・`topic.delete`                                                                                                    |
| slide                                                                                                                    | `slide.add`・`slide.delete`・`slide.move`・`shape.set-text`・`shape.add`                                                                                           |
| schedule                                                                                                                 | `event.add`・`event.set-time`・`event.set-text`・`event.delete`                                                                                                    |
| kpi-tree・business-process・business-finance・estimate・analysis・fiction-map                                            | 各 model の項目の追加・値の変更・削除（段 O3）                                                                                                                     |
| design・structured-graph・workflow-definition                                                                            | 今ある指示を `*.intents` で（段 O2）                                                                                                                               |
| cad・bim・drawing・pcb・schematic・ladder・construction・factory・simulation・cosim・character・animation・geo-inspector | **パラメータの変更**（`feature.set-parameter`・`element.set-property` など、ID と値）と、**既にある要素の複製・削除**だけ。形状を新しく描く操作は持たない（段 O4） |
| react-ui・review-surfaces                                                                                                | `content.patch` と `text.replace` だけ                                                                                                                             |

### 2.4 全 Editor に差分を出す（K4）

`reviewProposedCommands` 自体は変えない（adapter が無いときの `unsupported-domain` も今のまま）。代わりに、domain の差分が無い種類のための
**構造の差分の adapter** `structuralDiff()`（`@editor-platform/artifact-kinds/operations`、domain `structure`）を、今ある `ProposalDiffAdapter` の形で用意する。
配列の要素は全部が別々の `id` を持てばそれで対応づける（足した・消した・並びの変化）。`has` は中身のどこかに同じ `id` があるか。
変わった場所は、前後で同じ名前の `property`（`id` で対応づけた要素は `[<id の JSON>]` と書く。例 `/items/["y"]/w`）と、`propertyLabel` に変更前と変更後の JSON Pointer（例 `before /items/1/w, after /items/0/w`）を出す。違う要素の変化が同じ名前になることはない。
数を含む変化には、足した・消したオブジェクトや配列の中の数も含めて `units: 'unknown'` を付ける（構造からは単位や座標系を保証できない）。
domain の adapter がある種類はそちらを使い、構造の差分は使わない。
変更前と変更後の位置は、JSON Pointer の空文字（全体）を `(root)` と書き、空文字のキーを指す `/` と見分ける。
`id` を持たない並び（Workflow Definition の `gates` など）は位置で対応づける。人に見せる意味の表示は、その Editor の今ある表示（Workflow Definition の「ゲートの変更」など）が受け持つ。

O2b で Structured Graph（`graph.intents`、保存された図が名指す Profile で確かめる）と Workflow Definition（`definition.intents`、headless の `@editor-platform/workflow-definition/kind`）が加わった。
どちらも domain の adapter を持たないので、共通の試験と採用は構造の差分で行う。
Playground の External proposal demo は、操作を宣言した種類（Design・Structured Graph）では `prepareOperations` を通し、確かめた結果を見せ、採用の直前に `recheckPrepared`（準備と同じ種類・platform・差分の adapter で、今の下書きに対して）と `matchesPrepared` で同じ結果かを確かめる。
Workflow Definition の見本の Host（`workflow-definition-host.html` の Agent proposal）は、確かめた結果を提案欄に `result` として渡す。提案欄は指示を作り直さずにその結果を見せ、適用は、Host が渡す `recheck`（見本では `recheckPrepared`）を今の定義で通し、その結果と完全に同じときだけ通る（`workflowDefinitionCommand` の `expect`）。
実際の経路はどちらも、宣言（`operationsOf`）→ 準備と確かめ（`prepareOperations`）→ 確かめた結果の差分 → 採用前の再検証（`recheckPrepared`）→ 採用と照合（`matchesPrepared`）→ 既存の履歴で Undo、の順に通る。
Geo・CAD は座標系・単位を言えないので、数の欄は `units: 'unknown'` と明示し、人に「単位を確かめて」と出す。

### 2.5 Host が使う口（K5）と、案と採用の結び付け

`@editor-platform/artifact-kinds/operations`（headless）に、Host の server が 1 本で使える関数を置く。

```ts
prepareOperations(kind, { content, base: { artifactId, versionId?, contentHash, revision? } },
                  { id, summary, operations: { id; version; input }[], platform }, diffAdapter?):
  | { status: 'ready'; command; result; record: PreparedRecord;
      review: { status: 'diff' | 'no-diff-adapter'; review } }  // 準備の成功と、差分が出せたかを分けて返す（P2）
  | { status: 'refused'; reason; message; index }                 // 何件目でなぜ断ったか
recheckPrepared(kind, record, { content, base }, platform, diff?):  // 採る前に、準備と同じ確かめ（同じ差分の adapter）で照らし直す
matchesPrepared(record, content): Promise<boolean>                // 採用・保存の中身が resultHash と同じか
  | { ok: true } | { ok: false; reason: 'tampered' | 'contract-changed' | 'stale-source' | 'result-changed' }
operationConformanceProblems(kind, sample, operations): string[]   // 各種類の試験が呼ぶ共通の確かめ
```

- **元を変えない（P1）**：Host の中身は下まで凍結した写しにして package のコードに渡す。入力も凍結する。
  操作の並びをすべて宣言と照らし、いずれかの入力が不正なら package を呼ばずに断る。案全体の検査（`checkRequest`）・各操作の実行・記録には同じ凍結した写しを使う。案全体の制限を超えたら最初の操作を実行する前に `invalid-input` で断る。
  package のコードが中身や入力を書き換えようとすれば `command-failed` で断る。途中の 1 件で断れば、案は何も残らない（全部か無しか）。
- **結び付け（P1）**：`ready` の `record`（`PreparedRecord`）に、操作の約束の版 `agent-operations@1`・OEP の版（`platform`）・種類・
  操作の契約の hash（`operationsContract`：全部の宣言の ID・版・入力の形と、`content.patch` の書き換えてよい場所。`adapter`・`checkRequest`・`checkChange` のコードの同一性は OEP の版で固定する）・元（成果物 ID・版 ID・中身の hash）・操作の並び（ID・版・入力）・結果の hash を入れ、全体の hash（`digest`）を付ける。
  `base.contentHash` が渡した中身と合わなければ `stale-value` で断る。採る前に `recheckPrepared` で、記録が書き換えられていないか、
  OEP・宣言が変わっていないか、元が変わっていないか、同じ操作で同じ結果になるかを照らし直す。照らし直しは準備と同じ確かめ（各ステップが読む ID を含む）を、記録の `reviewDomain` と同じ差分の adapter で行い、違う adapter・adapter 無しなら `contract-changed` で止める。Host はこの記録を、採用・保存・ゲートの結果まで 1 つの操作の記録として持つ（PaoBub AE-12・AE-13）。
  OEP が用意するのは `matchesPrepared` までで、PaoBub の実際の採用・保存の経路で必ず呼ばれることは Host 側の実装と試験で保証する（AE-6）。
- Host の版の照らし方：OEP の `applyHostProposal` が照らすのは Editor の版（`reads.target` の `artifactId`・`versionId` と Editor の `baseVersionId`）だけ。
  PaoBub の作業ブランチの commit やファイルの hash は OEP では照らさない。Host は `base.contentHash`（今のファイルの中身の hash）と `recheckPrepared`、
  自分の commit の確かめで照らす。Editor の `versionId` に何を入れるかは Host が決める（PaoBub AE-6・AE-13）。
- 1 つの案に入る操作は最大 100 件。全部を 1 つのコマンドにする（採ると 1 回の Undo）。何も変えない案は `no-change` で断る。
- **検証した結果だけを使う（Ryo 見直し 2 回目 P1）**：package のコードは準備の時に 1 回だけ動かす。順は、全件の入力の確かめ（宣言）→ `checkRequest` → 各操作の `checkInput` → `command` → 凍結した写しに適用 → `kind.validate` → 書き換えてよい場所 → `checkChange`。
  確かめた後は、確かめた前後だけを使う 1 つのコマンド（元が同じ時だけ、確かめた結果を返す）を作り、差分（今の `reviewProposedCommands` と domain の adapter、別の差分の仕組みは作らない）・`resultHash`・採用は全部これを使う。
  非決定的な操作があっても、制限を確かめた結果・記録・人が見る差分・採用する結果は同じになる。採用と保存の時は `matchesPrepared(record, content)`（中身の hash が `resultHash` と同じか）を必ず確かめる。
- 共通の確かめ `operationConformanceProblems(kind, sample, operations, { outside, diff })`。O1 で入れ、O2 以降、操作を宣言する種類はすべて自分の試験でこれを呼ぶ（必須の 6 項目）。
  `outside`（書き換えてよい場所の外を変える操作の見本）と `diff`（その種類の domain の差分の adapter）は**必須**。渡せないときは `{ exempt: '理由' }` で理由を書く（空の見本・空の理由は不合格）。
  `diff` を渡すと、差分が実際に出ること・差分の preview が確かめた結果と同じことまで確かめる。各コマンドが読む ID は、その adapter の `has` で 1 件ずつ確かめる（今の提案の差分と同じ確かめ）：

  | 確かめること                                                     | 必須 |
  | ---------------------------------------------------------------- | ---- |
  | 元の成果物を変えない                                             | ○    |
  | 書き換えてよい場所の外の変更を断る（`outside` に種類ごとの見本） | ○    |
  | 途中で断ったとき、部分的な結果を残さない                         | ○    |
  | 確かめた結果・記録の `resultHash`・差分・採用した結果が同じ      | ○    |
  | 操作の契約が変わった後は、古い案を採らない                       | ○    |
  | 1 回の Undo で元に戻る                                           | ○    |

## 3. 段

| 段  | 中身                                                                                                                                                                                                                                                   | 目安                |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------- |
| O1  | K1（`KindDefinition.operations`・`operationsOf`）、K2（`content.patch`）、K5（`prepareOperations`・`recheckPrepared`・共通の確かめ）、試験                                                                                                             | 1 PR                |
| O2  | O2a：K4（構造の差分の adapter）と `design.intents`。O2b：Structured Graph・Workflow Definition の指示を `*.intents` に（Workflow Definition は `./kind` が無いので、headless の `./kind` も足す）                                                      | 2 PR                |
| O3  | 事務の種類の意味の操作。O3a：structured-data・whiteboard・mindmap と、適合試験を必須にする仕組み・対応表。O3b：document・slide・schedule。O3c：estimate・analysis・business-process・business-finance・kpi-tree・fiction-map と react-ui・review・file | 3 PR                |
| O4  | 技術の 14 種類のパラメータ等の操作（O4a・O4b・O4c）                                                                                                                                                                                                    | 3 PR                |
| O5  | O5a：共通の宣言一覧と PaoBub への版上げ。O5b：外部 Host 向け headless SDK。O5c：Remote MCP・独立 Host・チャット製品との接続（埋め込みは後段）。O5d：公開前検証と互換性・配布の準備。                                                                   | 4 段（PR は分割可） |

### 3.1 O3 からの約束（Ryo 2026-12-12 13:11Z）

- 各 Editor が足すのは意味の操作（宣言・`checkInput`・`command`）と、自分の差分の adapter（`review`、無ければ構造の差分）と、適合の見本（`conformance`）だけ。準備・確かめ・差分・採用前の再検証・採用結果の照合・Undo は共通の `prepareOperations`・`recheckPrepared`・`matchesPrepared`・`reviewDiffOf` を使い、Editor ごとに作り直さない。
- 操作を宣言した種類は `conformance`（見本の内容・見本の操作・外側の見本か免除の理由）を必ず持つ。持たない種類は `registerKind` が断る。`kindConformanceProblems(kind)` が 6 つの約束を見本で回す。
- Playground の `External proposal demo` は種類によらず同じ道（`conformance.example` で案を作り、`reviewDiffOf` で差分を出す）。
- 全種類の対応表は `docs/agent-operations-support.md`。Playground の試験が kindRegistry の全種類から作り、手で書かない。操作の無い種類は「NOT RUN」と予定の段を書き、免除した約束は「exempt」と理由を書く。Skip・未実施を成功と数えない。
- O3b：Document は全ての変更を engine（ProseMirror）の局所編集の確かめに通す（`text.replace`・`block.insert`・`block.delete`・`block.move`）。Slide Deck はページと図形の操作で、鍵・非表示の規則を守る。Slide の差分の adapter はまだ無いので構造の差分。Schedule は予定の追加・移動・名前・削除（時刻は Schedule の帯の壁時計）。`example` は選択の住所（文字の範囲）も受け取れる。Slide の demo は、元にする保存済みの文書があるときだけ文書からページを作る流れを見せる。
- O3c-1：自分の model に「編集のまとめ」（`prepare…Edit(snapshot, edits)`）がある種類（業務プロセス・事業収支・KPIツリー）は、共通の `editBatchOperations` で 1 つの操作（`process.edits`・`finance.edits`・`kpi.edits`、まとめは JSON の文字）にする。edit 一つずつの確かめは model がする。差分は、種類が自分の要素の一覧を渡すだけの共通の `entriesDiff`（Playground にあった業務プロセス・事業収支の差分をここへ移した）。
- O3c-2：React UI（`reactUiCommand`）も同じ `editBatchOperations` で `ui.edits` にする。置けるのは Host が文書に登録した部品だけ。Fiction Map は model の変更の口（`prepareFictionMapChange`）を `map.change` 1 つにする。見積・積算と計算・分析ノートは model が文書を丸ごと置き換える作りなので、自分の操作は持たず、共通の `content.patch` だけを、書いてよい場所を絞って開く（共通の `patchOnlyOperations`）。通貨・端数・計算記録・取り込んだ元 Data・実行結果は閉じたまま。見積では、既存の数量・単価の出どころ（品質・元 Data）は変えられず、測った値・元のある単価は上書き（理由つき）でしか変えられず、新しい数量・単価は手入力で元なしにする（`checkChange`）。Code Review（比べる文は元から読む版で、エージェントは注釈で意見を書く）と File Viewer（中身は取り込んだバイト列で、JSON ではない）は、わざと操作を持たず、その理由を対応表に書く。
- O4a：技術の種類のうち、model が型つきの操作を 1 つずつ当てて結果を確かめるもの（3D CAD・Building・Circuit board・Schematic）は、共通の `typedEditOperations` で 1 つのまとめ（`cad.edits`・`bim.edits`・`pcb.edits`・`schematic.edits`）にする。エージェントに開くのは「既にあるものの数値・置き場所・名前の変更、複製、削除」の型だけ（CAD は `setParameter`・`updateFeature`・`transformBody`・`rename`・`setAppearance`・`setBodyMass`・`deleteClosure`・`duplicateClosure`、Building は `update`・`delete`・`setInhabitantHeight`、Circuit board は `update`・`updateMany`・`delete`、Schematic は `update`・`delete`・`move`）。新しい形・取り込み・テクスチャの追加・ネット表の差し替えは人が行う。開いていない型は「書けない場所」（not-writable）として拒否するので、共通の適合試験の規則 2 をその型で実際に走らせる。
- O4b：Construction・Factory・Simulation・Character も同じ `typedEditOperations` に載せる（`construction.edits`・`factory.edits`・`simulation.edits`・`character.edits`）。`put*` の型は共通の `replaceOnly` で「既にある ID の差し替え」だけを許し、新しい物の追加は人が行う。Simulation の Playground の案作りは、新しい文書に荷重がなく CAD の元も要るため E2E では未実施（NOT RUN）とし、単体の適合試験で確かめる。
- O4c：Ladder・Drawing・Geo・Animation も `typedEditOperations` に載せる（`ladder.edits`・`drawing.edits`・`geo.edits`・`animation.edits`）。Drawing は model に操作の型がないので、既存の純粋な編集（`updateDrawingSheet`・`moveDrawingItems` など）に型の名前を付けるだけにする。表題欄の照査者・承認者と改訂表、ビューの元の版、Geo の固定した Data から来た地物、Animation の層のロックと素材・元の参照は人が変える。Animation は版 2 の内容だけを扱う（版 1 は人が Editor で上げる）。Co-simulation は名前と結び付けだけを `content.patch` で開き、どの版の回路図とラダーを組むかは人が決める。これで 31 種類のうち 29 種類が操作を宣言し、残る Review と File は理由つきで操作を持たない。
- `typedEditOperations` は、まとめた編集の各操作を直前の状態で検査してから 1 回だけ適用し、その結果をコマンドに結び付ける（コマンドは検査した元の中身にだけ、その結果を返す）。途中で model が拒否した操作があれば、後ろの操作は検査も適用もせず、案全体を拒否する（Ryo 2026-12-13、#188）。
- 人だけが変える情報は、各操作の型の検査だけでなく、操作後の内容全体を `checkChange` で確かめる（Ryo 2026-12-13、#188 のレビュー）。Drawing はシートの照査者・承認者・改訂表を内容で比べて保ち、それを持つシートの削除も人に残す。Animation は元（sources）・素材（assets）・公開入力（publicInputs）を保ち、それを道連れにするレイヤーの削除も人に残す。Geo の 1 つの案は 1 つの Geo コマンドなので、model の 1 回あたりの操作上限（10）を、案の中の `geo.edits` をすべて合わせた数に当てる（分けても超えられない。共通の `checkRequest` で、どの操作も動かす前に確かめる）。
- Mind Map の `edit-branch` は、`link`（object か null）が宣言の型で表せないので、代理の宣言からは外す。

各段で、その段の種類の Playground の `External proposal demo` から、宣言した操作の案を作って採れることを E2E で確かめる。

## 4. Host（PaoBub）側に求めること

PaoBub 側の作り（代理の操作の種類・案の置き場・MCP の道具・Editor の画面で採る口）は PaoBub のリファクタリングの後に作る。
要件は PaoBub の `docs/design/agent-editor-operations-requirements.md`（AE-1〜AE-14、リファクタリングの Project への入力）に書く。
Editor が増えても PaoBub のコード・MCP の道具・案の管理の仕組みが増えない形にする。OEP 側が約束すること：

- 種類ごとに使える操作は `operationsOf(kind)` だけから読める（PaoBub に手の一覧を置かない）。Editor は PaoBub 専用のコードを持たない。
- 案の確かめは、PaoBub の server（Node）で `prepareOperations` を 1 回呼べば済む。ブラウザも Editor の画面も要らない。
- 採る前に `recheckPrepared`。採るのは今の `ArtifactEditor.propose`・`acceptProposal`。PaoBub の保存の口は、採った結果の hash と記録の `resultHash` が同じかを照らす（#892 の構造化提案と同じ）。

## 5. 範囲の外と、将来の拡張

範囲の外（OEP が持たない）：AI を動かすこと、prompt、モデルの選択、承認の規則（Host のもの）。

将来の拡張として残すもの（今の段では作らない。作るときも同じ操作の約束・記録・採用の流れに載せる）：

- 形状を新しく作る操作（CAD・BIM のスケッチや押し出し）。
- 素材（画像・メッシュ・テクスチャ）を足す操作。素材は Host が参照として渡す。
- 書き出し（PDF・PPTX・動画）と下見の画像。`export-core` を headless にする話と合わせる。
- 複数の成果物をまたぐ 1 つの案（文書と表を同時に変える）。今は 1 つの案は 1 つの成果物。
- 外の AI が直に編集する形（PaoBub AE-14）。そのときも同じ操作の約束・作業ブランチ・確かめを通す。

## 6. 決めたこと（Ryo 2026-12-12「進めて」の範囲で推奨どおりに置き、同日の見直しで D2 を直した）

- D1：組み込みの Editor も `operations@0-draft` と同じ宣言の形（新しい形を作らない）。
- D2：`content.patch` は、種類が書き換えてよい場所を宣言したときだけ開く。種類ごとの制限（`checkChange`）・元の値の `test`・`kind.validate` を必ず通す。意味の操作があれば、そちらを勧める。
- D3：差分の adapter が無い種類も、構造の差分で人が読める形にする（「JSON の写しだけ」をやめる）。
- D4：技術の種類は、パラメータの変更・複製・削除まで。形状を描く操作は持たない。

## 7. 全 Editor が終わったときの対応表

O5 で、種類ごとに次の 5 つの対応を一覧にする（`operationsOf` と各種類の試験から作り、手で書かない）：
操作の宣言（意味の操作の数・`content.patch` の書き換えてよい場所）／入力の確かめ（宣言・`checkInput`・`checkChange`）／
差分（domain の adapter か構造の差分か）／採用（`acceptProposal` で採れるか）／Undo（1 回で戻るか）。

O5a では `apps/playground/src/kinds/operations-coverage.test.ts` が同じ登録情報と 1 回の適合試験から、対応表 `docs/agent-operations-support.md` と機械可読カタログ `docs/agent-operations-catalog.json`（`oep.agent-operations-catalog@1`）を生成する。

- Host 入力は `KindDefinition.hostInputs` に名前・型・必須か・影響先（create / validate / operations / samples）を宣言する。
- `operationConformanceReport` と `kindConformanceReport` は規則ごとに pass・fail・not-run・exempt を返す。採用（headless）は `identical` と `recheck`、Undo（headless）は `undo` の結果を使う。未実施と免除は成功に含めない。
- `atomic` は種類の試験用の写しにだけ、入力の宣言を満たし実行時に失敗する操作を足す。見本の操作をすべて実行した後の内容が準備済みの結果と一致し、その次の操作で案全体を拒否し、元の内容を変えず、部分的な結果や記録を返さないことを確かめる。準備や入力検査で止まって最後の操作に届かない場合は not-run とし、生成検査を通さない。
- 画面 E2E の参照は Playwright の `--list --reporter=json` で対象 spec をまとめて列挙し、`scripts/e2e/compare.mjs` と同じ project・spec・完全な試験名（グループを含む）で照合する。登録が 0 件・複数件、または静的にスキップや失敗を予定する試験なら生成を止める。CAD と Construction は実行条件 `CAD_OCCT_DIST` を明記し、未設定が唯一のスキップ理由なら登録の照合だけを認める。Simulation の画面は理由付きで NOT RUN とする。
- 列挙は画面の採用・Undo の成功を証明しない。実行結果は対象 commit・実行範囲とともに各 PR の検証記録に残す。固定版の受け入れ時はその版の試験結果と参照を照合し、未実施を成功に数えない。

### 7.1 O5 の拡張：PaoBub 以外の Host にも開く（2026-12-13）

OEP を PaoBub 専用の操作基盤にしない。PaoBub は共通契約を使う代表的な Host の一つとし、
他の製品・AI agent・独立したアプリからも同じ Editor の宣言と検証を使えるようにする。
O4c の受入後の対応範囲は、Playground の registry の外で登録される Workflow Definition を含む 31 種類中 29 種類（Review と File は理由付きで操作なし）。
これは宣言された操作の対応範囲であり、各 Editor の全編集機能を AI に開くことではない。

O5a と外部公開準備を分ける。O5a の固定版を PaoBub に渡すために O5b〜O5d の完了や公開を待たない。
PaoBub 側の実装時期は従来どおり §4 と PaoBub 側のリファクタリング・受入条件に従う。
O5b〜O5d は O5a の共通契約に依存し、独立に進められる単位は並行する。
操作処理を SDK・MCP・埋め込み用に作り直さず、既存 package の公開の口を正本とする。

| 段                               | 成果物                                                                                                                   | 受入の条件                                                                                                                                                                                                         |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| O5a：宣言一覧と PaoBub 連携      | §7 の対応表、機械可読な操作カタログ、固定版・導入差分                                                                    | O4c の受入、Workflow Definition を含む全 31 種類と 29 種類の操作契約の照合、Host 入力の要否、採用・Undo の検査結果の自動生成、対象外・免除・未実施の理由、PaoBub への版上げに必要な情報が揃う                      |
| O5b：外部 Host 向け headless SDK | 公開 API、registry の共通組み立て口と Host 入力の契約、型・操作宣言の schema、配布単位、依存関係とビルド手順、互換性方針 | 独立した Node Host が公開 entrypoint と必要な Host 入力だけで registry を組み立て、操作を発見し、準備・差分・再検証・結果照合できる。PaoBub・Playground・React UI に依存しない。入力不足時は明示的に利用不可とする |
| O5c：非エンジニア向け外部接続    | Remote MCP、最小 reference Host、ChatGPT・Claude・Copilot Studio の接続実証、Web Editor・埋め込みの導入ガイド            | いずれも O5b の同じ契約を利用し、操作の一覧を手で持たない。外部 Host で準備から採用・保存・Undo までの経路（画面を持たない Host の履歴を含む）と拒否経路を検証する                                                 |
| O5d：公開準備                    | パッケージの配布候補、適合試験、公開文書・制限一覧、リリース候補の検査記録                                               | clean な外部 consumer への導入と検査を再現できる。配布候補の依存・版・ライセンス・来歴・セキュリティ、実行隔離と資源上限の実測・負例を確認し、公開可否を判断できる記録が揃う                                       |

#### 非エンジニア向けの先行提供：Remote MCP を最初の利用経路にする（2026-12-13）

外部提供の最初の利用者は、開発者だけでなく普段 ChatGPT・Claude・Microsoft 365 Copilot を使う人とする。O5b は O5c に必要な公開 entrypoint と headless の依存境界を先に整える段とし、汎用 npm パッケージの正式公開、独自 AI チャット、CLI の整備を先行提供の前提にしない。O5c を次の順で進める（O5a の PaoBub 向け固定版とは独立）。

| 順    | 成果物・検証                                                                                                                                                                                                                                                                    |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| O5c-1 | HTTPS の Remote MCP（Streamable HTTP を基本）と最小の reference Host。共通の操作カタログ、成果物の作成・一覧・参照、案の準備・差分・状態参照、認可された人による採用・保存・履歴、Web Editor への導線。サポート済みの作成テンプレートと操作だけを開く。                         |
| O5c-2 | ChatGPT の custom MCP plugin と Claude の remote custom connector で、エンジニア向けのローカル環境なしに実際の会話から操作する。次に Microsoft 365 Copilot の Copilot Studio agent を介した接続を検証する（一般消費者向け Copilot が任意 MCP を直接登録できるとは仮定しない）。 |
| O5c-3 | MCP Apps 対応 Host では軽量な差分・プレビュー・確認 UI を共通の UI resource として検証する。重い Editor と未対応 Host は同一成果物の Web Editor を開く。既存の埋め込み見本と CLI はこの共通経路の後に整える。                                                                   |

- 非エンジニアの利用の受入条件は、接続・サインインから、自然言語で案を作り、差分を読み、本人が採用または拒否し、同じ成果物を Web Editor で開いて編集・再参照・Undo できること。少なくとも文書・スライド・業務系・技術系の代表例を通し、各 Host の利用条件・実行結果・非対応機能を個別に記録する。任意の CAD 形状の生成や未対応の書き出しを保証しない。
- 最小 reference Host は OEP の core から分離する。OAuth 等のクライアント別認証互換性、成果物単位の認可、利用者間の隔離、保存・固定版・監査、短命なアクセス用リンク、再試行時の冪等性、上限・タイムアウトを設計・検査する。モデルからの tool call や MCP の確認ダイアログだけを本人の正式採用と見なさない。ファイル入出力の可否は Host ごとに確認し、必要なら Web Editor のアップロード・ダウンロード経路を利用する。PaoBub の組織・工程・承認機能を複製しない。
- O5d はこの reference Host と Remote MCP の限定実証・公開準備を優先し、npm 配布準備は並行または後段にできる。公開ディレクトリへの申請（ChatGPT plugin directory、Claude connector directory、Microsoft の適切な配布経路）はそれぞれの審査・管理者設定・利用資格・運用条件を確認し、正式な申請・公開は別途判断とする。URL の登録による実証と一般利用者への公開を区別する。
- 接続仕様の参照先（2026-12-13）：[ChatGPT custom MCP](https://developers.openai.com/api/docs/guides/custom-mcp-server)、[MCP Apps UI](https://developers.openai.com/plugins/build/app-quickstart)、[Claude remote MCP](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)、[Copilot Studio MCP](https://learn.microsoft.com/microsoft-copilot-studio/mcp-add-existing-server-to-agent)。実装時に最新の仕様・認証・配布要件を確認する。

- 成果物の新規作成は操作の契約の外にあり、同じ公開 registry の各 kind の `create`・対応済みテンプレート（外部 Extension は既存の `create@0-draft` の契約）を使う。Host の作成権限・入力・`kind.validate`・資源上限を確かめ、作成と保存に成功した固定版（成果物 ID・版 ID・内容 hash）を後続の操作案の元にする。作成できない kind・権限不足・作成失敗では部分的な成果物を残さない。O5c-1 の受入試験でこの経路と拒否経路を確かめる。

#### 共通契約と公開 API

- O5b で公開の registry 組み立て口（または同じ正本から生成する公開 factory の一覧と組み立て手順）を定める。現行の `cadKind(kernel)`、`scheduleKind(timeZone)`、Structured Graph の `host.profileFor/create`、Playground の外で登録する Workflow Definition を出発点に、全 kind の Host 入力を棚卸しする。O5a のカタログに、入力なしで動く kind、必要な kernel・時間帯・profile・参照解決等の入力の型と必須性、利用不可の理由を記録する。外部 Host が Playground の登録一覧を複製することは禁止する。
- Host 入力は信頼された Host の設定から注入する。AI の引数で kernel の実装や任意の module・profile resolver を選ばせない。CAD kernel の配布・初期化・版、Schedule の時間帯、Graph profile の ID・版／digest と resolver の契約など、準備と再検証の結果に影響する入力を固定し、その識別情報を準備記録に結び付ける（秘密そのものは記録しない）。既存の `PreparedRecord`・platform の結び付けで足りない場合だけ共通契約を拡張し、入力が変わった場合は古い案を拒否する。依存不足を暗黙の既定値や別の kernel に置き換えない。外部 consumer 試験では依存の揃う場合・欠ける場合・変更された場合を通す。

- `operationsOf`、`prepareOperations`、`reviewDiffOf`、`recheckPrepared`、`matchesPrepared`、`kindConformanceProblems` を起点に、既存公開 entrypoint を調べる。必要な場合だけ薄い公開 facade を設ける。外の Host が内部ソースや Playground の registry を import する前提を置かない。
- カタログは同じ registry・宣言・適合試験から生成する。kind、操作 ID・版、入力の形、意味の操作と直接 patch の区別、書ける場所、差分の種類、対応・対象外・免除の理由、契約・platform の版を明示する。配布候補と文書の一致を試験する。
- Headless の配布に必要な依存の閉包・公開 entrypoint・型・Node の対応範囲を確認し、実際に独立した consumer に導入して試す。現行の private workspace をそのまま npm に公開できるとは仮定しない。パッケージ名・配布先・版の付け方は既存の公開方針を調査して決める。
- API・宣言 schema・native content の互換性と破壊的変更の扱い、廃止予告、固定版への復帰を文書化する。準備した案を別の版や契約で無条件に採ることは禁止する。
- 操作の入力 schema、許可する操作型、書込み可能な場所、`checkInput`・`checkChange`・検証規則、結果の意味に外部から見える変更があれば、その操作の版を必ず上げる。SemVer を用い、互換性を壊す変更（従来通った入力を拒否する・意味や出力の契約が変わる等）は major、後方互換の追加は minor、契約を変えない修正は patch とする。実装コード・kernel 等の変更は platform／Host 入力の識別子にも反映する。宣言 hash が変わった場合は、版番号の付け忘れがあっても `recheckPrepared` が旧記録を拒否する。版の規則と拒否を自動試験する。

#### 外部 Host・MCP・埋め込みの境界

- `PreparedRecord`、元の固定版、準備した結果・差分、採否と保存の記録は Host が権限付きの永続 store に置く。MCP Server は stateless とし、必要な状態は Host が提供する store を通して扱う。案 ID の所有者・成果物・版・契約・Host 入力を照合し、別利用者からの参照を断る。MCP プロセスやクライアントが持つ写しだけを根拠に採用しない。採用時は Host が現在の版と権限・本人の承認を再確認し、隔離環境で `recheckPrepared` を実行してから、競合を防ぐ条件付き更新の中で `matchesPrepared` による結果照合と保存を行う。再送・期限切れ・中断・競合時は部分的な採用を残さない。
- サーバーで信頼できない入力を処理する `prepareOperations` と `recheckPrepared` は、HTTP/MCP の処理本体から隔離した実行プロセス／sandbox で行う。worker thread や JS heap 上限だけに頼らず、native/WASM の使用量も含む OS レベルのメモリ・CPU・wall-clock 上限を強制する。任意のネットワーク・Host の秘密・他利用者のデータ・ファイルへのアクセスを既定で閉じ、必要な固定入力だけを渡す。上限超過や取消時は実行と子プロセスを終了し、不完全な結果・準備記録を採用可能にしない。
- O5c-1 の初期検証用の資源予算案は通常の prepare/recheck 1 回あたり wall-clock 10 秒・総メモリ 512 MiB、CAD 等の重い kind は明示的な別枠で 30 秒・1 GiB とする。これは公開値の確定ではなく、実測に基づいて kind ごとの CPU 時間・入力/出力・同時実行数・利用者別割当・待ち行列の上限とともに決定する。未設定の上限や無制限への fallback は認めない。O5c-1 で設定と適用を試験し、O5d で計測と過負荷試験を記録する。拒否は `resource-limit`（時間・メモリ・CPU・並列枠等の区別）または取消・実行失敗として構造化し、再試行条件を返す。名称は既存の拒否型を調べて確定する。

- OEP は AI の実行、prompt、認証、権限、承認の規則、永続化・組織管理を持たない。Host は元の成果物・版・現在の中身・実行者の権限を確かめ、採用・保存時の同一性と履歴を保証する。検証済みの案を権限や承認の代わりにしない。
- MCP は宣言の発見、Host が許した成果物の参照、操作案の準備・差分・状態参照の共通の口を持つ参照実装とする。Editor 別の道具を列挙して実装しない。採用は Host の承認・採用経路を通し、MCP を直接書込みの裏口にしない。任意の file path・コード実行を公開せず、入力・応答の予算と拒否理由を明示する。
- 埋め込みは既存の Surface と `ArtifactEditor`・履歴を利用する。独自の保存・差分・Undo を増やさない。外部 Host が新しい Editor の登録を読み取るだけで同じ道を使えることを検証する。

#### 検証・公開の条件

- O3 以降の 6 項目の適合試験を保持する。外部 consumer からも全対象 kind の登録と宣言を確認し、代表的な事務・技術系 Editor と Workflow Definition を使う正常系、版・内容の不一致、記録改変、未知の操作・版、書込み範囲外、権限拒否、途中失敗、採用結果の不一致、Undo の負例を検査する。Review と File は操作を提供しないことを確かめる。skip・未実施・免除は成功に数えない。
- O5d のセキュリティ検査は、巨大入力・無限実行・native/WASM のメモリ超過・同時要求・取消・プロセス異常終了、別利用者へのデータアクセス、準備記録の改変・再送・失効を負例に含める。上限が実際に強制され、他の利用者や MCP 本体が影響を受けず、未検証の案が残らず、次の正常要求が成功することを確認する。
- 実装の追加に合わせて関連単体・適合・外部 consumer の E2E と必要な既存ゲートを流し、対象 SHA・実行環境・結果・残課題を記録する。同じ保証を二重に実装・検査しない。
- O5d は正式な公開の準備までとする。[OSS Preview の公開条件](release/OSS-PREVIEW-GATE.md)、[開発とリリース](../DEVELOPMENT.md)、[商用 OEM の公開条件](release/COMMERCIAL-OEM-GATE.md) と [商用β方針](../BETA-COMMERCIAL-POLICY.md) を維持する。AGPLv3 の公開ソースと別契約による商用 OEM を区別し、第三者権利・再許諾範囲も確認する。正式な npm 配布・β/GA 宣言・商用契約の開始は別途受入・判断を要し、この計画の受入だけでは行わない。
