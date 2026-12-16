# 成果物の共通表示（設計）

状態：提案（未実装）。対象は、Host が成果物を「カード」として人に見せるときに必要な、種類・変更要約・プレビュー・開く先の共通の宣言と関数です。

Host は Editor ごとの表示処理を持たず、OEP の宣言だけを読んで、どの種類の成果物も同じ形で見せられるようにします。新しい Editor は OEP に登録するだけで、Host のコードを変えずにカードに出ます。

## 責任の分け方

| 何                                   | 持ち主                         |
| ------------------------------------ | ------------------------------ |
| 種類・名前・アイコン                 | OEP（種類の定義）              |
| 構造差分と変更要約                   | OEP                            |
| プレビューの生成と能力の宣言         | OEP                            |
| Editor の起動と対象の版              | OEP の約束に沿って Host が開く |
| カードの見た目                       | Host                           |
| 検証・承認・権限・工程などの業務状態 | Host                           |

OEP には承認・工程・業務の状態の言葉を入れません。どの Host でも使える「成果物を人に見せるための宣言」に留めます（[AGENTS.md](../AGENTS.md)：Host workflows は Host に置く）。

## 既存の土台

- 種類の定義 `KindDefinition`（[種類の登録](kind-registry-design.md)）：`kind`・`label`・`icon`・`description`。
- 人が見る差分 `ProposalDiffAdapter`：種類ごとの差分、無い種類は K4 の構造差分 `structuralDiff`（[全Editorに共通の操作の約束](agent-operations-design.md)）。
- 共通宣言の目録 `docs/agent-operations-catalog.json`（O5a）。
- 外部 Editor の能力宣言 `ExtensionManifest.addons`。

足りないのは「人向けの変更要約」と「プレビュー」です。`icon` は 1 文字の記号で、Host の画面部品の名前としては使えません。

## 1. 表示の宣言 `display`

`KindDefinition` に任意の `display` を足します。

| 項目       | 中身                                                                                                                 | 無いとき         |
| ---------- | -------------------------------------------------------------------------------------------------------------------- | ---------------- |
| `family`   | 大きな分類：document・slide・sheet・diagram・whiteboard・design・cad・bim・video・map・code・data・other             | `other`          |
| `iconName` | 共通のアイコン名（OEP が名前の一覧を決め、Host が自分の絵に対応させる）                                              | `family` の既定  |
| `units`    | 変更を数える単位：要素の見分け方（差分の場所や要素の型）と呼び名（ja/en。例：段落・枚・行・部材・カット）            | 「要素」で数える |
| `preview`  | プレビューの能力：`outline`（数行の要点）／`image`（SVG または PNG）／`none`。読む外部ファイルがあればその宣言も持つ | `none`           |

宣言には契約の版（`display` contract version）を付け、O1 の `operationsContract` と同じく Host が記録できるようにします。

## 2. 変更要約 `summarizeChange(kind, before, after)`

- 種類の差分（`operations.review`、無ければ構造差分）を 1 回だけ計算し、`units` で数えて返します：`{ units: [{ unit, added, changed, removed, labels[] }], total, basis: 'domain' | 'structure' }`。
- 文は `formatChangeSummary(summary, locale)` が作ります（例：「3段落を追加・2段落を修正」）。
- 数は差分そのものから数えるので、要約と詳しい差分は食い違いません（適合試験で確かめます）。
- Host が独自の数え方（業務上の項目など）で利用者に見せる場合も、この要約は根拠として別に保持できます。どちらかからもう一方を推し量ることはしません。

## 3. プレビュー `renderPreview(kind, content, options)`

- DOM を使わない関数で、`{ status: 'ready', format, body, contentHash, inputs }` か `{ status: 'unsupported' | 'failed', reason }` を返します。例外で止めません。
- `contentHash` は渡された中身の正規化 SHA-256、`inputs` は読んだ外部ファイルの版とハッシュです。Host はこれを表示対象の版と照らし、違えば出しません。
- 描画にカーネルなどが要る種類は、Host が部品を渡す（既存の `hostInputs`）か、当面 `none` にします。

### 外部 Editor のプレビューの隔離

