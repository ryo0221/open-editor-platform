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
  package のコードが中身を書き換えようとすれば `command-failed` で断る。途中の 1 件で断れば、案は何も残らない（全部か無しか）。
- **結び付け（P1）**：`ready` の `record`（`PreparedRecord`）に、操作の約束の版 `agent-operations@1`・OEP の版（`platform`）・種類・
  操作の契約の hash（`operationsContract`：全部の宣言の ID・版・入力の形と、`content.patch` の書き換えてよい場所。`adapter`・`checkChange` のコードの同一性は OEP の版で固定する）・元（成果物 ID・版 ID・中身の hash）・操作の並び（ID・版・入力）・結果の hash を入れ、全体の hash（`digest`）を付ける。
  `base.contentHash` が渡した中身と合わなければ `stale-value` で断る。採る前に `recheckPrepared` で、記録が書き換えられていないか、
  OEP・宣言が変わっていないか、元が変わっていないか、同じ操作で同じ結果になるかを照らし直す。照らし直しは準備と同じ確かめ（各ステップが読む ID を含む）を、記録の `reviewDomain` と同じ差分の adapter で行い、違う adapter・adapter 無しなら `contract-changed` で止める。Host はこの記録を、採用・保存・ゲートの結果まで 1 つの操作の記録として持つ（PaoBub AE-12・AE-13）。
  OEP が用意するのは `matchesPrepared` までで、PaoBub の実際の採用・保存の経路で必ず呼ばれることは Host 側の実装と試験で保証する（AE-6）。
- Host の版の照らし方：OEP の `applyHostProposal` が照らすのは Editor の版（`reads.target` の `artifactId`・`versionId` と Editor の `baseVersionId`）だけ。
  PaoBub の作業ブランチの commit やファイルの hash は OEP では照らさない。Host は `base.contentHash`（今のファイルの中身の hash）と `recheckPrepared`、
  自分の commit の確かめで照らす。Editor の `versionId` に何を入れるかは Host が決める（PaoBub AE-6・AE-13）。
- 1 つの案に入る操作は最大 100 件。全部を 1 つのコマンドにする（採ると 1 回の Undo）。何も変えない案は `no-change` で断る。
- **検証した結果だけを使う（Ryo 見直し 2 回目 P1）**：package のコードは準備の時に 1 回だけ動かす。順は、入力の確かめ（宣言）→ `checkInput` → `command` → 凍結した写しに適用 → `kind.validate` → 書き換えてよい場所 → `checkChange`。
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

| 段  | 中身                                                                                                                                                                                                                                                   | 目安    |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------- |
| O1  | K1（`KindDefinition.operations`・`operationsOf`）、K2（`content.patch`）、K5（`prepareOperations`・`recheckPrepared`・共通の確かめ）、試験                                                                                                             | 1 PR    |
| O2  | O2a：K4（構造の差分の adapter）と `design.intents`。O2b：Structured Graph・Workflow Definition の指示を `*.intents` に（Workflow Definition は `./kind` が無いので、headless の `./kind` も足す）                                                      | 2 PR    |
| O3  | 事務の種類の意味の操作。O3a：structured-data・whiteboard・mindmap と、適合試験を必須にする仕組み・対応表。O3b：document・slide・schedule。O3c：estimate・analysis・business-process・business-finance・kpi-tree・fiction-map と react-ui・review・file | 3 PR    |
| O4  | 技術の種類（cad・bim ほか 11）のパラメータの操作                                                                                                                                                                                                       | 2〜3 PR |
| O5  | 種類ごとの宣言の一覧と、PaoBub への版上げ（PaoBub 側の段の前提）                                                                                                                                                                                       | 1 PR    |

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
