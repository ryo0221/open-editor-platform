# 短編映画制作（Issue #156）B0 設計：既存資産の棚卸しと実装ストリーム

**状態：設計の提案。実装なし。** 親は [tokiwa-ecosystem #15](https://github.com/ryo0221/tokiwa-ecosystem/issues/15)（経路B）。
3リポジトリの共通契約（安定ID・時間・固定版参照・素材・出力・証拠）は
[tokiwa-ecosystem 判断記録 0003](https://github.com/ryo0221/tokiwa-ecosystem/blob/claude/project-thread-pqd525/docs/decisions/0003-film-production-contract.md)（提案）に置き、
この文書は OEP が持つ部分（Editor・domain・時間と出力の実装）だけを扱う。WebM/Opus 16 ケースの照合と再現は
[検証記録](../verification/issue-156/README.md)。

確認した版：OEP main `fd64874d`（2026-12-05）。旧 editor-platform（以下 旧EP）main `7ba87fbb` は履歴としてだけ読む。

## 1. 番号と結果の扱い

- 旧EP #75（Video）・#74（Animation）・#76（Extension）・#77（調整）と、その PR（#80・#81・#87・#93・#115・#168・#344・#471・#478・#495 など）は**旧EPの番号**。現行 OEP の同じ番号（#74〜#77 など）は別件で、変更しない。
- 旧EPの記録が引く commit（`5a32d355`・`ffc4e560`・`7cf47ab9` など）は現行 OEP の履歴に無い（OEP は snapshot の取り込みから始まる）。**旧EPの PASS を現行 OEP の PASS に転用しない**。使うときは現行の commit で再試験する。
- 旧EP #75 は 2026-10-25 に close されたが、Video の受入は完了していない（WebM/Opus は FAIL/BLOCKED のまま）。

## 2. 既存資産の棚卸し（OEP main `fd64874d`）

| 資産                         | 場所                                                                                           | 今の状態                                                                                                                                                                                 | 再利用の判断                                                                 |
| ---------------------------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Video Core（時間）           | `packages/video-core/src/time.ts`                                                              | 有理数の秒（BigInt で厳密、丸めず失敗）、`sampleIndex`・`frameTime`。単体試験あり                                                                                                        | **再利用**（時間の正本）                                                     |
| Video Core（model・command） | `video-core/src/{model,v1,v2,v3}`・`timeline-commands.ts`                                      | 未登録の prototype。v0〜v3（v3 は画像・字幕・Animation clip・dissolve）。insert・linked move/split/delete・trim・ripple。EditorSession の Undo                                           | **再利用**。v4 で ST/TK/AS の参照と Animation の固定版参照を足す（C1・C2）   |
| Video Core（PCM）            | `video-core/src/pcm/*`、`experiments/pcm-*`                                                    | mono 48k の render・mix・lease・owner。WASM の kernel は private build の実験                                                                                                            | **再利用**（Audio と mix の土台）。WASM の採用は別判断                       |
| Video Metadata               | `packages/video-metadata/src`（`.`・`./edit`・`./demo`・`./file-admission`）                   | metadata JSON の編集・保存だけ。再生・decode・波形・出力・portable media は無い（README）                                                                                                | 編集の土台に再利用                                                           |
| Host-media（MP4・AVC/AAC）   | `video-metadata/host-media/**`                                                                 | 旧EPの「既知の SDR の製品の流れ」の候補（MP4 → 編集 → portable 保存 → 再開 → AVC＋AAC の MP4）。旧EPで HOLD。AAC encoder の WASM が 17.25 MiB で 8 MiB の上限を超える（旧EP #75 の記録） | **参考にする**。現行 OEP で未再試験。AAC は WebCodecs の利用を先に評価（A6） |
| File-source・m2              | `host-media/file-source/**`・`host-media/m2/**`                                                | 実際の iPhone 原本での編集・portable の検証記録（旧EPの commit）、m2 の混合 PCM・出力の oracle                                                                                           | 契約と試験の考え方を再利用。結果は転用しない                                 |
| File-backed storage          | `video-metadata/file-backed-storage/**`                                                        | 未登録の Node の参照実装（原本をファイルで持つ portable 保存の案）                                                                                                                       | Host の素材 port（E1）の設計の参考。PaoBub が置き場を持つ（0003 の C4）      |
| Host-animation               | `video-metadata/host-animation/native-pin.ts` ほか                                             | Animation の snapshot を hash で照合して Video に入れる隔離 port。text・image・外部 composition を断る                                                                                   | **作り直す**（C ストリーム：固定版参照＋closure＋同じ evaluator）            |
| Host-visual                  | `video-metadata/host-visual/**`                                                                | 画像・字幕・固定フォント（Noto CJK JP）・dissolve                                                                                                                                        | 再利用                                                                       |
| 共同編集                     | `collaboration-office/src/video-timeline.ts`、`apps/playground/src/video-collaboration`        | Video v3 の共有編集（move・trim・split・字幕）                                                                                                                                           | 再利用（E2 で範囲を広げる）                                                  |
| WebM/Opus 実験               | `video-metadata/experiments/opus-functional/**`                                                | 基準 16/16 FAIL、修復候補 12/16（[検証記録](../verification/issue-156/README.md)）                                                                                                       | 試験の harness として再利用。修復は製品の書き手に作り直す（A2）              |
| Private build                | `scripts/dev/private-video.mjs`、`apps/playground/src/private-video*`                          | 明示の private build 入力が無い通常 build では Video runtime は無効                                                                                                                      | 境界を保つ。正式受入した部分だけを通常 build へ移す                          |
| Animation                    | `packages/animation-core`（schema 2、240000 tick/s、`SourceRef`）                              | 2D・timeline・graph・mask・motion・nested の宣言 subset。Video は非対応（status）                                                                                                        | **再利用**（同じ evaluator で直接評価）                                      |
| H.264 MP4 書き出し           | `packages/character/src/{video-encode,mp4-writer}.ts`、`packages/slide/src/view-export-mp4.ts` | WebCodecs の H.264 ＋ 自前の MP4 writer。音のトラックは無い。新しい依存なし                                                                                                              | **再利用**（応募形式の映像側、A6）                                           |
| 漫画の Design workspace      | `packages/design`（`manga-*`）                                                                 | ページ・コマ・吹き出し・台詞の引用                                                                                                                                                       | Storyboard の土台（D1）                                                      |

## 3. ストリームと開発単位

各単位は小さな PR（または OEP の統合ブランチへの段 PR）にする。「受入」は OEP の [editor-acceptance](../editor-acceptance.md) に従い、必須条件と宣言した能力の条件を分けて、FAIL・NOT RUN・N/A を記録する。

### A：Video（メディア・再生・編集・出力）

| 単位 | 内容                                                                                   | 変更範囲                                                                | 依存        | 受入                                                                                                                        |
| ---- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------- |
| A1   | 実メディアの probe・decode・seek（WebM/VP8・Opus と MP4/AVC・AAC の読み手、WebCodecs） | `video-core`、`video-metadata/host-media` の読み手                      | B0          | 24 fps/48 kHz fixture の全フレーム・全 sample の一致、非ゼロ PTS・44.1 kHz・短尺・壊れた/切れたファイルの負例で診断して断る |
| A2   | 自前の WebM 書き手（CodecDelay・SeekPreRoll・DiscardPadding・Cues）                    | `video-core` に新しい module、依存なし                                  | B0、0003 Q4 | 16 ケースを新しい書き手で再試験（Q2 を採ったときは改めた条件で）。seek の波形一致。Cues を外さない                          |
| A3   | AV clock の preview（音の時刻を基準にした映像の提示）                                  | `video-core`・Surface                                                   | A1          | flash/beep の同期（画素と sample）・取消・中断                                                                              |
| A4   | multitrack 編集と mix（PCM の契約は B と共有）                                         | `video-core` command・`pcm`                                             | A1、B1      | 既存の command の Undo/Redo、非交差 ripple、mix の数値の oracle                                                             |
| A5   | 出力：evaluate → mix → encode → mux → 独立 decoder で再 decode。出力 recipe と SHA-256 | `video-core`・出力の port                                               | A2・A4・C3  | 10 秒 fixture の全フレーム・sample・priming・padding・色・同期。oracle は制作の実装と別（0003 Q3）                          |
| A6   | 応募形式：MP4（H.264＋AAC）。既存の MP4 writer に音のトラック                          | `character` の writer を共有の場所へ移すか video 側に複製しない形で共有 | A5、0003 Q5 | 利用者の PC の Chrome での実出力・独立 decode。使えない環境では断る。応募規定が決まった後に規定のゲート                     |

### B：Audio Editor（独立した kind）

| 単位 | 内容                                                                                     | 依存    | 受入                                                 |
| ---- | ---------------------------------------------------------------------------------------- | ------- | ---------------------------------------------------- |
| B1   | Audio の native model（WAV の取り込み、clip・trim・fade・gain/pan・stem・cue）と command | 0003 C2 | 純粋 model の試験、sample の境界は整数でなければ拒否 |
| B2   | Surface（波形・選択・cue の編集）                                                        | B1      | desktop/mobile のブラウザの試験、画面の確認          |
| B3   | mix と stem の書き出し（WAV）                                                            | B1、A4  | mix の数値の oracle、Video と同じ PCM の契約         |

MIDI・ピアノロール・楽譜は後の段。最初の応募に必須にしない。

### C：Animation の固定版連携

| 単位 | 内容                                                                                                                                                                 | 依存       | 受入                                                                                                       |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------- |
| C1   | Video v4 の Animation clip を `SourceRef`（artifact・version・contentHash・composition）で参照。旧 v3 の snapshot は読み取りと明示の移行                             | 0003 C3    | v3 → v4 の移行の試験、旧 bytes・hash を保持                                                                |
| C2   | rational ↔ tick の変換（0003 C2 の規則）。編集の境界は整数でなければ拒否、フレームの評価は floor                                                                    | C1         | 23.976/24/25/30 fps・48 kHz の境界の試験、overflow で失敗                                                  |
| C3   | 出力で Animation と同じ evaluator を直接使う。closure（入れ子・素材・フォント）を照合し、欠落・循環・権限の失効・hash の不一致を拒否。text・image の subset を広げる | C1・C2、E1 | 同じフレームを Animation の Player と Video の出力で描いて一致。動画に焼いただけのものは連携の受入にしない |

### D：Storyboard・Animatic・レビュー

| 単位 | 内容                                                                                                            | 依存                    | 受入                                                        |
| ---- | --------------------------------------------------------------------------------------------------------------- | ----------------------- | ----------------------------------------------------------- |
| D1   | Design の漫画 workspace を広げた Storyboard（ST の ID・画角・カメラ・動き・開始/終了の pose・尺・脚本への参照） | OWD の ID（ST・SC・DL） | ST の並べ替えで ID と引用を失わない                         |
| D2   | Data の shot 台帳（ST・TK・採用・尺・状態）                                                                     | D1                      | 台帳と Storyboard の ID の一致                              |
| D3   | Animatic：Video と同じ native タイムラインの軽い使い方（静止画・仮の台詞・仮の音楽）                            | A4、D1                  | Animatic の clip を本編の TK に差し替えても時刻と ST を保つ |
| D4   | 時間・画面位置のアンカーを持つレビュー、字幕                                                                    | A3                      | 指摘が版と時刻を保つ                                        |

Document の脚本モードは後の段。

### E：Host 契約

| 単位 | 内容                                                                                                                              | 依存    | 受入                                                                      |
| ---- | --------------------------------------------------------------------------------------------------------------------------------- | ------- | ------------------------------------------------------------------------- |
| E1   | 素材の port（Host が AS の SHA-256・byteLength・mediaType で bytes を貸す。期限付き、権限の失効で止まる）。OEP は置き場を持たない | 0003 C4 | Playground の参照 Host と独立 Host で同じ試験。照合できないときは閉じる   |
| E2   | 共同編集の範囲を広げる（Audio・Storyboard・Animatic の操作、競合・再送・権限）                                                    | E1      | [共同編集の対応表](../editor-collaboration-coverage.md)に宣言した操作だけ |

別の履歴・万能の node model・認可の無い local fallback は作らない。

## 4. 依存の順

```
B0（この PR）
 ├─ A1 ─┬─ A3 ─ D4
 │      └─ A4 ─┬─ D3
 │             └─ A5 ─ A6
 ├─ A2 ──────────┘
 ├─ B1 ─ B2、B1 ─ B3（A4 と共有）
 ├─ C1 ─ C2 ─ C3 ─ A5
 ├─ D1 ─ D2
 └─ E1 ─ E2、E1 ─ C3
```

並行に始められるのは A1・A2・B1・C1・D1・E1。統合の順は「通常 OEP での native 出力の受入（A5・C3）→ PaoBub への接続（PaoBub H3）→ 実作品」。

## 5. 判断してほしい点

0003 の Q2（短い出力の扱い）・Q3（独立 decoder）・Q4（WebM の書き手）・Q5（応募形式）・Q7（Animatic と Audio の形）が OEP の実装に直接効く。推奨と理由は 0003 に書いた。OEP だけの判断：

- **O1：統合ブランチ**。推奨：`feat/film-production` に段 PR を集め、正式受入の単位ごとに main へ受入 PR を出す（Ryo の判断で main に入れる）。
- **O2：Video の登録の時期**。推奨：A5・C3 の受入まで Video を通常 build に登録しない（private build の境界を保つ）。Audio（B1・B2）は独立した kind なので先に登録してよい。

## 6. 守ること

- 外部 FFmpeg を制作の backend にしない。FFmpeg・libopus は検証の oracle としてだけ使う。
- 通常 build で無効にした実験 runtime を迂回しない。
- 依存の採用・配布・ライセンス・CI の再開・性能の測定は既存の承認のまま。
- 生成した media・PCM・ログは Git に入れない。