外部の開発者が足す Editor のプレビュー関数は、信頼できないコードとして扱います。内蔵の種類も同じ経路で動かします。

| 保証                                       | 方法                                                                                                                  |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| Host の秘密情報や他の成果物に触れない      | 別プロセスの隔離環境で動かし、渡すのは対象の中身と宣言した入力だけ。ネットワーク・環境変数・Host のファイルは見せない |
| 実行時間・メモリ・出力の大きさに上限がある | OEP が既定の上限を決め、Host はそれより緩めない。超えたら `failed`                                                    |
| SVG などの危険な記述を無害化する           | 出力は共通の無害化（スクリプト・外部参照・イベント属性・埋め込み HTML を落とす）を通す。画像は形式と大きさを確かめる  |
| プレビューの取得にも成果物と同じ権限を使う | プレビューは成果物の版に属するデータとして扱い、Host は成果物の読み取りと同じ権限の確認を通す                         |
| 異常終了しても Host 本体に影響しない       | 隔離環境が落ちても `failed` として返すだけにする                                                                      |

## 4. 開く先 `OpenTarget`

`{ kind, artifact, version, focus?: elementIds }`。Host は必ずその版を開き（最新でなければ読むだけ）、`focus` があれば変わった要素に寄せます。版の取り出し方と画面の道筋は Host が決めます。

## 5. 目録と外部 Editor

- 目録に種類ごとの `display`（分類・単位・プレビューの能力・適合試験の結果）を足します。
- 外部 Editor は `display@0-draft` アドオンで同じ宣言と `summarize`・`renderPreview` を渡します。宣言の無い外部 Editor も、構造差分と基本情報（名前・分類 other）で表示できます。

## Host 側の約束（参考）

OEP の範囲外ですが、共通表示を正しく使うために Host が守ることです。

- 表示の記録は、成果物 ID・変更前の版とハッシュ・変更後の版とハッシュ・OEP の版・`display` 契約の版・プレビューが読んだ外部ファイルの版を組で持つ。
- どの版を見せるかは画面ごとに Host が決める（過去の作業結果はその時点の版、承認の画面はいまの承認対象の版など）。カードの部品は渡された記録を描くだけ。
- 業務状態（検証・承認など）は、表示の記録と同じ版に結び付いたものだけを出す。

## 必須条件と適合試験

| 条件                                               | 試験                                                                                       |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| プレビューが無くても構造差分と基本情報で表示できる | `preview: none` の種類と `display` の無い種類で、名前・分類・要約が出る                    |
| プレビューの失敗が値で返り、呼び出し側を止めない   | わざと失敗・時間切れ・メモリ超過・異常終了する種類で `failed` が返る                       |
| 要約とプレビューが渡した中身と一致する             | `contentHash`・`inputs` の照合、要約の数と詳しい差分の数の一致、同じ入力で同じ結果         |
| 外部 Editor を隔離する                             | 秘密・他の中身・ネットワークに触れようとする、上限を超える、危険な SVG を返す試験用 Editor |
| 既存の全種類と外部 Editor で同じ試験を通す         | 目録の 31 種類、`extension-sample`、実在の外部 Editor                                      |

結果は目録に載せ、`FAIL`・`NOT RUN` も残します（[Editor の受け入れ](editor-acceptance.md)と同じ扱い）。

## 段階

1. D0：この設計。
2. D1：`display` の型と契約の版、`summarizeChange`・`formatChangeSummary`、構造差分の既定の数え方、適合試験の規則、目録の欄。事務系の種類（document・slide・data・whiteboard・mindmap・structured-graph・schedule）の単位。
3. D2：技術系の種類（cad・bim・drawing・pcb・schematic・construction・animation など）の単位。
4. D3：`renderPreview`、隔離の環境と上限、無害化、入力の版の宣言、`display@0-draft` と `extension-sample` の実例。

video の種類の登録はこの設計の完成条件に含めず、別に進めます。

## 未決事項

- `iconName` の一覧の初版（`family` ごとに 1 つから始めるか）。
- 隔離環境の実装（Node の別プロセス＋OS の隔離か、Wasm の実行環境か）と既定の上限の値。
