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

### 証拠（実行の証拠。判断の根拠とは分ける）

生の結果は Git の外、プロジェクトの共有フォルダー `film-production/b0-opus-20261205/` に置いた（公開の証拠置き場ではない）。中身はこの SHA-256 で照合する。

| ファイル                 | 中身                                                                                                                                | SHA-256                                                            |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `baseline-report.json`   | 基準の16行の生の結果（`pins`・`rows`）                                                                                              | `0065d6b158e991a10e2d0c73ac0870398ac4ccceb1c6d6c862b7a5db31454b19` |
| `resample48-report.json` | resample48 のみの16行                                                                                                               | `efdbe399b262d4c54d5fa344834a810d141f490356a573d494daf4fa6784ad9d` |
| `repaired-report.json`   | 修復候補の16行（`claim`：“Finite linear-decode candidate only. Original16 FAIL retained; no product/seek/performance acceptance.”） | `d0915e2763af2875e4dd3e5b94d203aec21f8453b383efdd8bc3eda77283ea3f` |
| `baseline.log`           | 基準の実行ログ                                                                                                                      | `56fb8770b55d66231b9dc549efd4c8bacb9fe4c2f5ff654425b36634fc6c54a6` |
| `resample.log`           | resample48 の実行ログ                                                                                                               | `0c8bd664893dbf6212180a28edca5b5e60e72f1885ba49fa22ae72c204deae74` |
| `harness.diff`           | 作業用の写しと OEP の harness の差分（下）                                                                                          | `3d1dbfbf68323a58a457c94a8f8e9a8bc724a28c19f4b90a0125e17ec9dc75dc` |
| `playwright-shim.mjs`    | `@playwright/test` の shim（下）                                                                                                    | `e7e7f066a81cb685656ae96783bee9ed878be8f6ee63ad66e7f8f41ca3c7208d` |

**harness の差分**：`run.mjs` の2か所と `repair-check.mjs` の1か所で、`/usr/bin/chromium` を `/opt/pw-browsers/chromium-1243/chrome-linux64/chrome` に替えた（起動のパスと、記録に書くブラウザの版の取得）。判定・期待値・閾値・入力は変えていない。

**shim**（全文）：

```js
import pw from '/opt/node22/lib/node_modules/playwright/index.js';
export const chromium = pw.chromium;
```

**依存の pin**（runner が照合し、全部一致）：

| 対象                                                            | SHA-256                                                            |
| --------------------------------------------------------------- | ------------------------------------------------------------------ |
| `package-lock.json`（旧EP #87 の `webm-spike`、旧EP `74a3a12`） | `36a13b1a10cd181f246dc3e5340799a1af3a7d992b06961d0034bb41dae28d42` |
| `mediabunny/dist/modules/src/media-source.js`                   | `1c60a60034eff049d8ee1a973de7ef665bb8e648ee14854227150556e25f9088` |
| `mediabunny/dist/modules/src/output.js`                         | `699dae1192ee789c32577a0cf2e9980d41845af4e66b8ba626e6ba87f9b511b3` |
| `mediabunny/dist/modules/src/matroska/matroska-muxer.js`        | `531ea55a6e46bb78ac6b9b52be76c95a57e21626d8422af3d6b427e21fcec049` |
| `mediabunny/dist/modules/src/matroska/matroska-demuxer.js`      | `bdbae8a5706fb5d2bc891ee58f8b016647436c0cb4f4a6b7d720e938296da2a4` |

### 結果

| 段                                                            | 旧EP（記録）     | 今回                                                           |
| ------------------------------------------------------------- | ---------------- | -------------------------------------------------------------- |
| 基準（候補そのまま）                                          | 16/16 FAIL       | **16/16 FAIL**（長さは旧EPと全件一致）                         |
| resample48 のみ                                               | —                | 16/16 FAIL（44.1 kHz の長さは 48648 になるが metadata が無い） |
| metadata 修復＋DiscardPadding の適用＋48 kHz 変換             | 12 PASS / 4 FAIL | **12 PASS / 4 FAIL**（同じ4件）                                |
| 隔離パッチの FFmpeg 7.1.5                                     | 14 PASS / 2 FAIL | NOT RUN（パッチの build は今回しない）                         |
| 映像の gate を audio の PASS で消さない（`video-gate-check`） | PASS             | **PASS**                                                       |

