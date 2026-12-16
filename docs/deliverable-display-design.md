# 成果物の共通表示（設計）

状態：D1・D2・D3 実装済み（`display` の型・`summarizeChange`・`formatChangeSummary`・適合試験と、全 31 種類の単位を載せた[種類ごとの一覧](deliverable-display-support.md)、`renderPreview`・SVG の無害化と[種類ごとのプレビュー](deliverable-display-preview.md)）、外部 Editor の隔離（下の「外部 Editor のプレビューの隔離」）と `display@0-draft` アドオン）。D4 以降は Host 側。対象は、Host が成果物を「カード」として人に見せるときに必要な、種類・変更要約・プレビュー・開く先の共通の宣言と関数です。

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

| 項目       | 中身                                                                                                                          | 無いとき                                        |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `family`   | 大きな分類：document・slide・sheet・diagram・whiteboard・design・cad・bim・video・map・code・data・other                      | `other`                                         |
| `iconName` | 共通のアイコン名（OEP が名前の一覧を決め、Host が自分の絵に対応させる）                                                       | `family` の既定                                 |
| `units`    | 変更を数える単位：要素の見分け方（差分の場所や要素の型）と呼び名（ja/en。例：段落・枚・行・部材・カット）                     | 「要素」で数える                                |
| `preview`  | プレビューの能力：`outline`（数行の要点）／`image`（SVG）／`none`、作り方（`outline`・`image`）と読む外部ファイル（`inputs`） | 単位に集まりがあれば `outline`、無ければ `none` |

宣言には契約の版（`display` contract version）を付け、O1 の `operationsContract` と同じく Host が記録できるようにします。

## 2. 変更要約 `summarizeChange(kind, before, after)`

- 種類の差分（`operations.review`、無ければ構造差分）を 1 回だけ計算し、`units` で数えて返します（`ChangeSummary`）：

  | 欄            | 中身                                                                                                        |
  | ------------- | ----------------------------------------------------------------------------------------------------------- |
  | `contract`    | 表示の契約の版（`deliverable-display@1`）                                                                   |
  | `kind`        | 種類の名前                                                                                                  |
  | `basis`       | 数えた元の差分の名前：種類の差分ならその `domain`（例：`document`・`data`）、共通の構造差分なら `structure` |
  | `units`       | 単位ごとの `{ unit, label, added, changed, removed, labels[] }`（変化のあった単位だけ、宣言の順）           |
  | `reordered`   | 並びが変わったか（どの単位にも数えない）                                                                    |
  | `viewChanged` | 表示の設定（差分の `view`）が変わったか                                                                     |
  | `unlisted`    | 生の場所でしか示せない変化（差分の `fallback`）の数                                                         |
  | `changes`     | 差分が返した変化の数                                                                                        |

- 計算済みの差分を数える `summarizeDiff(kind, basis, diff, contents)`（`summarizeChanges` は変化の配列だけを数える）も公開します。
- 要素は「それを持つ集まりの場所＋ID」で見分けます。親の違う集まりに同じ ID の要素があっても別の要素として数え、同じ要素への複数の変化は 1 つにまとめます。種類の差分（`unitOf`）は、1 つの ID が中身全体で 1 つの要素を指すことを約束します。
- 文は `formatChangeSummary(summary, locale)` が作ります（例：「3段落を追加・2段落を修正」）。
- 数は差分そのものから数えるので、要約と詳しい差分は食い違いません（適合試験で確かめます）。
- 差分が要素の変更とは別に返す「表示の設定の変更」（`view`）と「生の場所でしか示せない変更」（`fallback`）も要約に残します（`viewChanged`・`unlisted`。文は「表示の設定を変更」「ほかにN件の変更」）。変更があるのに「変更なし」と出ることはありません。
- 単位の場所 `at` は配列（既定は `id`、`memberKey` で別の欄）と、要素 ID を鍵にした object の両方を数えます。集まりごと追加・削除された場合は中の要素をそれぞれ追加・削除として数えます。種類の差分が要素 ID だけを返す場合は、その ID を持つ集まりの単位で数えます。
- Host が独自の数え方（業務上の項目など）で利用者に見せる場合も、この要約は根拠として別に保持できます。どちらかからもう一方を推し量ることはしません。

## 3. プレビュー `renderPreview(kind, content, options)`

