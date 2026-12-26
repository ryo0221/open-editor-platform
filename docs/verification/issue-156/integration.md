# #156 映像制作基盤の統合検証

2026-12-26。対象は main 48946498 に対する実装 7b90426d（tree 39c8c346）。[設計と判断 O1〜O3](../../film-production/README.md)・[旧16行](README.md)は維持する。受入単位ごとに main へレビュー依頼する。今回の一時ブランチは親の取込と子の付け替えまで。通常画面の能力登録、配布、性能測定は行わない。

## 比較と選択

4本とも merge-base は 773d89df。main 側は612コミット。各先端の main にないコミット数は順に5、6、6、6。後3本は df262d89 の直下で相互に独立。共通履歴を再適用しない。

| 先端     | 採用範囲                                                                                                                                                                                                                                                                                     | 判定                                         |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| df262d89 | 330c9a52 A2、da055e1c A1、efeccc49 E1、939ab635 B1 までを第2親に採用。末尾の42ファイルは[参照のみ](https://github.com/ryo0221/open-editor-platform/tree/df262d893d8f9e7cf46c33f32d0b4d3d460aafbd/docs/film-production/paobub-project)。生成MP4、ログ、外部プロジェクトの判断資料を転載しない | 旧工程で4単位受入。下記は再検証              |
| b732355f | 形式案・引用・判断の3ファイル。実装なし                                                                                                                                                                                                                                                      | NOT RUN → #422                               |
| b76a8b59 | 変換とテスト2ファイル＋証拠と判断案。形式案と整合させてから適用                                                                                                                                                                                                                              | NOT RUN → #422                               |
| 94465b23 | MP4実機の証拠と判断案。エンコーダー実装なし                                                                                                                                                                                                                                                  | Windows 旧総合 FAIL、現行実機 NOT RUN → #422 |

main で実装54ファイルとの同時変更なし。video-core、video-metadata、editor-host、animation-core は分岐点と同じ。cad-core は keyFrame 公開、曲面・面要素等が増えた。root は CAD の CSP コマンドと開発用 SDK が追加済み。旧 lock を戻さず既存 Playwright 1.63.0 を検証用に直接宣言。

- E1 の元テストはリポジトリ外を参照していた。上記記録の docs/asset-port-contract.json の implementationTests を持つ節から cases 37件と manifestFixtures 3件を抽出。公開テスト用 subpath で共用する。信号も video-core/testing/signal を共用し旧実験側の入口を維持。
- A1 は FFmpeg 7 の生成物で色が unknown、時刻をずらした末尾の duration が0になった。検証素材のフィルターで BT.709 と CFR の長さを明示し、PTS と DTS は保持する。製品の読取条件・許容値は変更しない。
- 追加公開は editor-host の素材ポート・サブパス、video-core の indexMediaFrames と試験用信号。既存の保存版を変更しない。通常 build でのコーデック有効化なし。

## 再現

Debian 13、Node 24.24.0、npm 11.21.3、Chromium headless shell 156.0.8078.79、FFmpeg/ffprobe 7.1.6、mkvtoolnix 92.0、libopus 1.5.2。npm ci と npm run fonts:fetch 後、PLAYWRIGHT_CHROMIUM_EXECUTABLE に実行ファイルを指定。生成物は作業ツリー外。FFmpeg は試験入力と独立検証にのみ利用する。

```sh
set -eu
s=$(mktemp -d)
r=packages/video-metadata/host-media/film-reader
v=packages/video-core/src/webm/verification
python3 "$r/fixtures.py" "$s/read"
node "$r/verify.mts" "$s/read"
for t in fixtures browser
do
  node_modules/.bin/esbuild "$v/$t.ts" --bundle --platform=node --external:playwright --outfile="$s/$t.cjs"
done
node "$s/fixtures.cjs" "$s/media"
python3 "$v/verify.py" "$s/media"
NODE_PATH="$PWD/node_modules" node "$s/browser.cjs" "$s/media" chrome "$PLAYWRIGHT_CHROMIUM_EXECUTABLE"
npm test -- packages/editor-host/src/asset-port apps/playground/src/film-asset-port packages/video-core/src/webm packages/video-core/src/audio packages/video-core/src/pcm packages/video-core/src/media.test.ts
```

| 検査                              | 判定           | 実測と限界                                                                                                                                      |
| --------------------------------- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| A1 probe/decode/seek              | PASS           | VP8/Opus と AVC/AAC、原点0と250ms、48/44.1kHz。24+24+1+6フレームが独立復号とI420一致、音声最大誤差0、負例8件拒否                                |
| A1 HTMLVideoElement seek          | PASS / NOT RUN | 1秒の2件のみ実行。短尺2件は未実施                                                                                                               |
| A1 FFmpeg と直接 libopus の互換性 | FAIL           | 旧記録同様、最大誤差 4.19e-5 > 1e-5、短尺553対241 samples。OEP 経由の結果とは別                                                                 |
| A2 ファイル                       | PASS           | 14件。G07〜16、44.1kHz 境界2件、短いクリップを含む10秒mix、5秒FLASH-BEEP。Cues・padding・seek・復号、3点の同期差0 sample。G01〜06の旧FAILは維持 |
| A2 ブラウザー                     | FAIL → PASS    | 並行検証時 FLASH-BEEP の callback は123/125。条件変更なしの再試験で25/25/125フレーム、drop 0、seek 一致。初回の原因は未確定                     |
| E1 / B1 / A2 / media              | PASS           | 上記9ファイル193件。2 Hostの権限・貸出・原本一致と取消、音声コマンド・WAV・PCM、出力の予約と失敗。再起動後の永続化は含まない                    |
| 共通ツール                        | FAIL           | 237/238。main でも node scripts/check-dependency-declarations.mjs が simulation の artifact-core 宣言漏れを検出。追加分の宣言漏れは修正         |
| 通常画面・製品出力                | NOT RUN        | 以下の登録条件を満たすまで単体の結果を転用しない                                                                                                |

## 後続と責務

- #422 → #423。Video Core の有理数、timelineCommand、v3 の split/trim/ripple/dissolve、Video Metadata の編集と Host Media の保管を使う。C1 固定版・A3 再生クロック・A4 編集・A5 出力・A6b MP4・E2 共有は能力別に判定。
- #424 は B1/E1 を使い Audio を独立 kind にする。Animation は C1/C2 の後、保存版と依存を確かめ共通 evaluator で評価。#425 は Design の絵コンテを同一の Video timeline に渡す。
- #426 は CAD Motion と既存カメラ、WebGL viewport を再利用。#427 で実モデル・都市・音声の再生成。#428 は実 GPU と出力品質を別途検証。
- 全経路とも Artifact の版と Draft、Host Adapter と認可、EditorSession と提案、共有時の authority と selective Undo、共通 UI を使う。新しい保存層、履歴、制作用外部サービスを設けない。
