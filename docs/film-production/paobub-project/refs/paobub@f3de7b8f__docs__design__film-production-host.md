# 設計メモ：短編映画をネイティブの映像・音・Animation で作り、応募するための Host 統合（#1027 H0）

2026-12-05。**案（改訂 1：Ryo のレビュー 2026-12-05 を反映）**。実装は含まない。親は [tokiwa-ecosystem #15](https://github.com/ryo0221/tokiwa-ecosystem/issues/15)（経路B：OEP の native Video を正式に受け入れ、PaoBub 上で短編を作って応募する。外部 FFmpeg の暫定経路Aは採らない）。

3リポジトリの共通契約（安定ID・時間・固定版参照・素材・出力・証拠）は [tokiwa-ecosystem 判断記録 0003](https://github.com/ryo0221/tokiwa-ecosystem/blob/3811a4f07bfde62cebb141c2e46580b5d85559c9/docs/decisions/0003-film-production-contract.md)（提案、`3811a4f`）、工程は [OWD fiction-film の設計](https://github.com/ryo0221/open-workflow-definitions/blob/bbe80fc/docs/fiction-film-design.md)（#44、`bbe80fc`）、Editor は [OEP B0 設計](https://github.com/ryo0221/open-editor-platform/blob/bcb45dd/docs/film-production/README.md)（#156、`bcb45dd`）。この文書は PaoBub の Host が持つ部分だけを扱う。

読んだ版：paobub dev `caac962`（vendor の OEP は `35f9b245`）、OEP main `fd64874d`、OWD main `a0ec3911`。

## 1. 原則

- **新しいワークフローエンジンを作らない。** ショットごとの並行制作は既存の per の作業単位（[parallel-work-units](parallel-work-units.md)）、受入は既存の単位ごとの受入、承認は既存の承認の規則（[approval-policy-layers](approval-policy-layers.md)・[thread-first-decisions](thread-first-decisions.md)）、変更の伝搬は既存の引用と要確認に乗せる。
- **1人でも使える。** 監督・作画・音の担当が同じ人でも、工程の人の確認は同じ形で残る。担当者の確認・採否は Thread の中で行い、重要な判断と全体の観測だけを Control/Decision に出す。
- **人の承認を AI で代替しない。** AI は構造・技術の検査と提案まで。芸術の判断・採否・応募・公開は人。
- **照合できないものは通さない（fail closed）。** 版・hash・権限・素材の欠落・中断・再送・失効のどれでも、受入と出力を止める。過去の固定版は残す。
- **OEP で正式に受け入れていない能力を有効にしない。** Video の再生・出力は OEP の受入（A5・C3）の後に Host へつなぐ。

## 2. 今あるもの（重複して作らない）

| 仕組み | 場所 | 使い方 |
| --- | --- | --- |
| per の作業単位・単位ごとの受入・取り込みの列・持ち越し | `packages/framework/src/work-units.ts`（`reconcileUnits`：計画から外れた単位は `stopped: removed`。範囲の照合 `pathMatcher`・`carryDecision` は**ファイルのパス**で行う）、`apps/api/src/repo/work-units.ts`（`syncWorkUnits`・`startWorkUnit`・`unitAcceptBlock`・`markBaselineRecheck`・`upstreamOverlaps`） | shot-design・shot-production をショットごとの単位にする。定義側は `per: {item: "shot", from: "shot-list"}` |
| Runner の枠（`--slots`）と重い gate の列 | Runner 0.5.13〜（PW1） | 並行のショットの AI 作業と、重い出力の検証を分ける |
| 組込み Editor と共同編集 | `packages/framework/src/editors.ts`（`video` は OEP Video v3、`animation`・`character`・`design-pages`・`document`・`data` など）、[shared-native-editors](shared-native-editors.md) | Storyboard・台帳・Animation・Video を Thread で開く。新しく要るのは `audio` と、Video の v4（OEP の C1） |
| 動画・3D の素材の読み出し | `apps/api/src/repo/shared-native-media.ts` | 素材 ID・SHA-256・byteLength で、固定コミットのファイルか公開版の固定ペイロードから bytes を渡す。権限は読むたびに照合 |
| bytes の置き場 | `apps/api/src/blob-store.ts`（`putVerified`・`readVerified`・`sweepBlobs`、手元はデータのフォルダーの `blobs/`、クラウドは R2） | 照合と fail closed の規則だけ再利用。今の API は全量をメモリに読み書きする（`fileBlobStore.get` は `readFileSync`）ので、大きな原本には使わない（§4） |
| 固定引用・要確認・影響 | 引用の索引、`markBaselineRecheck`、[impact-assessment](impact-assessment.md) | 人物・舞台・ショットの変更を、引用した単位だけに伝える |
| 公開と納品 | [non-text-disclosure](non-text-disclosure.md)、[cross-project-references](cross-project-references.md) | 本編 → メーキングの別 Project の引用（公開を許された版だけ） |
| AI の範囲と作業役 | native-ai-policy、[role-models](role-models.md) | 生成 AI の利用を既存の作業役・provider・権限で行う |
| 創作の前例 | [story-workspace](story-workspace.md)（#11）、#19・#52・#53（closed） | 提案の採否・影響の追跡・単位の受入・AI の範囲・来歴の考え方を映画に広げる。旧 #11/#19 の実装は履歴として読み、再実装しない |

## 3. 定義と Editor の束ね（H1a）

定義の登録・仮の読み・Editor の正式な登録を分ける。

| 段 | 何をするか | 条件 |
| --- | --- | --- |
| 定義の登録 | OWD fiction-film@0.1.0（format 1 ＋ per）の**採用 commit** を、既存の定義の登録（工程定義 Editor・Project 作成・版管理）で取り込む | OWD W1〜W4 の受入。format 2 は #910 の後 |
| 仮の読み | まだ受け入れていない kind（`audio`、Video v4）の成果物は、読み取り専用で表示する（JSON の要約）。編集・受入・出力はできない | 何も有効にしない |
| Editor の正式な登録 | `EDITORS`・`sharedRepoDomains` に足し、vendor の OEP の版を上げる（別の PR） | OEP 側でその能力が受入済み（OEP の「登録の条件」）。能力ごとに有効にする |

成果物と Editor の対応（OWD の設計の版 `bbe80fc`。AS は定義の項目ではなく、§4 の Host の manifest の記録）：script → `document`、shot-list → `data`（OEP D1）、storyboard → `design-pages`（OEP D2 の後はその kind）、animatic → `video`（Animatic の使い方）、shot-design → `design-pages`・`animation`・`character`、take-media → `animation`・`video`、music・sound → `audio`（OEP B の登録の後）、picture-lock・final-edit → `video`、screening-record → `native-review`（時間アンカーは OEP D4 の後）。

## 4. 素材の置き場（H1c）

0003 の C4・C7 に従う。今の blob-store の API（全量の `Uint8Array`）は大きな原本に使わない。

### 4.1 bytes の置き場（ストリームと範囲読み）

- **入庫**：ストリームで受け、書きながら SHA-256 と長さを計算する。一時のファイルに書き、全体の hash と長さが宣言と合ってから、内容アドレスの場所へ rename して**変えないファイル**にする（読み取り専用にする）。合わなければ一時のファイルを消して断る。
- **読み出し**：範囲読み（HTTP Range と同じ形）。各読み出しを、入庫時の識別（SHA-256・長さ・inode と mtime の記録）・AS・権限・範囲・**貸し出し（実行 ID と期限）**に結ぶ。ファイルの識別が入庫時と違ったら閉じる。全体の再照合は、入庫時・変更の検知時・定期の点検で行う（読み出しのたびに全体を読まない）。
- **容量**：入庫の前に大きさを予約する。組織の**物理量**（同じ bytes は 1 回だけ数える）と Project の**論理量**（その Project が参照する素材の合計）を別に数え、どちらかを超える予約は断る。取消・失敗・期限切れの予約は解放する。
- **AS と bytes を分ける**：bytes は SHA-256 で一つ。AS（利用条件・由来・AI の関与・権限）は Project の manifest の行で、同じ bytes に別の AS があってよい。**別の Project に同じ bytes があることは、入庫の結果・エラー・時間で漏らさない**（入庫は常に全部を受け取り、照合の結果の違いを応答に出さない）。
- 置き場は手元の PaoBub のデータのフォルダー（P1）。blob-store の鍵の規則・照合・fail closed の考え方は合わせるが、API は別の module（`apps/api/src/repo/media-store.ts` など）にする。

### 4.2 Git の manifest（ショットごとの別ファイル）

- 単位の範囲（scope）は**ファイルのパス**で決まる（`pathMatcher`・`carryDecision`）。manifest の中の行を範囲にできないので、**ショットごとに別のファイル**にする：`…/shots/ST-012/take-record.json`・`…/shots/ST-012/assets.json` のように、ST の単位の範囲がそのショットのファイルだけになる形。
- Project 全体の素材の一覧（ledger）は、ショットごとの manifest からの**射影**（読み出しのときに組み立てる。Git に別に書かない）。どうしても一つのファイルが要るものは、単位の受入の後に直列で統合する。
- 共有の入力（人物のモデル・舞台・画作りの決まり）は `shared` の欄に書き、単位の着手と受入の前に、その固定版の pin が同じかを照合する（`upstreamOverlaps`・`markBaselineRecheck`）。

### 4.3 保存から受入までの不変条件（0003 の C7）

```
予約（実行 ID・保持の貸し出し・closure） → bytes の入庫と照合 → Git の候補の commit → DB の参照の確定（復旧つき） → 受入・公開
```

- 各段は実行 ID で記録し、再起動のときに途中の段から**やり直すか取り消す**（例：bytes は入ったが Git の commit が無い → 予約を解放して未受入にする）。部分的な成功を受入済みに見せない。
- 受入は**既存の受入（`accept.ts`）の上で行う**。素材の確定を受入の外で済ませる近道は作らない。受入の前の検査（manifest の hash と置き場の照合、closure の欠落）は既存の受入の前の検査の口に足す。`accept.ts` に手を入れる必要が出たら RF-006 と時期を合わせる（§12）。

### 4.4 保持と掃除

- 消さないもの：固定版・受入待ち・下書き（共有下書きを含む）・未採用の TK・履歴の pin（`pin/…`）・出力（EX）・**実行中の貸し出し**から参照される素材。
- 掃除は参照の closure を数え、**照合できないとき（DB と Git の参照の読み出しに失敗、manifest が読めない）は止まる**。削除の直前にもう一度参照を照合する（同じ鍵の入庫と競合しない：入庫の予約がある鍵は消さない）。
- 試験：同じ鍵の入庫と掃除の競合、掃除の途中の再起動、一部だけ消えた状態からの復旧、貸し出し中の素材が消えない。

### 4.5 負例の試験

巨大なファイル（上限を超える、予約を超えて送る）、途中で切れたアップロード、宣言と違う hash、変えないはずのファイルが外から変えられた、権限の無い人の範囲読み、期限切れの貸し出し、別 Project の同じ bytes を探る入庫。

## 5. ショット単位の並行制作（H1b）

- shot-list の ST ごとに、shot-design と shot-production の単位ができる（既存の `workPlanOf`）。同じ ST の shot-design の単位が取り込み済みになると shot-production の単位に着手できる（`perUpstream`）。
- 単位の範囲は、そのショットのファイル（§4.2）だけ。共有の素材は `shared` に書く。
- ST・TK・CL を区別する：ST の並べ替えは shot-list の新しい固定版で行い、単位の ID（`wu-…`）と ST の ID は変えない。TK は `TK-{ST}-{nn}` でショットの中で採番する。
- **ショットを使わないとき**（OWD の設計の「削る/省略」に合わせる）：
  - 削る：shot-list の新しい版から ST を外す。`reconcileUnits` で単位は `stopped: removed` になる。受入済みの単位の記録・pin・引用は消さない。
  - 省略を完了とする：その ST の単位で take-record に省略と理由を書き、人が受け入れる。
  - picture-lock（per の無い工程）は全単位の受入（または removed）と工程の pin を待つ。最後の単位を外したときの工程の完了は #826 の扱いを確かめてから使う。
- 試験（OWD W5b）：削る・省略・差し戻し・ST の追加を実 Host で行い、受入済みの記録が残ることを確かめる。

## 6. AI 生成と採否（H2a）

- 生成 AI は既存の作業役・provider・権限で使う。新しい実行の経路は作らない。
- 記録する欄：model・入力の固定版・prompt・利用条件・生成された実 bytes の SHA-256・採否・人の修正。生成の失敗・未採用の TK を採用済みにしない。未採用も残す。
- 素材を外部の AI に送る前に、送る許可（Project の設定）を照合する。
- **採否・受入・承認は人**。AI は候補と検査の結果を出すだけで、承認の操作をしない。

## 7. 変更の伝搬と編集の順（H2b）

- 人物・舞台・画作りの決まりを変えると、引用している ST の単位だけに要確認が付く（既存の `markBaselineRecheck` と引用の索引）。引用の無い単位を「影響なし」と言わない。
- 編集と音の順は OWD の設計と同じ：picture-lock（版・尺・ST の順を固定した候補）→ music・sound（その版に対して受入）→ mix → screening → delivery。picture-lock の新しい版ができたら、その版を引用していない MU・SE・mix に要確認を付け、受け入れ直すまで delivery を断る。
- 過去の固定版と過去の出力は残す。

## 8. native 出力の Host 統合（H3）

### 8.1 正式な出力の経路（P4）

| 案 | 内容 | 利点 | 欠点 |
| --- | --- | --- | --- |
| **A（推奨）** | 利用者の PC の Runner が、**固定した版のブラウザ**（利用者の PC に入っている Chrome。版と WebCodecs の能力を記録）を headless で起動し、固定した版の OEP の出力 bundle で書き出す | 環境を recipe に固定できる。画面を閉じても続く。取消・再送を実行 ID で扱える | Runner の道具を足す。ブラウザの版が上がったら能力を照合し直す |
| B | 画面の中のブラウザで書き出す | 作るものが少ない | 環境（拡張・タブの状態・版）を固定できない。タブを閉じると止まる |

- 始める前に**能力の照合**（`VideoEncoder.isConfigSupported`・`AudioEncoder.isConfigSupported` などの結果）を記録し、要る能力が無ければ出力を断る。Linux の Chromium は AAC を符号化できないので、応募形式（MP4）は OEP A6a の結果に従う。
- 能力の申告（`isConfigSupported`）や、別の環境での A6a の成功だけでは H3 を受け入れない。正式に使う Runner の headless の起動条件と OEP の bundle で、実際の出力 bytes を作り、C5 の独立した検証を通したものを H3 の受入の証拠にする。P4 の採用判断と、実機での成立の確認は別に扱う。
- **原本の読み方**：Runner とブラウザは原本のファイルを直接開かず、Host の範囲読み（§4.1）を実行 ID の貸し出しで読む。別の Runner・別のブラウザ・別の Host（将来のクラウド）でも同じ口になる。
- 実行の途中で**権限が切れたら止まる**（貸し出しの期限と、照合の時点：開始・非同期の取得の後・公開と受入の直前）。

### 8.2 記録（EX）と結びつけ

- 実行 ID に、対象の固定版（final-edit の版全体）・入力の closure・実行者・目的・宛先・recipe（ブラウザの版と能力・OEP の版・codec と設定）・出力の SHA-256・C5 の独立した検証の receipt を結ぶ。
- 取消・失敗・部分的な出力は未受入の receipt にし、部分的な bytes を置き場に stored にしない。同じ実行 ID の再送は同じ receipt を返す。
- 検証が通らない出力は受入・応募に使えない。応募先の規定（codec・字幕・尺・AI 利用の申告・公開制限）は Project の設定に固定し、出力と照合する。

## 9. 受入の段（H4）

各段は、下の能力が**受入済みの固定版（commit・pin）**であることを着手の条件にする。

| 段 | 内容 | 要る能力（受入済みの pin） | 確かめること |
| --- | --- | --- | --- |
| H4a | 10 秒・2 ショット（接続試験） | OWD W1〜W5a。OEP A1・A3・A4・A5・C1〜C3・D1〜D3・E1・B1・B2。PaoBub H1a〜H1c・H2a・H3 | 全工程の通過、per の単位 2 つ、素材の入庫と範囲読み、出力の実 bytes と独立した検証、旧版の保持、再起動 |
| H4b | 30 秒・4〜6 ショット（並行制作） | 上に加えて OWD W5b、OEP B3・D4・E2、PaoBub H2b | 設定変更・TK の差し替え・音楽の差し替え・差し戻し・picture-lock の作り直し・削る/省略・再起動・障害、2 主体、権限の失効、中断・再送、素材の欠落 |
| H4c | 2〜3 分・12〜24 ショット（本制作） | 上に加えて OEP A6b（応募形式）、応募規定の設定 | 実際の試写・監督の承認・応募規定・AI 利用・権利の確認。応募は人の承認の後 |

受賞は目標で、受入条件ではない。製品の受入と作品の評価を分ける。応募資格と公開時期は、対象のコンテストが決まったときに確かめる。

## 10. 別の Project

- 本編とメーキングは別の Project。メーキングは本編の公開を許された版だけを引用する（既存の別 Project の引用と公開の照合）。応募前に公開しない。
- **この基盤そのものの開発も PaoBub の Project で行う**（親Issueの最終目標）。推奨：OEP の Editor の開発は OWD editor-development@1.5.0、PaoBub の Host の開発は software-refactoring または software-product の定義で、それぞれ別 Project にする。開始は設計PRの採用の後。

## 11. 開発単位と依存

| 単位 | 内容 | 変更範囲 | 依存（受入済みの pin） | 受入 |
| --- | --- | --- | --- | --- |
| H0 | この設計 | `docs/design/film-production-host.md` | — | Ryo の判断 |
| H1a | 定義の登録・仮の読み・Editor の束ね | 定義の登録、`editors.ts`（能力ごと）、vendor の版上げ（別 PR） | OWD W1〜W4、Editor ごとに OEP の登録の条件 | 定義の取り込み、仮の読みで編集できない、登録した能力だけが有効 |
| H1b | ショットの per 単位・削る/省略 | 定義と既存の作業単位の設定（コードの変更は不足が見つかったときだけ） | H1a、OWD W5a | 単位 2 つが並行に受入できる、削る/省略で記録が残る（OWD W5b） |
| H1c | 素材の置き場（ストリーム・範囲読み・予約・保持・掃除）と manifest | 新しい module（`media-store.ts` など）、migration（末尾） | 0003 C4・C7、OEP E1 の契約 | §4 の不変条件と §4.5 の負例、dev の最新版の DB からの upgrade |
| H2a | 生成の来歴と採否 | 新しい module、既存の作業役 | H1c | 失敗・未採用が採用済みにならない |
| H2b | 変更の伝搬と編集の順 | 既存の引用・要確認（コードの変更は不足のときだけ） | H1b、OWD W3 | 影響が引用した単位に限られる、picture-lock の作り直しで delivery を断る |
| H3 | native 出力の Host 統合 | Runner の道具（headless の出力）、出力の記録（EX） | OEP A5・C3・E1（応募形式は A6b）、H1c | §8 |
| H4a〜c | 実制作 | Project（コードの変更なし） | §9 の表 | §9 |

並行にできるのは H1a の準備・H1c（OEP E1 の契約が決まった後）。H3 は OEP の受入の後。

## 12. 進行中のリファクタリング（#712）との競合

#712 の変更単位（RF-001〜RF-028、計画 `docs/change-plan.json`）と触る場所が重なる所：

| RF | 範囲 | この設計で重なる所 | 避け方 |
| --- | --- | --- | --- |
| RF-002 | DB の移行・復元 | H1c の migration | migration は配列の末尾に足す。dev を取り込んだときに番号が取られていたら末尾に移す。dev の最新版の DB からの upgrade 試験を付ける |
| RF-005 | 引用・固定引用の読み出し | H2b | 引用の読み出しのコードは変えない（既存の API を呼ぶだけ）。足りなければ RF-005 の後 |
| RF-006 | 承認・受入・pin・正本の同期 | H1c（§4.3 の受入の前の検査）・H3 | 受入の外で確定させる近道は作らない。受入の前の検査の口に足すだけで済まなければ、`accept.ts` の変更は RF-006 の受入・返送の後に、RF-006 の形に合わせて行う |
| RF-009 | 共有下書きの保存と購読 | H1c（`shared-native-media`、下書きの保持） | 素材の読み出しは新しい module に置き、`shared-native-media` からは呼び出すだけにする。RF-009 の受入の後に統合 |
| RF-011〜016 | Runner の通信・実行・隔離 | H3（headless の出力を Runner で行う） | Runner の protocol を変えない。出力は既存の道具の経路で行い、足りなければ RF-012・RF-016 の後 |
| RF-019 | Box の像の入力（定義・OWD・フォント） | H1a（OWD の版上げ） | Box の入力の宣言は RF-019 の形に合わせる。OWD の版上げは RF-019 と同じ PR にしない |
| RF-023 | 共同編集の Editor 上流入力 | H1a（vendor の版上げ） | 返送済み（dev）。vendor の版上げは RF-023 の宣言の形に従う |

原則：

- #712 全体の完了を一律に待たない。各単位の着手・統合の前に重なりを照合し、受入の経路・共有下書き・Runner などで重なる部分だけを該当する RF の受入・返送に合わせる。

- 映画の作業は**新しい module を足す**ことを先にし、RF が整理中のファイルの移動・分割はしない。重なる変更は RF の受入・返送の後に行う。
- **各単位の着手と統合の前に**、dev の commit・vendor の OEP の pin・OWD の pin・#712 の各 RF の返送の状況を照合し、この表を更新する。重なりが再び出たら止めて、どちらを先にするか Ryo に聞く。
- この表は**判断の根拠**（読んだ commit `caac962` 時点の計画）。実行したときの照合の結果（どの commit で何を確かめたか）は各単位の PR に**実行の証拠**として別に書く。

## 13. 判断（2026-12-05、Ryo：P1〜P4 は推奨案を採用）

採用の根拠：PR #1030 の再レビュー確定と、同日の Ryo の指示「選択肢はコメント案で進めて」。P4（案A）は設計方針としての採用で、実際の Runner・ブラウザ・codec での成立は H3 の受入で確かめる。以下は判断の候補と推奨の記録として残す。


0003 の Q1〜Q8 に加えて、PaoBub だけの判断：

- **P1：素材の置き場の最初の範囲**。推奨：手元の PaoBub（データのフォルダー）だけ。クラウドの R2 は別の判断。理由：追加のサーバーを必須にしない、PC で完結させる。
- **P2：基盤の開発を PaoBub で進める時期**。推奨：設計PRが採用されたら、OEP の A1・A6a・B1・C2 と E1 の素材 port の契約から PaoBub の Project で進める（定義は editor-development と software-refactoring）。PaoBub の H1c は、0003 の C4・C7 に加えて E1 の契約が決まった後に着手する。理由：親Issueの最終目標。最初の単位は小さく、既存の #712 の進め方（Runner の枠・単位ごとの受入）を使う。
- **P3：統合ブランチ**。推奨：`feature/film-production` に段 PR を集め、dev へは段ごとの受入 PR（Ryo の「マージして」）。
- **P4：正式な出力の経路**。推奨：§8.1 の案A（PC の Runner が固定した版のブラウザを headless で使う）。理由：recipe に環境を固定でき、取消・再送を実行 ID で扱える。OEP A6a の結果で、使える codec を確かめてから確定する。

## 改訂の記録

- 改訂 1（2026-12-05）：Ryo のレビュー（PR #1030）を反映。素材の保存から受入までの不変条件と保持・掃除（§4.3・§4.4）、大きな原本のストリームの置き場と範囲読み・予約・AS と bytes の分離（§4.1）、ショットごとの manifest ファイル（§4.2）、削る/省略（§5）、正式な出力の経路 P4（§8.1）、定義の登録・仮の読み・Editor の登録の分離（§3）、段ごとの要る能力（§9）、着手前の照合と判断の根拠/実行の証拠の分離（§12）。3repo の設計を commit で参照。
- 改訂 1 の追記（Ryo の再レビュー）：OWD の参照を `bbe80fc`（AS を Host の manifest の記録に、shot → dialogue）、0003 を `3811a4f`、OEP を `bcb45dd` に更新。§8.1 に H3 の受入は実際の出力 bytes と独立した検証で行うことを明記。