- DOM を使わない関数で、`{ status: 'ready', format, body, contentHash, inputs }` か `{ status: 'unsupported' | 'failed', reason }` を返します。例外で止めません。中身が `validate` を通らない、宣言した入力が渡されない、種類の関数が例外を投げる・形の違う値を返す・上限を超える・危険な SVG を返す、のどれも `failed` です。
- 形式は `outline`（数行の要点）と `svg`（画像）です。`outline` は種類が `preview.outline` を宣言しなければ、集まり（`at`）を持つ単位ごとの「明細 3件：A、B、C ほか」を既定で作ります。集まりの無い種類と `preview: { capability: 'none' }` の種類は `unsupported` です。`svg` は `capability: 'image'` と `preview.image` を宣言した種類だけが作ります。
- `contentHash` は渡された中身の正規化 SHA-256（`contentHash`）、`inputs` は読んだ外部ファイルの名前・版・ハッシュです。種類は読む外部ファイルを `preview.inputs` に名前で宣言し、Host が渡したもののうち宣言したものだけが種類に届きます。Host は `previewMatches` で表示対象の版の中身のハッシュと入力の版・ハッシュに照らし、違えば出しません。
- 上限 `PREVIEW_LIMITS`（要点 12 行・1 行 120 文字・SVG 256 KiB・要素 10,000・入れ子 64・2 秒）は OEP が決め、Host は `limits` で厳しくだけできます（緩める値は無視）。時間は同じプロセスでは呼び出しの後で測るので、信頼しないコードを止めるのは下の隔離環境です。
- SVG はすべて `sanitizeSvg` を通します。許可した図形・グラデーション・文字の要素と表示の属性だけを残して書き直し、スクリプト・イベント属性・`style`・`foreignObject`・`image`・リンク・アニメーション・SVG の外を指す `href` と `url()`・コメントを落とします。文書型宣言（実体の展開）、SVG でない根、壊れた XML、要素数と入れ子の上限超えは `failed` です。
- 描画にカーネルなどが要る種類は、Host が部品を渡す（既存の `hostInputs`）か、当面 `outline` だけにします。

### 外部 Editor のプレビューの隔離

外部の開発者が足す Editor のコードは、信頼できないコードとして扱います。隔離の対象はプレビューの生成だけでなく、外部 Editor が渡す変更要約と差分の計算（`review`）も含みます。内蔵の種類は同じ確かめ（結果の形・上限・SVG の無害化・版の照合）を通りますが、リポジトリで審査されたコードなので同じプロセスで動かします。別プロセスにするだけでは足りず、下の制限が実際に効いていることを試験で確かめます。

| 保証                                       | 方法                                                                                                                  |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| Host の秘密情報や他の成果物に触れない      | 別プロセスの隔離環境で動かし、渡すのは対象の中身と宣言した入力だけ。ネットワーク・環境変数・Host のファイルは見せない |
| 実行時間・メモリ・出力の大きさに上限がある | OEP が既定の上限を決め、Host はそれより緩めない。超えたら `failed`                                                    |
| SVG などの危険な記述を無害化する           | 出力は共通の無害化（スクリプト・外部参照・イベント属性・埋め込み HTML を落とす）を通す。画像は形式と大きさを確かめる  |
| プレビューの取得にも成果物と同じ権限を使う | プレビューは成果物の版に属するデータとして扱い、Host は成果物の読み取りと同じ権限の確認を通す                         |
| 異常終了しても Host 本体に影響しない       | 隔離環境が落ちても `failed` として返すだけにする                                                                      |

実装（D3b、`@editor-platform/artifact-kinds/isolated`。子プロセスを使うので Node 専用）：

- 外部 Editor の表示のモジュール（`review(before, after)`・`outline(content, locale)`・`image(content, inputs)` を export する ES モジュール）は、子プロセスの中の WASM の JavaScript 実行環境（QuickJS、共有編集の codec と同じ）で、呼び出しごとに空の実行環境を作って動かします。渡すのは JSON で写した中身と宣言した入力だけで、`process`・`fetch`・`require`・ファイル・他の import・`Function`・`Math.random` はありません。子プロセスには Host の環境変数を渡しません。
- 上限 `DISPLAY_ISOLATION_LIMITS`：メモリ 16 MiB、CPU 2 秒（実行環境の中で止める）、経過時間 10 秒（子プロセスを止める）、入力 4 MiB、出力 1 MB、モジュール 1 MiB、待ち 64 件。Host は厳しくだけできます。結果は `time-limit`・`memory-limit`・`output-too-large`・`threw`・`invalid-output`・`crashed`・`busy` の値で返り、Host は動き続けます。
- 変更要約は、モジュールの `review` が返した差分の形（変更の種類・ID と名前の長さ・件数 10,000 まで）を OEP が確かめ、OEP が数えます。モジュールが数を直接返すことはできないので、要約と差分が食い違いません。`review` の無いモジュールは OEP の共通の構造差分で数えます。
- 外部 Editor の宣言（分類・単位・プレビューの能力と入力）はデータだけで、関数を含められません。

## 4. 開く先 `OpenTarget`

`{ kind, artifact, version, focus?: elementIds }`。Host は必ずその版を開き（最新でなければ読むだけ）、`focus` があれば変わった要素に寄せます。版の取り出し方と画面の道筋は Host が決めます。

## 5. 目録と外部 Editor

