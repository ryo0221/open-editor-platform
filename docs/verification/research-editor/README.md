# Research Editor 検証報告

[受け入れ条件](../../editor-acceptance.md)のIDと[設計](../../research/design.md)の要求（R01–R28）に、実施した検証を結び付ける。設計のレビュー経緯は[設計レビュー記録](design-review.md)、実装のレビュー経緯は[実装レビュー記録](implementation-review.md)、使い方は[利用ガイド](../../research/guide.md)にある。

## 対象と宣言範囲

| 項目                    | 内容                                                                                                                                                                                                        |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Editor / kind / package | Research Editor / `research` / `@editor-platform/research-core`・`@editor-platform/research`                                                                                                                |
| 検証したcommit          | 実装PRの記録に、実行したheadとbaseを書く（この文書を含むcommitのSHAは自身に書けないため）                                                                                                                   |
| 設計書の版              | 2.14（[Issue #276](https://github.com/ryo0221/open-editor-platform/issues/276)）                                                                                                                            |
| 実施日                  | 2026-12-24                                                                                                                                                                                                  |
| 宣言する能力と上限      | 設計 §4 の matrix。8ビューの編集、日本語入力（C01）、外部の提案（C03）、CSV（C07）、desktop Chromium と mobile viewport（C10）。JSON 16 MiB、固定参照は保存版 2 MiB・表 100行×30列まで                      |
| 非対応                  | 共同編集、共通コメント、テンプレート・再利用、React/TSX bridge、Office・PDF・音声・動画の直接入出力、参照の更新連動、他Artifactを根拠にすること。録音・文字起こし・配布・AI実行・認証・永続化は Host の役割 |
| 今回の変更と回帰対象    | 新しい2 package、通常Playgroundの登録、固定参照 adapter、kind catalog。種類の登録に関わる既存の試験を回帰対象にした                                                                                         |

## 環境

| 項目                                        | 値                                                                                            |
| ------------------------------------------- | --------------------------------------------------------------------------------------------- |
| OS / Node / npm                             | Ubuntu 24.04 / 22.24.0 / 10.9.9                                                               |
| Browser                                     | Playwright 1.63.0 の Chromium 159.0.8154.112                                                  |
| Desktop / mobile viewport / embed container | 1440×900 / Playwright の mobile project / 独立Hostで 320px から desktop 幅まで                |
| 独立Host / 通常Host                         | `tests/fixtures/research` / Playground。どちらも dev server で操作し、production build も成功 |
| Fixture                                     | `sampleResearch()` の合成データ（schema 1）                                                   |
| 外部reader                                  | Python 3.13.18 の `csv`（strict）、LibreOffice 24.2.7.2（headless 変換）                      |
| OSの日本語IME / 実機 / screen reader        | NOT RUN / 宣言範囲外 / 宣言範囲外                                                             |

## 実行記録

| Command                                                            | 対象・件数                                                                            | 結果                                                                                                                                                             |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check:files`・`npm run check:areas`                       | repository 全体                                                                       | PASS                                                                                                                                                             |
| `npm run lint`・`npx tsc --noEmit`                                 | repository 全体                                                                       | PASS                                                                                                                                                             |
| `npm run build`・`npx vite build --config vite.research.config.ts` | 通常Playground・独立Host                                                              | PASS                                                                                                                                                             |
| `npx vitest run`（関連する範囲）                                   | research・research-core・reference-adapters・kind-catalog・artifact-kinds・playground | レビュー前の `04984c2` で616件中 615 PASS・1 FAIL。FAIL は `make-artifact.baseline.test.ts` の business-process で、変更前の main（`95536e5`）でも同じく失敗する |
| `npx vitest run`（レビューの修正が触れた範囲）                     | research・research-core・reference-adapters・entrances                                | 312件 PASS                                                                                                                                                       |
| `npm run test:tooling`                                             | `scripts/tests` 全体                                                                  | 227件中 222 PASS・5 FAIL。5件は変更前の main でも同じ理由で失敗する（下記）                                                                                      |
| `npx playwright test --config playwright.research.config.ts`       | 独立Host 42件                                                                         | PASS                                                                                                                                                             |
| `npx playwright test tests/e2e/research-playground`                | 通常Playground desktop 14件・mobile 2件                                               | PASS                                                                                                                                                             |
| 種類の登録に関わる既存の e2e                                       | 下記                                                                                  | 220件 PASS                                                                                                                                                       |

`scripts/e2e/affected.mjs` は共有設定の変更から全 spec を選ぶ。[過去の種類登録PR](https://github.com/ryo0221/open-editor-platform/pull/227)と同じく、種類の登録に関わる spec に絞った: `agent-operations`、`artifact-references*`、`template-editor`、`workflow-definition-filter`、`template-structure-shared`（共有 helper を変更）、`kpi-tree-playground*`。全 E2E は実行していない。

## 条件ごとの判定

「core」は `packages/research-core/src`、「entrances」は `apps/playground/src/kinds/office/research-entrances.test.ts`、「embed」は `tests/fixtures/research/editor.spec.ts`、「playground」は `tests/e2e/research-playground*.spec.ts`。

| ID  | 結果    | 証拠                                                                                                                                                                                                                                                                                                                                                                                      | 未確認の範囲・N/A理由                                                                                                                                                                                      |
| --- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| N01 | PASS    | 設計 §1・§4、8ビューの横断（playground）                                                                                                                                                                                                                                                                                                                                                  |                                                                                                                                                                                                            |
| N02 | PASS    | core `schema`・`analysis`・`edits` の試験（全参照列、証明付きID、版の鎖、分母、上限）                                                                                                                                                                                                                                                                                                     |                                                                                                                                                                                                            |
| N03 | PASS    | V1→V2（付け替え・カードの移動・統合）→再読込→V1復元（embed・playground）、ビュー切替と選択で content の hash が変わらない（embed）                                                                                                                                                                                                                                                        |                                                                                                                                                                                                            |
| N04 | PASS    | core `edits`・`builders`、entrances。まとめて確定した入力は1編集になり、1つでも拒否なら何も変わらない（embed「inputs confirmed together」「one refusal keeps every field as typed」「two ends that are only valid together」。断られた欄が前にある場合と後にある場合）                                                                                                                    |                                                                                                                                                                                                            |
| N05 | PASS    | embed・playground の Undo/Redo、read-only。入力途中・拒否された入力の保留（embed「inputs confirmed together」「refused text stays」「refused text holds」「typing goes on」「adding a version or a sheet」「the reason follows」「a refusal around a drag」「a proposal is not adopted」「a pasted transcript」、playground「unfinished input holds」（ビュー・保存・read-only の拒否）） |                                                                                                                                                                                                            |
| N06 | PASS    | embed 42件、独立Hostの build                                                                                                                                                                                                                                                                                                                                                              |                                                                                                                                                                                                            |
| N07 | PASS    | playground（作成・保存・再読込・import・非対応の入口）、kind-catalog の試験                                                                                                                                                                                                                                                                                                               |                                                                                                                                                                                                            |
| N08 | PASS    | core の addresses。同じローカルIDの発言・回答を別ビューと再読込の後に遡及（playground「the source of a local ID」）、同じIDの質問と版（embed「the selected question keeps its version」）、確定・付け替えの Undo（embed「Undo of a publish or a rebind」）                                                                                                                                |                                                                                                                                                                                                            |
| N09 | PASS    | embed・playground の read-only（書き込む欄・選択・チェック・ボタンが無効）、entrances の拒否                                                                                                                                                                                                                                                                                              |                                                                                                                                                                                                            |
| N10 | PASS    | native の roundtrip、壊れた draft・保存版の拒否（entrances・embed・playground）、保存失敗・retry・遅れて届いた保存（playground、embed）                                                                                                                                                                                                                                                   | 旧 schema の読み込みは N/A。schema 1 が最初の版で、未知の版は拒否する                                                                                                                                      |
| N11 | PASS    | embed（keyboard、focus、幅ごとの重なり・はみ出し）、playground mobile。8ビューの実画面を desktop・mobile で目視                                                                                                                                                                                                                                                                           |                                                                                                                                                                                                            |
| N12 | PASS    | 文字列を markup として扱わない（embed）、CSV の式の無害化（core、外部 reader）                                                                                                                                                                                                                                                                                                            | asset は持たない                                                                                                                                                                                           |
| N13 | PASS    | 上の実行記録                                                                                                                                                                                                                                                                                                                                                                              | 全 E2E・全単体試験は実行していない                                                                                                                                                                         |
| N14 | PASS    | 本書、[利用ガイド](../../research/guide.md)、[package README](../../../packages/research/README.md)、[実装状況](../../status.md)、能力 catalog                                                                                                                                                                                                                                            |                                                                                                                                                                                                            |
| C01 | NOT RUN | 合成 composition は PASS（embed。変換中の Enter で確定しない、1編集になる）                                                                                                                                                                                                                                                                                                               | OS の日本語IME は未確認。Windows の Microsoft IME で確認するまで、この能力は受け入れ済みとしない                                                                                                           |
| C02 | N/A     |                                                                                                                                                                                                                                                                                                                                                                                           | 共通コメントは宣言しない。Host のコメントの入口は無効（playground）                                                                                                                                        |
| C03 | PASS    | `kind.test.ts` の共通 conformance、entrances、embed（preview・採用・取り下げ・古い提案の拒否）                                                                                                                                                                                                                                                                                            | 共通の表示 conformance のうち `responses changed`・`transcripts changed` の2項目は対象がない。どちらの要素も全部の値が ID を決めるため、変更は「削除と追加」になり、変更としては拒否される（同試験で確認） |
| C04 | N/A     |                                                                                                                                                                                                                                                                                                                                                                                           | `sharedSessions:false` で共同編集の入口を登録しない                                                                                                                                                        |
| C05 | N/A     |                                                                                                                                                                                                                                                                                                                                                                                           | template domain に登録しない                                                                                                                                                                               |
| C06 | N/A     |                                                                                                                                                                                                                                                                                                                                                                                           | `nativeReuse` が常に false                                                                                                                                                                                 |
| C07 | PASS    | core `csv`、embed、外部 reader（下記）                                                                                                                                                                                                                                                                                                                                                    | 書式・式・複数シートは対象外                                                                                                                                                                               |
| C08 | N/A     |                                                                                                                                                                                                                                                                                                                                                                                           | React/TSX の入口を登録しない                                                                                                                                                                               |
| C09 | N/A     |                                                                                                                                                                                                                                                                                                                                                                                           | 大容量 asset を持たない。録音は Host                                                                                                                                                                       |
| C10 | PASS    | desktop Chromium と mobile viewport                                                                                                                                                                                                                                                                                                                                                       | 実機・他の browser・screen reader は宣言しない                                                                                                                                                             |

## 設計の要求との対応

| 要求          | 証拠                                                                                                                                                                                                              | 結果                                         |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| R01・R20      | playground「one piece of evidence through all eight views」                                                                                                                                                       | PASS                                         |
| R02           | core `schema`（全参照列）・`edits` の addresses、embed の priorities、上の N08 の試験                                                                                                                             | PASS                                         |
| R03           | core `analysis`「has every state」「counts both sides」、embed の matrix                                                                                                                                          | PASS                                         |
| R04           | core `analysis`（対象0・全除外・クロスの有効0・極端値）。対象0・全欠損・全除外・極端値・クロスの有効0の行を、画面・集計CSV・固定参照の図で比べる（playground「screen, CSV, picture and finding agree」）          | PASS                                         |
| R05           | core `schema`・`edits`・`builders`。上限値と1つ超えた値、文字の途中で切れた引用                                                                                                                                   | PASS                                         |
| R06           | 準備後の Undo・提案の採用・復元の後の確定を拒否（embed「a prepared edit does not survive」2件、playground「a prepared CSV is refused」。Playground の復元では preview が閉じ、確定する対象が残らない）、entrances | PASS                                         |
| R07           | embed の versions・failed save、playground の V1/V2・failed local save                                                                                                                                            | PASS                                         |
| R08・R26      | entrances 17件、embed・playground の import                                                                                                                                                                       | PASS                                         |
| R09           | embed・playground の read-only、entrances                                                                                                                                                                         | PASS                                         |
| R10           | `kind.test.ts`（観察の書き換え、`confirmed`・`sameMeaning`・`anchor` を put で書く提案の拒否、統合になる付け替えの差分の「要再確認」）、embed・playground の proposal                                             | PASS                                         |
| R11           | core `csv`、embed の CSV・「an exported CSV comes back」（「このEditorが出力したCSV」のオンとオフ）、外部 reader                                                                                                  | PASS                                         |
| R12           | `reference-adapters` の research（重複のある集計、101行、31列の拒否を含む）、playground の Document への挿入・2 MiB 超の拒否・権限を失った図の非表示                                                              | PASS                                         |
| R13・R14      | embed、playground mobile                                                                                                                                                                                          | PASS                                         |
| R15           | 合成 composition は PASS                                                                                                                                                                                          | OS の IME は NOT RUN（C01）                  |
| R16・R17      | embed の stored text、playground の非対応の入口                                                                                                                                                                   | PASS                                         |
| R18・R19      | 実行記録、本書と利用者向け文書                                                                                                                                                                                    | PASS                                         |
| R21           | core `schema`・`edits`・`builders`、`kind.test.ts`（0問の確定版・記録の分岐・2つ目の先頭の拒否、`null` での確認の取り消し）、embed の questionnaire・interview                                                    | PASS                                         |
| R22           | core `edits`（クロス集計の行の順、同じ人の同じ引用文を反対側に足した場合を含む）、embed の affinity map・interview・「rebinding into evidence that exists」                                                       | PASS                                         |
| R23・R24・R25 | core、embed の journey・persona・priorities                                                                                                                                                                       | PASS                                         |
| R27           | playground「screen, CSV, picture and finding agree」が、8つの条件で画面・集計CSV・固定参照の図・`findingBasis` を1つの試験で比べる                                                                                | PASS                                         |
| R28           | 規則は `research-core` だけにあり、Surface・Host・参照・CSV はその結果を使う                                                                                                                                      | [実装レビュー記録](implementation-review.md) |

## 重要scenarioの具体的な結果

- 作成から再読込: インタビューの発言から根拠を作り、テーマ・マトリクス・発見・ジャーニー・ペルソナ・施策へつなぎ、保存と再読込の後に施策から元の発言まで戻れた。
- 版: V1 保存、根拠の付け替えとテーマの統合、V2 保存、再読込、Undo/Redo、V1 の復元で、各版の内容が保たれた。
- 拒否: 読み取り専用、古い preview、壊れた native file、1件でも誤りのある CSV は理由を示して拒否し、内容・履歴・選択が変わらなかった。
- 保存の失敗: 編集は残り、未保存と表示し、再試行で保存できた。遅れて届いた保存結果は新しい編集を上書きしなかった。
- 入力: 2つの欄が入力中のまま保存しても、両方が1編集で残る。片方が拒否なら、どちらも確定せず、入力は欄に残る。
- 画面: 実装者の確認中に見つけて直した不具合は3つ。タッチの選択ハンドルで選んだ範囲が根拠の入力に反映されない、原文へ戻った時に発言ではなく一覧へ focus する、ビューを切り替えると前のスクロール位置が残る。どれも再現する試験を追加した。

### CSV と外部 reader

式に見える文字列（`=1+1`、`+営業`、改行を含む `=HYPERLINK(...)`、`@SUM(A1)`、`-2+3 "引用"`）を入れた4つの CSV を、この repository の外の reader で開く。作成と確認は次で再現できる。

```sh
D=$(mktemp -d)
npx esbuild tests/fixtures/research/external-csv.ts --bundle --platform=node --format=esm --outfile=$D/make.mjs
node $D/make.mjs $D
python3 tests/fixtures/research/external-csv.py $D
```

| CSV    | Python `csv`（strict） | LibreOffice Calc             |
| ------ | ---------------------- | ---------------------------- |
| 参加者 | 14行・4列              | 式 0件。`'` 付きの文字のまま |
| 回答   | 73行・7列              | 同上                         |
| 集計   | 10行・6列              | 同上                         |
| 施策   | 5行・13列              | 同上                         |

| 扱い       | 内容                                                                                                                            |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------- |
| 保持       | 参加者と属性、回答票とそのID、欠損の理由、除外と理由、回答のない回答票                                                          |
| 失われる   | 質問票・根拠・テーマなど CSV に列がないもの（全部を残すには native JSON）。集計と施策の CSV は出力専用                          |
| 拒否       | 知らない列・ID、型や選択肢の不一致、重複、上限超過。1行でも誤りがあれば何も取り込まない                                         |
| 式の無害化 | 先頭に `'` を付ける。取り込みで「このEditorが出力したCSV」を選んだ時だけ戻す。選ばなければ `'` 付きの文字として別の回答票になる |

## 性能の測定値

参考値であり、合否の判定ではない。正式な性能受け入れは OEP 全体で保留中。Node（4 core の container）で core の関数だけを測った。画面の描画は含まない。単位は ms、中央値/p95。

| 規模                                                          | JSON     | 検証（K1） | 編集1回の適用 | 集計    | マトリクス | CSVの取り込み準備 |
| ------------------------------------------------------------- | -------- | ---------- | ------------- | ------- | ---------- | ----------------- |
| 回答票1,000×20問・根拠5,000・テーマ30（設計 §9 の目安の規模） | 2.38 MB  | 119/123    | 75/96         | 0.5/1.1 | 26/45      | 167/217           |
| 回答票4,800×38問・根拠20,000                                  | 14.33 MB | 681/768    | 536/555       | 3.1/6.5 | 199/248    | 1,693/1,778       |

編集1回は準備（175/207 と 1,185/1,337）・適用・表示の計算の合計で、上の規模では約370 ms、下では約2秒かかる。設計 §9 の仮の目安（p95 100 ms）を超える。毎回全体を検証する設計（§7）によるもので、キャッシュは設けていない。上の規模は固定参照の上限 2 MiB も超える。

## 未解決事項と証拠の限界

| 項目                       | 影響                                                                                                              | 扱い                                          |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| OS の日本語IME（C01・R15） | 合成 event は通るが、実際の変換候補や確定の動きは未確認                                                           | Windows の Microsoft IME で確認し、本書に記録 |
| 大きな調査の編集時間       | 上の測定値                                                                                                        | 正式な性能受け入れは保留のまま                |
| 同じ調査を複数タブで編集   | 後の保存が前の保存を上書きしうる（通常Playgroundの既存の制限）                                                    | 利用ガイドに記載                              |
| main で既に失敗する試験    | CAD kernel の取得1件、E2E の選択範囲3件、canvas-ui の文言1件（tooling）、business-process の snapshot 1件（unit） | 今回の変更と無関係。直していない              |

- 試験の途中の失敗は、上の不具合3つと、試験側の誤った期待（文言・順序）だった。条件を緩めて通したものはない。レビューで見つかった不具合は[実装レビュー記録](implementation-review.md)にある。
- 画面の画像・log・build は Git に入れない。8ビューの実画面は実装PRに添付する。再現は上の command による。

## 受け入れ判断

- 今回の判定: 未受け入れ。C01 が NOT RUN のため。
- 残る確認: OS の日本語IME、独立レビュー、所有者の判断。