FFmpeg 6.1.1 でも 1 packet のときの pre-skip の上書きが同じ形で出た（1 sample → 313、17 sample → 329、先頭が 7 ms 早い）。7.1.5 に固有の誤りではない。

### 16 行の実測（生の結果から作った表）

期待は48 kHz の sample 数（44.1 kHz の入力は48 kHz へ変換した後の長さ）。「基準 count/delay/video」は基準の行の `countPass`・`delayPass`・`videoPass`。SNR は2チャンネル（L/R）。FFmpeg の SNR が 0 の行は、pre-skip の上書きで別の位置の sample を比べたため。どの値も実際の出力の bytes を decode したもので、期待値から作っていない。

| #   | ケース               | 期待  | 基準 ブラウザ/FFmpeg | 基準 count/delay/video | 修復 ブラウザ/FFmpeg | SNR ブラウザ（L/R, dB） | SNR FFmpeg（L/R, dB） | FFmpeg の位置の誤差（ms） | 修復候補 |
| --- | -------------------- | ----- | -------------------- | ---------------------- | -------------------- | ----------------------- | --------------------- | ------------------------- | -------- |
| G01 | n1-r48000-o0         | 1     | 648/648              | F/F/T                  | 1/313                | 14.98/15.36             | 0.00/0.00             | -7/-7                     | FAIL     |
| G02 | n1-r48000-o0.125     | 1     | 648/648              | F/F/T                  | 1/313                | 14.98/15.36             | 0.00/0.00             | -7/-7                     | FAIL     |
| G03 | n17-r48000-o0        | 17    | 648/648              | F/F/T                  | 17/329               | 31.67/25.11             | 0.00/-0.00            | -6.70833/-6.29167         | FAIL     |
| G04 | n17-r48000-o0.125    | 17    | 648/648              | F/F/T                  | 17/329               | 31.67/25.11             | 0.00/-0.00            | -6.70833/-6.29167         | FAIL     |
| G05 | n648-r48000-o0       | 648   | 648/648              | T/F/T                  | 648/648              | 27.91/25.90             | 27.91/25.90           | 0/0                       | PASS     |
| G06 | n648-r48000-o0.125   | 648   | 648/648              | T/F/T                  | 648/648              | 27.91/25.90             | 27.91/25.90           | 0/0                       | PASS     |
| G07 | n960-r48000-o0       | 960   | 1608/1608            | F/F/T                  | 960/960              | 31.92/27.58             | 31.92/27.58           | 0/0                       | PASS     |
| G08 | n960-r48000-o0.125   | 960   | 1608/1608            | F/F/T                  | 960/960              | 31.92/27.58             | 31.92/27.58           | 0/0                       | PASS     |
| G09 | n961-r48000-o0       | 961   | 1608/1608            | F/F/T                  | 961/961              | 31.81/27.56             | 31.81/27.56           | 0/0                       | PASS     |
| G10 | n961-r48000-o0.125   | 961   | 1608/1608            | F/F/T                  | 961/961              | 31.81/27.56             | 31.81/27.56           | 0/0                       | PASS     |
| G11 | n48000-r48000-o0     | 48000 | 48648/48648          | F/F/T                  | 48000/48000          | 32.27/30.91             | 32.27/30.91           | 0/0                       | PASS     |
| G12 | n48000-r48000-o0.125 | 48000 | 48648/48648          | F/F/T                  | 48000/48000          | 32.27/30.91             | 32.27/30.91           | 0/0                       | PASS     |
| G13 | n48123-r48000-o0     | 48123 | 48648/48648          | F/F/T                  | 48123/48123          | 32.28/30.88             | 32.28/30.88           | 0/0                       | PASS     |
| G14 | n48123-r48000-o0.125 | 48123 | 48648/48648          | F/F/T                  | 48123/48123          | 32.28/30.88             | 32.28/30.88           | 0/0                       | PASS     |
| G15 | n44100-r44100-o0     | 48000 | 47688/47688          | F/F/T                  | 48000/48000          | 33.68/29.92             | 33.68/29.92           | 0/0                       | PASS     |
| G16 | n44100-r44100-o0.125 | 48000 | 47688/47688          | F/F/T                  | 48000/48000          | 33.68/29.92             | 33.68/29.92           | 0/0                       | PASS     |

