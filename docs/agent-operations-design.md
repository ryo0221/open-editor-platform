# 外の AI からの Editor の操作：全 Editor に共通の操作の約束

設計の版 1、2026-12-12 JST。元の main は `69daf37d`。段 O1 は、この設計と同じ PR で `packages/artifact-kinds/src/operations.ts` に入れた。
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

`KindDefinition` に、任意の `operations` を足す。形は `operations@0-draft` の Extension とまったく同じにする。

```ts
interface KindDefinition<C> {
  // …今までの欄
  /** operations@0-draft と同じ宣言と package のコード。無ければ共通の操作（§2.2）だけ */
  operations?: { declarations: readonly OperationDeclaration[]; adapter: OperationsAdapter<C> };
}
```

- 宣言は `operationDeclarationProblems` で登録の時に確かめる（数・大きさ・形の上限も Extension と同じ）。
- `registerKind` は宣言を凍結して `RegisteredKind.operations` に出す。`KindRegistry.operationsOf(kind)` で、
  その種類で使える操作の宣言（共通の操作を含む）を 1 か所で読める。Host が手で一覧を持たない。
- `./kind` は今までどおり React を読まない。`adapter` も headless（Node で動く）でなければならない。

### 2.2 全 Editor に共通の操作（K2）

どの種類にも、宣言を書かずに次の 2 つが使える。`artifact-kinds` の headless の module に置く。

| ID              | 版      | 入力                                                                                                                      | 何をするか                                                                                                                                                                         |
| --------------- | ------- | ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `content.patch` | `1.0.0` | `ops`：JSON Patch（RFC 6902、`value` は JSON の文字列）の `test`・`add`・`remove`・`replace`・`move`・`copy`、最大 200 件 | native の中身の JSON を直に変える。**変える場所ごとに `test` で元の値を言うこと**（`remove`・`replace`・`move` の元。無ければ断る）。適用の後に `kind.validate` を通らなければ断る |
| `text.replace`  | `1.0.0` | `selector`・`before`・`after`                                                                                             | 今の `editor-host` のもの。`native.text` を持つ種類だけ                                                                                                                            |

- `content.patch` は、意味の操作が無い種類でも、AI が案を出せるようにする最後の手段。意味の操作（§2.3）がある種類では、
  Host が意味の操作を先に勧める（MCP の道具の説明と、案の一覧で「中身の直の書き換え」と分けて出す）。
- 上限：入力は今の `OPERATION_LIMITS.inputBytes`（20 KiB）。大きな中身（画像・メッシュ・CAD の形状）を入れる操作は、
  `content.patch` では受けない（`add`・`replace` の値は 16 KiB まで、バイナリの欄・`src` の data URL は断る）。
- `test` が合わないとき（元の値が変わった）は `stale-value`、適用できないパスは `missing-target`、validate を通らなければ `invalid-content` で断る。

### 2.3 Editor ごとの意味の操作（K3）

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

`reviewProposedCommands` で adapter が無いときに `unsupported-domain` で JSON の写しだけを返すのをやめ、
共通の**構造の差分**（JSON Pointer ごとの前後の値。配列の要素は安定 ID の欄があればそれで対応づける）を返す。
`status: 'ready'`、`changes` の各要素は `property` に JSON Pointer、`units` は `unknown` とし、domain の adapter があればそちらを使う。
Geo・CAD は座標系・単位を言えないので、数の欄は `units: 'unknown'` と明示し、人に「単位を確かめて」と出す。

### 2.5 Host が使う口（K5）

`@editor-platform/artifact-kinds/operations`（headless）に、Host の server が 1 本で使える関数を置く。

```ts
prepareOperations(registry, kind, content, operations: { id; version; input }[], base):
  | { status: 'ready'; command: EditorCommand<C>; result: C; review: ProposalReview }   // 写しに適用した結果と差分
  | { status: 'refused'; reason; message; index }                                       // 何件目でなぜ断ったか
```

- 1 つの案に入る操作は最大 100 件。全部を 1 つの `transaction` にする（採ると 1 回の Undo）。
- 入力の確かめ（宣言）→ `checkInput` → `command` → 写しに適用 → `kind.validate` → 差分、の順。途中で 1 件でも断れば案にしない。
- 版：`base` に Host の版（PaoBub なら作業ブランチの commit とファイルの hash）を入れ、`ProposedCommands.reads.target` に写す。
  採るときは今の `applyHostProposal` が照らし直す。

## 3. 段

| 段  | 中身                                                                                                                                                                 | 目安                |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| O1  | K1（`KindDefinition.operations`・`operationsOf`）、K2（`content.patch`）、K5（`prepareOperations`）、試験                                                            | 1 PR                |
| O2  | K4（構造の差分）と、Design・Structured Graph・Workflow Definition の指示を `*.intents` に（Workflow Definition は `./kind` が無いので、headless の `./kind` も足す） | 1 PR                |
| O3  | 事務の種類（document・structured-data・whiteboard・mindmap・slide・schedule ほか 6）の意味の操作                                                                     | 種類 3〜4 ずつ 3 PR |
| O4  | 技術の種類（cad・bim ほか 11）のパラメータの操作                                                                                                                     | 2〜3 PR             |
| O5  | 種類ごとの宣言の一覧と、PaoBub への版上げ（PaoBub 側の段の前提）                                                                                                     | 1 PR                |

各段で、その段の種類の Playground の `External proposal demo` から、宣言した操作の案を作って採れることを E2E で確かめる。

## 4. Host（PaoBub）側に求めること

PaoBub 側の作り（代理の操作の種類・案の置き場・MCP の道具・Editor の画面で採る口）は PaoBub のリファクタリングの後に作る。
要件は PaoBub の `docs/design/agent-editor-operations-requirements.md`（リファクタリングの Project への入力）に書く。OEP 側が約束すること：

- 種類ごとに使える操作は `operationsOf(kind)` だけから読める（PaoBub に手の一覧を置かない）。
- 案の確かめは、PaoBub の server（Node）で `prepareOperations` を 1 回呼べば済む。ブラウザも Editor の画面も要らない。
- 採るのは今の `ArtifactEditor.propose`・`acceptProposal`。PaoBub の保存の口は、採った結果と保存する中身が同じかを照らす（#892 の構造化提案と同じ）。

## 5. 範囲の外

- AI を動かすこと、prompt、モデルの選択、承認の規則（Host のもの）。
- 新しい形状を描く・画像やメッシュを入れる操作（CAD・BIM・画像）。必要になったら、参照する素材を Host が渡す形で別に決める。
- 書き出し（PDF・PPTX・動画）と下見の画像。`export-core` を headless にする話は別の段。
- Editor をまたぐ 1 つの案（文書と表を同時に変える）。1 つの案は 1 つの成果物。

## 6. 決めたこと（Ryo 2026-12-12「進めて」の範囲で、推奨どおりに置いた）

- D1：組み込みの Editor も `operations@0-draft` と同じ宣言の形（新しい形を作らない）。
- D2：全種類に `content.patch` を開く。ただし元の値の `test` を必須にし、`kind.validate` を通す。意味の操作があれば、そちらを勧める。
- D3：差分の adapter が無い種類も、構造の差分で人が読める形にする（「JSON の写しだけ」をやめる）。
- D4：技術の種類は、パラメータの変更・複製・削除まで。形状を描く操作は持たない。
