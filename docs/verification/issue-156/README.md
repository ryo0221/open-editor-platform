# Issue #156 B0：WebM/Opus 16 ケースの照合と再現（2026-12-05）

**WebM/Opus の受入：FAIL / BLOCKED のまま。** この記録は既存の結果を現行 main で照合し、
別の環境で再現しただけで、codec の採用・通常 Host への配布・製品の受入を意味しない。
16 件のうち 1 件も PASS に変えていない。

## 正本と番号

- ゲートの正本は旧 editor-platform（以下 旧EP）の検証記録。現行 OEP の docs には移っていない。
  - [基準 16/16 FAIL](https://github.com/ryo0221/editor-platform/blob/7ba87fbbc7c0c338b665c71ff7cc0fc9eed4c664/docs/verification/video-opus-functional/README.md)（旧EP PR #344、harness `e5a60bd5`）
  - [container・decoder・44.1 kHz の切り分け 12/16](https://github.com/ryo0221/editor-platform/blob/7ba87fbbc7c0c338b665c71ff7cc0fc9eed4c664/docs/verification/video-opus-functional/metadata-candidate.md)（旧EP PR #471）
  - [FFmpeg pre-skip の隔離パッチ 14/16](https://github.com/ryo0221/editor-platform/blob/7ba87fbbc7c0c338b665c71ff7cc0fc9eed4c664/docs/verification/video-opus-functional/decoder-skip.md)（旧EP PR #478、未マージ。旧EP PR #495 で記録だけ保存）
  - [保持した判断の索引](https://github.com/ryo0221/editor-platform/blob/7ba87fbbc7c0c338b665c71ff7cc0fc9eed4c664/docs/verification/video-retained-decisions.md)
- 番号は旧EPのもの。現行 OEP の #75（Slide の MP4 書き出し）・#344 などとは別件。
- 実験の code は現行 OEP の `packages/video-metadata/experiments/opus-functional/` にある（パッチ・`decoder-skip-check.mjs` を含む）。

## 今回の再現

| 項目         | 値                                                                                                                                 |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| source       | OEP main `fd64874deb936da33bda3f411bf91a27f4e52297`（experiments は未変更）                                                        |
| OS           | Ubuntu 24.04.5 LTS x86_64（クラウドの作業コンテナ）                                                                                |
| ブラウザ     | Google Chrome for Testing 158.0.8127.88（Playwright 1.63.0 同梱）                                                                  |
| 独立 decoder | FFmpeg 6.1.1-3ubuntu5（`/usr/bin/ffmpeg`・`ffprobe`）                                                                              |
| Node         | 22.23.5、esbuild 0.25.12                                                                                                           |
| 候補の依存   | 旧EP #87 の `webm-spike` の lock（SHA-256 `36a13b1a…dae28d42` 一致）、Mediabunny 1.61.3。runner が4つの source hash を照合して一致 |

**記録と違う点**：旧EPは Debian 13・Chromium 151.0.7922.173・FFmpeg 7.1.5・Node 24.19.0。
今回は別の環境の結果で、旧EPの結果を置き換えない。harness は作業用の写しで実行し、
Chromium のパスの1行（`/usr/bin/chromium` → Playwright 同梱の chrome）だけを変えた。
`repair-check.mjs` の `@playwright/test` は同じ Playwright の `chromium` を渡す小さな shim で解決した。
判定・期待値・閾値は変えていない。

```sh
# 隔離した依存（旧EP #87 の package.json と lock を写してから）
npm ci --ignore-scripts --cache <一時の cache>
node packages/video-metadata/experiments/opus-functional/run.mjs <新しい出力> <依存> baseline     # exit 2
node packages/video-metadata/experiments/opus-functional/run.mjs <新しい出力> <依存> resample48   # exit 2
node packages/video-metadata/experiments/opus-functional/repair-check.mjs <resample48 の出力> <依存> <新しい出力>  # exit 2
node packages/video-metadata/experiments/opus-functional/video-gate-check.mjs <baseline の出力> <依存> <新しい出力> # PASS
```

結果の JSON は Git の外（プロジェクトの共有フォルダー `film-production/b0-opus-20261205/`）に置いた。公開の証拠置き場ではない。

### 結果

| 段                                                            | 旧EP（記録）     | 今回                                                           |
| ------------------------------------------------------------- | ---------------- | -------------------------------------------------------------- |
| 基準（候補そのまま）                                          | 16/16 FAIL       | **16/16 FAIL**（長さは旧EPと全件一致）                         |
| resample48 のみ                                               | —                | 16/16 FAIL（44.1 kHz の長さは 48648 になるが metadata が無い） |
| metadata 修復＋DiscardPadding の適用＋48 kHz 変換             | 12 PASS / 4 FAIL | **12 PASS / 4 FAIL**（同じ4件）                                |
| 隔離パッチの FFmpeg 7.1.5                                     | 14 PASS / 2 FAIL | NOT RUN（パッチの build は今回しない）                         |
| 映像の gate を audio の PASS で消さない（`video-gate-check`） | PASS             | **PASS**                                                       |

FFmpeg 6.1.1 でも 1 packet のときの pre-skip の上書きが同じ形で出た（1 sample → 313、17 sample → 329、先頭が 7 ms 早い）。7.1.5 に固有の誤りではない。

## ゲート別の台帳

各行の「入力」は source rate / 入力の sample 数、origin は 0 と 0.125 秒の2つ（どちらも同じ結果）。
状態は今回の修復候補での状態で、**製品の状態はどの行も FAIL/BLOCKED**（修復候補は実験で、通常 build に入っていない）。

| #        | 入力               | 期待  | 基準の実測 | 修復候補 | 失敗の原因                                                                                                                                                              | 修正案                                                                                           | 依存          |
| -------- | ------------------ | ----- | ---------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ------------- |
| G01・G02 | 48000/1            | 1     | 648        | FAIL     | (1) 符号化の品質：1 sample の SNR 14.98/15.36 dB（基準 20 dB）。encoder を替えても約 15 dB（旧EP）。(2) 独立 decoder：FFmpeg が pre-skip を捨てて 313 sample・7 ms 早い | Q2：最短の出力長を決めて断る（ゲートを「断ることの確認」に改める）。Q3：oracle を libopus 直結に | Q2・Q3 の判断 |
| G03・G04 | 48000/17           | 17    | 648        | FAIL     | 独立 decoder の pre-skip 上書きだけ（ブラウザ側は 17 sample・SNR 合格）                                                                                                 | Q3：oracle を libopus 直結に。Q2 を採るなら G01 と同じく断る側                                   | Q3（と Q2）   |
| G05・G06 | 48000/648          | 648   | 648        | PASS     | 長さは合うが CodecDelay が無く、先頭の時刻がずれる（metadata）                                                                                                          | 書き手が CodecDelay を書く（Q4）                                                                 | Q4            |
| G07・G08 | 48000/960          | 960   | 1608       | PASS     | DiscardPadding が無い＋ブラウザの読み手が末尾を捨てない                                                                                                                 | 書き手が DiscardPadding を書く（Q4）、読み手が container の DiscardPadding だけで末尾を捨てる    | Q4            |
| G09・G10 | 48000/961          | 961   | 1608       | PASS     | 同上                                                                                                                                                                    | 同上                                                                                             | Q4            |
| G11・G12 | 48000/48000（A/V） | 48000 | 48648      | PASS     | 同上。映像 25 フレームの PTS は合格                                                                                                                                     | 同上                                                                                             | Q4            |
| G13・G14 | 48000/48123        | 48123 | 48648      | PASS     | 同上                                                                                                                                                                    | 同上                                                                                             | Q4            |
| G15・G16 | 44100/44100        | 48000 | 47688      | PASS     | 44.1 kHz を encoder に直接入れると sample が足りない。加えて metadata                                                                                                   | 既存の resampler で明示に 48 kHz にしてから符号化。metadata は同上                               | Q4            |

「修復候補で PASS」の 12 件も、次の理由で製品の PASS ではない（BLOCKED）。

- 修復は「書いた後に container を書き直す」実験で、索引（Cues）を外す。seek を失う。
- 読み手の修正は実験の adapter で、通常の Video の再生・出力に入っていない。
- Mediabunny は本体の依存ではない（採用は未決）。

## 16 ケースの外で未実施のもの（NOT RUN）

旧EPの記録が残したもの。今回も実施していない。

- seek したときの波形の一致（Cues を持つファイルで）
- 全体の長さ・末尾の時刻の網羅（固定の 20 ms stereo の外）
- 取消・finalize の失敗の注入
- 描画した flash と beep の同期（画素で）
- 通常 Host での採用、別のブラウザ・OS・実機、性能（性能の測定は停止中）

## 繰り返さないために

- 旧EPの PASS は旧EPの commit と環境の結果。現行 OEP の行には今回のように source と環境を書いて別に記録する。
- 1 sample のケースを「品質の閾値を下げて PASS」にしない。Q2 でゲートを改めるなら、改めた条件で新しく試験し、今の FAIL を残す。
- audio の合格で video の不合格を消さない（`video-gate-check.mjs` を毎回流す）。