隔離パッチの FFmpeg 7.1.5 の段（旧EPの 14/16）は今回 **NOT RUN** のまま。

## ゲート別の台帳

各行の「入力」は source rate / 入力の sample 数、origin は 0 と 0.125 秒の2つ（どちらも同じ結果）。
状態は今回の修復候補での状態で、**製品の状態はどの行も FAIL/BLOCKED**（修復候補は実験で、通常 build に入っていない）。

| #        | 入力               | 期待  | 基準の実測 | 修復候補 | 失敗の原因                                                                                                                                                              | 修正案                                                                                                                   | 依存          |
| -------- | ------------------ | ----- | ---------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------- |
| G01・G02 | 48000/1            | 1     | 648        | FAIL     | (1) 符号化の品質：1 sample の SNR 14.98/15.36 dB（基準 20 dB）。encoder を替えても約 15 dB（旧EP）。(2) 独立 decoder：FFmpeg が pre-skip を捨てて 313 sample・7 ms 早い | Q2 の判断次第（案A：品質の解を探す。案B・C：拒否の試験の行を足し、この行は FAIL のまま残す）。Q3：libopus 直結の列を足す | Q2・Q3 の判断 |
| G03・G04 | 48000/17           | 17    | 648        | FAIL     | 独立 decoder の pre-skip 上書きだけ（ブラウザ側は 17 sample・SNR 合格）                                                                                                 | Q3：libopus 直結の列を足す（FFmpeg の列は FAIL のまま）。Q2 の案B・C では拒否の側                                        | Q3（と Q2）   |
| G05・G06 | 48000/648          | 648   | 648        | PASS     | 長さは合うが CodecDelay が無く、先頭の時刻がずれる（metadata）                                                                                                          | 書き手が CodecDelay を書く（Q4）。Q2 の案B・C では拒否の側に移る（実験の PASS は残す）                                   | Q4（と Q2）   |
| G07・G08 | 48000/960          | 960   | 1608       | PASS     | DiscardPadding が無い＋ブラウザの読み手が末尾を捨てない                                                                                                                 | 書き手が DiscardPadding を書く（Q4）、読み手が container の DiscardPadding だけで末尾を捨てる                            | Q4            |
| G09・G10 | 48000/961          | 961   | 1608       | PASS     | 同上                                                                                                                                                                    | 同上                                                                                                                     | Q4            |
| G11・G12 | 48000/48000（A/V） | 48000 | 48648      | PASS     | 同上。映像 25 フレームの PTS は合格                                                                                                                                     | 同上                                                                                                                     | Q4            |
| G13・G14 | 48000/48123        | 48123 | 48648      | PASS     | 同上                                                                                                                                                                    | 同上                                                                                                                     | Q4            |
| G15・G16 | 44100/44100        | 48000 | 47688      | PASS     | 44.1 kHz を encoder に直接入れると sample が足りない。加えて metadata                                                                                                   | 既存の resampler で明示に 48 kHz にしてから符号化。metadata は同上                                                       | Q4            |

「修復候補で PASS」の 12 件も、次の理由で製品の PASS ではない（BLOCKED）。

- 修復は「書いた後に container を書き直す」実験で、索引（Cues）を外す。seek を失う。
- 読み手の修正は実験の adapter で、通常の Video の再生・出力に入っていない。
- Mediabunny は本体の依存ではない（採用は未決）。

## Q2・Q3 の後で判定の意味がどう変わるか

- 今の16行は「この長さの入力を正しく出力できるか」の判定。**どの案になっても、この16行の結果（基準 16/16 FAIL）はそのまま残す。**
- 0003 の Q2 は 2026-12-05 に**案B**（WebM/Opus の出力全体を 960 sample＝20 ms 以上）を採用した。G01〜G06 の 6 件（修復実験で PASS の G05・G06 を含む）には「出力しないで断れるか」の新しい行（拒否の試験）を足す。旧の行は FAIL のまま「範囲外（Q2 で人が判断）」と書き、結果は書き換えない。G07〜G16 は新しい書き手で同じ条件で再試験する。
- Q3 で検証の行列を採ったら、FFmpeg の列は「互換性」の結果として残し（pre-skip の上書きは FAIL）、libopus 直結の列を新しく足す。FFmpeg の列の FAIL を、別の decoder の PASS で消さない。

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
