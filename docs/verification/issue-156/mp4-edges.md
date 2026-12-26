# MP4 の境界検査（#422、#423）

## 対象と制約

非公開 Host の M2 と同じ createProductCodec を使う経路で、PCM の前後に各
4,096 サンプルの無音を置く。この長さは変換境界を素材から離すための余白。
符号化遅延はジョブごとに正規化前の先頭 PTS から求める。連続性と両端の
被覆を確認してから、遅延と前の余白を飛ばし、元の長さを示す edit list を書く。
元のクリップ、素材、保存形式、映像の時刻、音声の有効区間、mdat は変更しない。
タイミングを証明できない出力は失敗とする。旧 v0/v1 は測定値の検証を共有するが
余白の追加は未適用。能力の一般公開、配布許諾、OS 標準 AAC の認定は別途必要。

## Windows / macOS / Linux の再現

Node 24 と npm、Python 3、ffmpeg と ffprobe（7 系で確認）を PATH に置く。
リポジトリ直下で npm ci と通常のセットアップを行う。試験専用依存は空の
ローカルディレクトリへ導入する。既存の固定ソース照合に失敗した場合は停止する。
Mediabunny と AAC 拡張・同梱ライブラリのライセンスおよびコーデックの権利を
確認する。生成物や変更したバンドルをコミット・再配布しない。

```sh
npm install --prefix work/edge-deps --ignore-scripts --no-audit --no-fund --save-exact mediabunny@1.61.3 @mediabunny/aac-encoder@1.61.3
node packages/video-metadata/host-media/aac-window.test.mjs
```

Windows PowerShell での環境変数の例

```powershell
$env:PLAYWRIGHT_CHROMIUM_EXECUTABLE = "$env:ProgramFiles\Google\Chrome\Application\chrome.exe"
$env:PYTHON = "python"
```

macOS の例

```sh
export PLAYWRIGHT_CHROMIUM_EXECUTABLE="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
export PYTHON=python3
```

実行時は出力先を毎回新しい名前にする。Playwright のリクエストはローカルで
処理し、外部送信を拒否する。テスト専用の映像・PCM を入力し、実際の製品用
エンコーダーとコンテナ生成・再検証を通す。Python は独立検査専用。

```sh
node packages/video-metadata/host-media/m2/edge-check.mjs work/edge-deps work/edge-run1
```

終了コード、OS、CPU、ブラウザー版、FFmpeg 版、対象コミットを記録し、
evidence.json と edges.decoded.json を照合する。必要に応じて edges.mp4 を
OS 標準プレーヤーで再生する。失敗時は標準エラーを残す。コーデック不足は
BLOCKED、復号結果の不一致は FAIL。未実施を成功に数えない。

## 判定

- H.264、320×180、25 fps、250 フレーム、AAC モノラル 48 kHz。両トラックは
  0 秒から 10 秒。全フレームの時刻、移動する白線、色切替、閃光を確認する。
- 音声 480,000 サンプルの先頭・末尾各128サンプルの RMSE は 0.18 以下。
  2、5（編集点）、8 秒の試験信号は各1サンプル以内、RMSE は 0.05 未満。
  末尾の部分パケットは有効区間と分けて記録する。
- Linux の固定 AAC 拡張での観測値は遅延 1,024、edit 5,120、後方余白込み
  4,352。復号器は有効区間後に256サンプルを返した。境界 RMSE は
  0.001018 未満と 0.000779 未満、3点のずれはいずれも0サンプル。
  別環境で同じ遅延値を要求しない。
- Windows、macOS は BLOCKED（実機なし）。旧実験の失敗記録を維持する。
  素材のインポート、通常 UI からの書き出し、OS 標準プレーヤーは NOT RUN。

初回の位置検査は線の内外2点だけを確認していた。全画素の位置検査を追加した
初期信号は FAIL。126フレーム目の白線の左端1画素が暗くなり、無彩色の帯上でも
204（判定は各成分が210超）だった。試験信号の移動を各カット内で2画素刻みに
揃えた。最終検査は各フレームの走査線上で白と判定された全座標が想定する8画素に
完全一致することを要求する。前後のカットは色でも識別する。この信号で
Linux Chromium 151、FFmpeg 7.1.5 は PASS。元信号の画質改善は未確認。
