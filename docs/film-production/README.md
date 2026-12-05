# 短編映画制作（Issue #156）B0 設計：既存資産の棚卸しと実装ストリーム

**状態：設計の提案（改訂 1：Ryo のレビュー 2026-12-05 を反映）。実装なし。** 親は [tokiwa-ecosystem #15](https://github.com/ryo0221/tokiwa-ecosystem/issues/15)（経路B）。
3リポジトリの共通契約（安定ID・時間・固定版参照・素材・出力・証拠）は
[tokiwa-ecosystem 判断記録 0003](https://github.com/ryo0221/tokiwa-ecosystem/blob/3811a4f07bfde62cebb141c2e46580b5d85559c9/docs/decisions/0003-film-production-contract.md)（提案、`3811a4f` の版。0003 が改訂されたら照合し直す）に置き、
この文書は OEP が持つ部分（Editor・domain・時間と出力の実装）だけを扱う。WebM/Opus 16 ケースの照合と再現は
[検証記録](../verification/issue-156/README.md)。

確認した版：OEP main `fd64874d`（2026-12-05）。旧 editor-platform（以下 旧EP）main `7ba87fbb` は履歴としてだけ読む。

## 1. 番号と結果の扱い

- 旧EP #75（Video）・#74（Animation）・#76（Extension）・#77（調整）と、その PR（#80・#81・#87・#93・#115・#168・#344・#471・#478・#495 など）は**旧EPの番号**。現行 OEP の同じ番号（#74〜#77 など）は別件で、変更しない。
- 旧EPの記録が引く commit（`5a32d355`・`ffc4e560`・`7cf47ab9` など）は現行 OEP の履歴に無い（OEP は snapshot の取り込みから始まる）。**旧EPの PASS を現行 OEP の PASS に転用しない**。使うときは現行の commit で再試験する。
- 旧EP #75 は 2026-10-25 に close されたが、Video の受入は完了していない（WebM/Opus は FAIL/BLOCKED のまま）。

## 2. 既存資産の棚卸し（OEP main `fd64874d`）

| 資産                         | 場所                                                                                           | 今の状態                                                                                                                                                                                 | 再利用の判断                                                                                          |
| ---------------------------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Video Core（時間）           | `packages/video-core/src/time.ts`                                                              | 有理数の秒（BigInt で厳密、丸めず失敗）、`sampleIndex`・`frameTime`。単体試験あり                                                                                                        | **再利用**（時間の正本）                                                                              |
| Video Core（model・command） | `video-core/src/{model,v1,v2,v3}`・`timeline-commands.ts`                                      | 未登録の prototype。v0〜v3（v3 は画像・字幕・Animation clip・dissolve）。insert・linked move/split/delete・trim・ripple。EditorSession の Undo                                           | **再利用**。v4 で ST/TK/AS の参照と Animation の固定版参照を足す（C1・C2）                            |
| Video Core（PCM）            | `video-core/src/pcm/*`、`experiments/pcm-*`                                                    | mono 48k の render・mix・lease・owner。WASM の kernel は private build の実験                                                                                                            | **再利用**（Audio と mix の土台）。WASM の採用は別判断                                                |
| Video Metadata               | `packages/video-metadata/src`（`.`・`./edit`・`./demo`・`./file-admission`）                   | metadata JSON の編集・保存だけ。再生・decode・波形・出力・portable media は無い（README）                                                                                                | 編集の土台に再利用                                                                                    |
| Host-media（MP4・AVC/AAC）   | `video-metadata/host-media/**`                                                                 | 旧EPの「既知の SDR の製品の流れ」の候補（MP4 → 編集 → portable 保存 → 再開 → AVC＋AAC の MP4）。旧EPで HOLD。AAC encoder の WASM が 17.25 MiB で 8 MiB の上限を超える（旧EP #75 の記録） | **参考にする**。現行 OEP で未再試験。AAC は WebCodecs の利用を実機で先に確かめる（A6a）               |
| File-source・m2              | `host-media/file-source/**`・`host-media/m2/**`                                                | 実際の iPhone 原本での編集・portable の検証記録（旧EPの commit）、m2 の混合 PCM・出力の oracle                                                                                           | 契約と試験の考え方を再利用。結果は転用しない                                                          |
| File-backed storage          | `video-metadata/file-backed-storage/**`                                                        | 未登録の Node の参照実装（原本をファイルで持つ portable 保存の案）                                                                                                                       | Host の素材 port（E1）の設計の参考。PaoBub が置き場を持つ（0003 の C4）                               |
| Host-animation               | `video-metadata/host-animation/native-pin.ts` ほか                                             | Animation の snapshot を hash で照合して Video に入れる隔離 port。text・image・外部 composition を断る                                                                                   | **作り直す**（C ストリーム：固定版参照＋closure＋同じ evaluator）。旧 snapshot の読み取りは残す（C1） |
| Host-visual                  | `video-metadata/host-visual/**`                                                                | 画像・字幕・固定フォント（Noto CJK JP）・dissolve                                                                                                                                        | 再利用                                                                                                |
| 共同編集                     | `collaboration-office/src/video-timeline.ts`、`apps/playground/src/video-collaboration`        | Video v3 の共有編集（move・trim・split・字幕）                                                                                                                                           | 再利用（E2 で範囲を広げる）                                                                           |
| WebM/Opus 実験               | `video-metadata/experiments/opus-functional/**`                                                | 基準 16/16 FAIL、修復候補 12/16（[検証記録](../verification/issue-156/README.md)）                                                                                                       | 試験の harness として再利用。修復は製品の書き手に作り直す（A2）                                       |
| Private build                | `scripts/dev/private-video.mjs`、`apps/playground/src/private-video*`                          | 明示の private build 入力が無い通常 build では Video runtime は無効                                                                                                                      | 境界を保つ。正式受入した部分だけを通常 build へ移す                                                   |
| Animation                    | `packages/animation-core`（schema 2、240000 tick/s、`SourceRef`）                              | 2D・timeline・graph・mask・motion・nested の宣言 subset。Video は非対応（status）                                                                                                        | **再利用**（同じ evaluator で直接評価）                                                               |
| H.264 MP4 書き出し           | `packages/character/src/{video-encode,mp4-writer}.ts`、`packages/slide/src/view-export-mp4.ts` | WebCodecs の H.264 ＋ 自前の MP4 writer。音のトラックは無い。新しい依存なし                                                                                                              | **再利用**（応募形式の映像側、A6）                                                                    |
| 漫画の Design workspace      | `packages/design`（`manga-*`）                                                                 | ページ・コマ・吹き出し・台詞の引用                                                                                                                                                       | Storyboard の土台（D1）                                                                               |

## 3. ストリームと開発単位

各単位は小さな PR（または OEP の統合ブランチへの段 PR）にする。「受入」は OEP の [editor-acceptance](../editor-acceptance.md) に従い、必須条件と宣言した能力の条件を分けて、FAIL・NOT RUN・N/A を記録する。

### 共通：独立した検証（0003 の C5）

A5・A6b・B3 の出力の受入は、0003 の C5 の検証の行列（codec と container ごと）で行う。

- 入力は出力の**実 bytes だけ**。制作側の writer・metadata の解釈・末尾の切り出しの関数を検証に使わない。期待値から末尾や長さを作らない。
- 行ごとに独立の container parser・映像の decoder・音の decoder・seek からの再 decode・一般のプレイヤーでの再生を行う。各道具の版・設定を pin し、receipt に記録する。
- 既知の不具合（FFmpeg の pre-skip の上書き）がある列は FAIL のまま互換性の結果として残す。別の decoder の PASS で消さない。

### A：Video（メディア・再生・編集・出力）

| 単位 | 内容                                                                                                                                                                                                 | 変更範囲                                                        | 依存                        | 受入                                                                                                                                                            |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A1   | 実メディアの probe・decode・seek（WebM/VP8・Opus と MP4/AVC・AAC の読み手、WebCodecs）                                                                                                               | `video-core/src/media.ts`、`video-metadata/host-media` の読み手 | B0                          | 24 fps/48 kHz fixture の全フレーム・全 sample の一致、非ゼロ PTS・44.1 kHz・短尺・壊れた/切れたファイルの負例で診断して断る                                     |
| A2   | 自前の WebM 書き手（CodecDelay・SeekPreRoll・DiscardPadding・Cues）                                                                                                                                  | `video-core` に新しい module、依存なし                          | B0、0003 Q4                 | 下の「A2 の受入と Q2」                                                                                                                                          |
| A3   | AV clock の preview（音の時刻を基準にした映像の提示）                                                                                                                                                | `video-core`・Surface                                           | A1                          | flash/beep の同期（画素と sample）・取消・中断                                                                                                                  |
| A4   | multitrack 編集と mix（PCM の契約は B と共有）                                                                                                                                                       | `video-core` の command・`pcm`                                  | A1、B1                      | 既存の command の Undo/Redo、非交差 ripple、mix の数値の oracle                                                                                                 |
| A5   | 出力：evaluate → mix → encode → mux → 独立した検証。実行 ID・recipe・SHA-256・receipt                                                                                                                | `video-core`・出力の port                                       | A2・A4・C3、E1              | 下の「A5 の受入」                                                                                                                                               |
| A6a  | **応募形式の実機での可否（早期・独立）**：Windows と macOS の Chrome の WebCodecs で H.264 と AAC を符号化し、MP4 に mux し、独立に検証する。priming/padding・同期・ライセンスと配布の条件も確かめる | 検証の harness だけ（製品の code に入れない）                   | B0                          | 実機ごとの結果の表（PASS/FAIL/NOT RUN）。**どの結果でも何も有効にしない**。使えないと分かったら、応募先の選び直しか、承認を経た native backend の設計判断に戻る |
| A6b  | 応募形式の統合：既存の MP4 writer（`character/src/mp4-writer.ts`）に音のトラックを足し、共有の場所に移す                                                                                             | `character` の writer の移動と共有                              | A6a の結果を Ryo が採用、A5 | 実機での実出力と C5 の行列。使えない環境では出力を断る。応募規定が決まった後に規定のゲート                                                                      |

#### A2 の受入と Q2（2026-12-05 に案B を採用）

- [検証記録](../verification/issue-156/README.md)の16行（G01〜G16）は**そのまま残し**、新しい書き手で同じ16行を再試験する。結果は新しい行として足し、旧の行を書き換えない。
- 0003 の Q2 は**案B**（WebM/Opus の出力全体を 48 kHz 換算で 960 sample＝20 ms 以上）。20 ms は初期製品の下限として選んだ値で、Opus の最小フレーム長ではない。G01〜G06（648 sample の G05・G06 を含む 6 件）に「拒否の試験」の行を足し、旧の行は FAIL のまま「範囲外（Q2）」と書く。境界の前後 959・960・961、44.1 kHz の入力で **48 kHz に変換した後**の長さが境界をまたぐ場合を含める。WAV と MP4 にはこの下限を広げない。B の採用だけで A2 を PASS にしない（Cues・seek・独立した検証・AV 同期の条件は残る）。
- 範囲は**出力全体の長さ**。長い sequence の中の短い clip（例：17 sample の音の clip を含む 10 秒の出力）は通常に出力できることを試験する。
- 範囲外の長さは**予約の前の入力の検証**で断る。このときは実行 ID・出力ファイル・partial・receipt を作らず、原本と native を変えない（試験で確かめる）。予約の後の失敗・取消は、成功の receipt を作らず未受入の失敗の記録を残す（0003 の C7 の 5）。
- Cues を外さない。seek からの再 decode が先頭からの decode と一致する。

#### A5 の受入

10 秒の fixture で、C5 の行列の全部の列。加えて：

- 全フレームの PTS（`frameTime` と一致）、色と画素（SDR の範囲・変換の行列・既知の値の画素）。
- 音の priming と padding（先頭と末尾の sample が原本と一致、余計な無音が無い）。
- AV の同期（flash と beep が画素と sample で同じ時刻）。
- 失敗の注入（encode・mux の途中の失敗）、取消、再開（同じ実行 ID の再送で同じ receipt）、出力の後に開き直して同じ bytes を読める。

### B：Audio Editor（独立した kind）

| 単位 | 内容                                                                                     | 依存                             | 受入                                                         |
| ---- | ---------------------------------------------------------------------------------------- | -------------------------------- | ------------------------------------------------------------ |
| B1   | Audio の native model（WAV の取り込み、clip・trim・fade・gain/pan・stem・cue）と command | 0003 C2、PCM の所有（下の 5 章） | 純粋 model の試験、sample の境界は整数でなければ拒否         |
| B2   | Surface（波形・選択・cue の編集）                                                        | B1、E1                           | desktop/mobile のブラウザの試験、画面の確認                  |
| B3   | mix と stem の書き出し（WAV）                                                            | B1、A4                           | mix の数値の oracle、Video と同じ PCM の契約、C5 の WAV の行 |

**Audio を通常 build に登録する条件**：実際の WAV の読み（PCM 16/24 bit・48/44.1 kHz・壊れたファイルの拒否）、保存と開き直し、素材の権限（E1 の port を通す。権限が切れたら止まる）、波形の表示、宣言した mix の subset（gain・pan・fade の範囲）の oracle。どれかが NOT RUN なら登録しない。

**B3 の WAV の独立した検証**（0003 の C5 の WAV の列を OEP で具体化したもの）：

- 制作側の writer・model を使わず、別の RIFF/WAVE parser（`sox --i` と ffprobe）で、出力の実 bytes の fmt（形式・sample rate・チャンネル数・bit 深さ・block align）・data の大きさ・chunk の並びを読み、宣言した値と照合する。
- 別の実装（`sox` で raw へ）で PCM を読み直し、sample 数と、宣言した量子化（例：24 bit の丸めと飽和）を適用した期待の PCM と bit 一致すること。float の mix は量子化の前の誤差を宣言し、その範囲で照合する。
- 任意の sample 位置からの範囲読みが全体の読みと一致すること。stem どうしの cue の位置が sample で揃うこと。
- 検証の実装・版・設定と、実 bytes の SHA-256 を receipt に結ぶ。映像・AV 同期・container の seek 表などの項目は「N/A（音だけの WAV）」と理由を書く。
- 壊れた WAV（data の大きさが合わない・fmt が無い）は読み手が断る負例も足す。

MIDI・ピアノロール・楽譜は後の段。最初の応募に必須にしない。

### C：Animation の固定版連携

| 単位 | 内容                                                                                                                                                                 | 依存        | 受入                                                         |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ------------------------------------------------------------ |
| C1   | Video v4 の Animation clip を `SourceRef`（artifact・version・contentHash・composition）で参照。旧 v3 の snapshot の扱いは下                                         | 0003 C3、C2 | 下の「C1 の移行」                                            |
| C2   | rational ↔ tick の変換と座標系（0003 C2 の規則）                                                                                                                    | 0003 C2     | 下の「C の試験」                                             |
| C3   | 出力で Animation と同じ evaluator を直接使う。closure（入れ子・素材・フォント）を照合し、欠落・循環・権限の失効・hash の不一致を拒否。text・image の subset を広げる | C1・C2、E1  | 下の「C の試験」。動画に焼いただけのものは連携の受入にしない |

#### C1 の移行（version ID を作らない）

- 旧 v3 の `AnimationClipV3.embed`（snapshot）の bytes・hash と、それを読む reader を残す。v3 の文書は開き直しても同じ表示になる。
- v4 の `SourceRef` へ移すのは、Host が「この snapshot の hash と一致する固定版がある」ことを**認可つきで証明**できるときだけ、利用者の明示の操作で行う。
- 証明できないときは、(a) snapshot を持ったまま読む（snapshot-backed の clip。新しい版の採用はできない）、または (b) snapshot を新しい固定版として Animation に明示に取り込み、その版を参照する。どちらでも、存在しない version ID を作らない。
- 試験：v3 → v4 の移行（証明あり・証明なし・権限なし）、移行の前後で同じフレームの画素が一致、移行を取り消せる。

#### C の試験

- clip の trim・rate・origin の組み合わせ（`timeline = start + (source − sourceIn) / rate`）、半開区間の両端（`sourceOut` を含まない）、フレームの評価の floor（負の時刻は無い）、safe integer を超える値で失敗。
- 23.976（24000/1001）・24・25・30 fps と 48 kHz の境界。
- フォントと入れ子の composition の closure、closure の外の参照の拒否。
- 権限の失効（開いている間・出力の途中）、取得の遅れ（非同期の取得の後に版が変わっていたら止まる）。
- preview と export が同じ evaluator で同じフレームを描く（画素の一致）。

### D：Storyboard・Animatic・レビュー

| 単位 | 内容                                                                                                                                                | 依存                    | 受入                                                                                  |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------- |
| D1   | Data の shot-list：**ST の ID・順番・目標の尺の唯一の正本**（OWD の shot-list と同じ）。TK・採否・状態の台帳も持つ                                  | OWD の ID（ST・SC・DL） | ID の採番・並べ替えで ID が変わらない・削除した ID を再利用しない                     |
| D2   | Design の漫画 workspace を広げた Storyboard（ST ごとの画角・カメラ・動き・開始/終了の pose・脚本への参照）。ST は D1 を引用し、ID・順・尺を持たない | D1                      | D1 の並べ替え・追加・削除の後も引用を失わない。D2 で ST を作れない                    |
| D3   | Animatic：Video と同じ native タイムラインの軽い使い方（静止画・仮の台詞・仮の音楽）                                                                | A3、A4、C1、E1、D1      | Animatic の clip を本編の TK に差し替えても時刻と ST を保つ。素材は E1 の port で読む |
| D4   | 時間・画面位置のアンカーを持つレビュー、字幕                                                                                                        | A3                      | 指摘が版と時刻を保つ                                                                  |

Document の脚本モードは後の段。

### E：Host 契約

| 単位 | 内容                                                                                                                                                                              | 依存                                                  | 受入                                                                                                    |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| E1   | 素材の port（0003 の C4・C7）：Host が AS の SHA-256・byteLength・mediaType で bytes を**範囲で**貸す。貸し出しは実行 ID と期限に結び、権限の失効で止まる。OEP は置き場を持たない | 0003 C4・C7                                           | Playground の参照 Host と独立 Host で同じ試験。照合できないときは閉じる。大きなファイルを全量で読まない |
| E2   | 共同編集の範囲を広げる（Audio・Storyboard・Animatic の操作、競合・再送・権限）                                                                                                    | E1、各 Editor の command の契約（B1・D1・D2・D3・A4） | [共同編集の対応表](../editor-collaboration-coverage.md)に宣言した操作だけ                               |

別の履歴・万能の node model・認可の無い local fallback は作らない。

## 4. 依存の順

```
B0（この PR）
 ├─ A6a（早期・独立。結果は Ryo の判断へ）
 ├─ A1 ─┬─ A3 ─┬─ D4
 │      │      └─ D3 ←（A4・C1・E1・D1）
 │      └─ A4 ─── A5 ─── A6b（A6a の採用後）
 ├─ A2 ──────────┘
 ├─ B1 ─┬─ B2（E1）
 │      └─ B3（A4）
 ├─ C2 ─ C1 ─ C3 ─ A5
 ├─ D1 ─ D2
 └─ E1 ─┬─ C3・A5・B2・D3
        └─ E2（B1・D1・D2・D3・A4 の command の後）
```

並行に始められるのは A1・A2・A6a・B1・C2・D1・E1。**A6a と E1 の素材 port の契約を早めに確定する**（E1 の契約は PaoBub の H1c の前提。2026-12-05 の Ryo のレビュー推奨）。

### 登録の条件（宣言した能力ごと）

- Video は一度に全部を登録しない。能力ごとに宣言し、その能力の受入が済んだものだけを通常 build で有効にする：読み・再生（A1・A3）、編集（A4）、Animation clip（C1〜C3）、素材の port（E1）、共同編集（E2 の宣言した操作）、出力（A5、A6b）。受入の済んでいない能力は private build の境界の中に残す。
- Audio の登録の条件は B の章。

## 5. ファイルと API の所有と統合の順

`video-core` と `pcm` を複数の単位が触るので、所有者と統合の順を決める（同じファイルを並行の単位が同時に変えない）。

| 場所                                                 | 所有する単位                                     | 他の単位の扱い                                   |
| ---------------------------------------------------- | ------------------------------------------------ | ------------------------------------------------ |
| `video-core/src/time.ts`                             | C2（変換の追加だけ。既存の関数の意味を変えない） | 他は使うだけ                                     |
| `video-core/src/model.ts`・`v3/`・新しい `v4/`       | C1（v4 の model と v3 からの移行）               | A4・D3 は C1 の統合の後に v4 の上で作業          |
| `video-core/src/timeline-commands.ts`・`commands.ts` | A4                                               | D3・E2 は A4 の後                                |
| `video-core/src/media.ts`                            | A1                                               | A5 は A1 の後                                    |
| `video-core/src/pcm/*`                               | B1（PCM の契約。Audio と Video で共有）          | A4・B3 は B1 の後。WASM の kernel の採用は別判断 |
| WebM の書き手（新しい module）                       | A2                                               | —                                                |
| 出力の port（新しい module）                         | A5                                               | A6b は A5 の後                                   |
| `character/src/mp4-writer.ts` の移動                 | A6b                                              | Character・Slide の MP4 の回帰を同じ PR で流す   |

統合の順：C2 → C1 → B1 → A1 → A4 → A2 → E1 → C3 → A5（A3・D・B2・B3 は依存が済んだ所から）。同じファイルの単位は直列に統合する。

## 6. 判断（2026-12-05、Ryo：O1〜O3 は推奨案を採用）

採用の根拠：PR #157 の再レビュー確定と、同日の Ryo の指示「選択肢はコメント案で進めて」。0003 の Q1・Q3〜Q8 は A、Q2 は B（Ryo のレビュー推奨どおり）で採用。以下は判断の候補と推奨の記録として残す。

0003 の Q2（短い出力の扱い）・Q3（独立した検証）・Q4（WebM の書き手）・Q5（応募形式）・Q7（Animatic と Audio の形）が OEP の実装に直接効く。推奨と理由は 0003 に書いた。Q2 は Ryo の判断で、A2 はそれを先取りしない。OEP だけの判断：

- **O1：統合ブランチ**。推奨：`feat/film-production` に段 PR を集め、正式受入の単位ごとに main へ受入 PR を出す（Ryo の判断で main に入れる）。
- **O2：登録の時期**。推奨：Video は能力ごとに受入が済んだものだけを登録（上の「登録の条件」）。Audio は B の章の条件を満たしたら先に登録してよい。
- **O3：A6a の時期**。推奨：最初に並行で行う（応募形式が使えないと、後の全部の段の出口が変わる）。実機は Ryo の PC の Chrome（Windows）と、使えるなら macOS。

## 7. 守ること

- 外部 FFmpeg を制作の backend にしない。FFmpeg・libopus・別の parser は検証の道具としてだけ使い、版を pin する。
- 通常 build で無効にした実験 runtime を迂回しない。A6a の harness を製品に入れない。
- 依存の採用・配布・ライセンス・CI の再開・性能の測定は既存の承認のまま。
- 生成した media・PCM・ログは Git に入れない。
- FAIL・BLOCKED・NOT RUN を根拠なく PASS に変えない。条件を変えたら旧の行を残して新しい行を足す。

## 改訂の記録

- 改訂 1（2026-12-05）：Ryo のレビュー（PR #157）を反映。A2 の受入で Q2 を先取りせず、16 行を残して新条件の行を足す形に。独立した検証を 0003 の C5 の行列に。A5 の受入に PTS・色・priming/padding・同期・失敗/取消/再開。C1 の移行で version ID を作らない規則と C の試験。A6 を早期の実機確認 A6a と統合 A6b に分けた。D3・E2 の依存、Audio の登録の条件、Video の能力ごとの登録、ST の正本を D1 に一つ、ファイルの所有と統合の順。検証記録に証拠のハッシュ・harness の差分・shim・16 行の実測。
- 改訂 1 の追記（Ryo の再レビュー）：B3 の WAV の独立した検証を具体化（0003 `3811a4f` の C5 に WAV の列を追加済み）。A2 の拒否を予約の前の入力の検証に限り、予約の後の失敗は未受入の記録にする形に揃えた。0003 の参照を `3811a4f` に更新。