- 目録に種類ごとの `display`（分類・単位・プレビューの能力・適合試験の結果）を足します。
- 外部 Editor は `display@0-draft` アドオンで同じ宣言を渡します。宣言はデータだけ（`family`・`iconName`・`units`・`preview: { capability, inputs }`）で、任意の表示モジュール `module: { entry, sha256, exports }` は `review`・`outline`・`image` を export する ES モジュールです。モジュールはパッケージの固定（pin）と自身のハッシュの両方で確かめ、隔離環境でだけ動かします（`externalKindDisplay`）。要約は OEP がモジュールの差分から数えます。宣言の無い外部 Editor も、構造差分と基本情報（名前・分類 other）で表示できます。
- 実例：`extension-sample` のタスク一覧（`example.tasks`、`@editor-platform/extension-sample/display-sample`）。Host はこの種類のためのコードを書かずに、パッケージだけからプレビュー（SVG・要点）と要約（「1タスクを追加・1タスクを修正」）を出します（[プレビューの一覧](deliverable-display-preview.md)の外部 Editor の行）。

## Host 側の約束（参考）

OEP の範囲外ですが、共通表示を正しく使うために Host が守ることです。

- 表示の記録は、成果物 ID・変更前の版とハッシュ・変更後の版とハッシュ・OEP の版・`display` 契約の版・プレビューが読んだ外部ファイルの版を組で持つ。
- どの版を見せるかは画面ごとに Host が決める（過去の作業結果はその時点の版、承認の画面はいまの承認対象の版など）。カードの部品は渡された記録を描くだけ。
- 業務状態（検証・承認など）は、表示の記録と同じ版に結び付いたものだけを出す。

## 必須条件と適合試験

| 条件                                               | 試験                                                                                                                                                                                                                                                                                                                                                                                                                             |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| プレビューが無くても構造差分と基本情報で表示できる | `preview: none` の種類と `display` の無い種類で、名前・分類・要約が出る                                                                                                                                                                                                                                                                                                                                                          |
| プレビューの失敗が値で返り、呼び出し側を止めない   | わざと失敗・時間切れ・メモリ超過・異常終了する種類で `failed` が返る                                                                                                                                                                                                                                                                                                                                                             |
| 単位ごとに追加・修正・削除を正しく数える           | 各単位で、要素を 1 つ足す・1 つの欄を変える・1 つ消す中身を作り、それぞれその単位の「1 つ追加」「1 つ修正」「1 つ削除」だけになり、ほかの単位に追加・削除が出ないことを確かめる（その要素の中の集まりは一緒に動いてよい）。作った中身は種類の `validate` を通るものだけを使い、通るものを作れない検査や見本に要素が無い単位は `NOT RUN` とする（通過とは数えない）。種類は `sampleMember` で妥当な新しい要素の作り方を宣言できる |
| 要約とプレビューが渡した中身と一致する             | `contentHash`・`inputs` の照合、要約の数と詳しい差分の数の一致、同じ入力で同じ結果                                                                                                                                                                                                                                                                                                                                               |
| 外部 Editor を隔離する                             | プレビュー・変更要約・差分の各関数で、秘密・他の中身・ネットワーク・Host のファイルに触れようとする、上限を超える、危険な SVG を返す試験用 Editor を動かし、どれも実際に拒まれて Host が動き続けることを確かめる                                                                                                                                                                                                                 |
| 既存の全種類と外部 Editor で同じ試験を通す         | 目録の 31 種類、`extension-sample`、実在の外部 Editor                                                                                                                                                                                                                                                                                                                                                                            |

結果は目録に載せ、`FAIL`・`NOT RUN` も残します（[Editor の受け入れ](editor-acceptance.md)と同じ扱い）。

## 既存の種類の互換性

名前が同じでも、Host がいま扱っている形と OEP の種類の形が同じとは限りません。共通表示に切り替える前に、種類ごとにデータ形式（`validate` が受ける中身）と操作契約（宣言・`content.patch` の書ける場所・差分）が Host の扱いと互換であることを確かめます。Host だけが持つ表示（OEP に種類の無いもの）を共通表示に寄せる場合も、Editor を開く機能と差分を確かめる能力は保ちます。

## 段階

1. D0：この設計。
2. D1：`display` の型と契約の版、`summarizeChange`・`formatChangeSummary`、構造差分の既定の数え方、適合試験の規則、目録の欄。事務系の種類（document・slide・data・whiteboard・mindmap・structured-graph・schedule）の単位。
3. D2：残り 24 種類（技術系・業務系・design・review・file・workflow-definition）の単位、単位ごとの追加・削除の試験、`view`・`fallback` の変更の要約。
4. D3：3 つの PR に分けます。
   - D3a：`renderPreview`・既定の要点・上限・SVG の無害化・入力の版の宣言と `previewMatches`、全種類のプレビューの適合試験（[一覧](deliverable-display-preview.md)）。
   - D3b：外部 Editor の `summarize`・差分・`renderPreview` を隔離環境（既存の共有編集の codec と同じ、別プロセスの QuickJS）で動かし、上限と拒否を試験で確かめる。
   - D3c：`display@0-draft` アドオン（宣言の形の確かめ、表示モジュールのハッシュの固定）と `extension-sample` の実例。

video の種類の登録はこの設計の完成条件に含めず、別に進めます。

## 未決事項

- `iconName` の一覧の初版（`family` ごとに 1 つから始めるか）。
