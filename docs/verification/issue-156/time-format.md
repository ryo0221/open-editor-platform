# #422 形式と時刻の照合

[親の再現手順](integration.md)・[設計](../../film-production/README.md)。基点 #429
70dd1cb35b9df0479c7f9427d2b77e473365522c、最終先 main 48946498。親を取り込んで
から差分を再確認する。形式案 b732355f、時刻 b76a8b59、実機資料 94465b23 は
df262d89 から各1コミット。生成物・外部資料はコピーしない。

## 読み込み境界

- Video Core の readFilmJson は JSON 本文を最大 8 Mi UTF-16 コード単位に制限。
  invalid-json、input-limit、unsupported-schema、invalid-content を区別する。
  版を推測しない。Video は schema の video-core-prototype-v0〜v3 ごとに
  既存 validator を呼ぶ。v0 の音声サンプル窓、v1 の sampleOrigin と validity、
  v2 の gain と fade、v3 の画像、固定フォントと字幕・タイトル、Animation schema 2
  の embed、遷移を各版のまま扱う。v3 の snapshot と hash を書き換えない。
- Audio は kind audio、schema 1。原本の WAV 記述、stem、clip、cue 各1000件まで。
  B1 と同じ範囲、fade、pan、gain、時間格子と ID 参照を検査する。
  本文に PCM や貸出情報を加えない。読み込みは Host による素材照合や認可を代替しない。
  Artifact の schemaVersion、Draft、保存 Adapter は変更なし。
- v4、recipe、receipt は形式案。C1 の移行操作は未実装。
  旧版の提示座標から原本秒へは presentationOrigin を引く。音声はさらに
  sampleOrigin からの整数境界を照合する。固定版は Host が権限と hash 一致を
  証明できる場合にだけ明示採用する。証明がなければ旧 snapshot を維持する。

## 時刻

C2 は原本 PTS または sample、composition tick、timeline、cue-local を分ける。
編集は格子に一致する場合に限定。フレーム評価は原本秒を保持し、Animation の
評価時に floor する。出力 PCM はフレーム i の先頭を ceil(i × 分母 × Hz / 分子)
とし次の先頭を含めない。コンテナでの量子化を本文に戻さない。

独立した算術照合のみ PASS。V8 で 24、25、30、60、24000/1001、30000/1001 fps と
44100、48000 Hz について 24 時間以内の全フレーム境界 i を走査。n を fps 分子、
v を i × 分母 × Hz として floor((v+n-1)/n) の結果 s が 0 ≤ s×n−v < n を満たす。
30000/1001 の 2589410 フレーム目で 3810239133、4147199056 samples。
製品コードの実行・実媒体の同期検証は別判定。

## A6a

- PASS 過去の Windows Chrome 出力と記録の同一性。df262d89 の
  docs/film-production/paobub-project/evidence/a6a/windows-chrome-20261205/fixture.mp4
  の SHA-256 は 9c17b7204edc9a785a7d6b131946f3ba691a1155aeb22b374e16917a8c87a9a3。
  94465b23 の mp4-device-evidence.json と一致。Debian 13、ffprobe 7.1.5 で
  H.264 24/1、240 frames、AAC nb_frames=473、両 stream の duration 10 s。
- FAIL 旧 Windows 総合。先頭128サンプル RMSE 0.363082 が基準 0.18 超過。
  旧人手確認と独立復号は別。NOT RUN 修正後の Windows、macOS 実機。Linux の結果は下記。

## 実データの予備調査

#427 のデータ照合のみ。[入力の固定版](https://github.com/ryo0221/paobub-dogfooding/tree/a02c7dfbb08cffe2636aa076a346907c4537f51f/projects)。
PASS 構造の照合。shiraha/cad/shiraha.cad.json の components[].partId が parts[].id と
一対一。各 part の source.artifactId を projects/shiraha/ 基準で上記コミットから取得し、
153ファイル全てが JSON として読め、schemaVersion 2、mm、right-handed-z-up。
21姿勢の values に各152関節分のキーがあり、shiraha.motion.json の17関節は ID と型が
組立に一致。外部ファイルの存在は OEP での固定版認可や contentHash の証明ではない。
car-sho/cad/detail-model.cad.json には左右外板、窓ガラス、床、左右ディフューザーがある。

両 CAD とも schemaVersion 2、mm、右手 Z-up。
白羽の組立 blob 191b12ce99808331bd1fe9a6aa7375e52ca659eb は地面を含む153部品、
153 components、152 joints、21 configurations。motion blob
c00448393364bf49addb0cdb6394b8ac3fe2fd1c は17 joints、19 configurations。
組立だけに f-17 飛ぶ形（扇）、f-18 決めのポーズ（扇）がある。
共通 ID の values を motion 側の関節に限り照合。f-0 は左右の腕・肘・股・膝が
motion 側でゼロ、組立では屈曲。f-19 の j-helmet-arm と f-20 の j-helmet は
小数末尾が違う。組立を照合基準とし、自動上書きしない。翔の詳細モデル blob
e83ec59ab18b5d3fb50f74a3cfaf8553ea373b03 は30 bodies、80 features、62 sketches。
[補間の検査と姿勢選択の提案](motion-input.md)。再出力は NOT RUN。
BLOCKED 東京駅の実用都市モデルと利用条件の確定。README の静止画は都市形状を
代替しない。PLATEAU 千代田区の対象年度・範囲・地形・テクスチャと個別権利を
確認し、出典・国土交通省 Project PLATEAU・CC BY 4.0 のリンク・加工内容を記載する。

## AAC の先頭欠落と回帰検証

旧ファイルを FFmpeg の -ignore_editlist 1 で f32le に復号すると484352サンプル。
先頭の128サンプルは振幅0、区間 [640,768) の RMSE は約0.0027。2秒の同じ
合図では冒頭128サンプルの RMSE は約0.0063。編集リスト適用前に先頭だけが欠落し、
途中は原点をずらさず一致する。開始時の消失を古いハーネスが検知できなかった
理由は相関を取る範囲が先頭マーカー中央だけだったため。Windows のエンコーダー
内部での原因は未確定。既存ファイルの欠落を時刻の変更で修復することはできない。

[検証コード](../../../experiments/film-mp4) は 94465b23 の probe と独立検証を分離して採用。
原信号の前に4096サンプルの無音を入れ、その後の符号化遅延を実測し、合計を
elst.media_time とする。入力本体の長さは変えない。無音化した先頭を拒否し、
端の128サンプルの RMSE 上限0.18、同期差±5 ms、末尾、再生長の基準を維持する。
WebCodecs の能力は実機ごとに確認し、検証用 AAC を通常 Host に供給しない。

```sh
export PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium
s=$(mktemp -d)
p=experiments/film-mp4
node "$p/run.mjs" "$s/probe"
# AVC 単体だけ得られた場合は上記が非ゼロで終了。以下はその場合だけの別試験
node "$p/regression.mjs" "$s/probe"
node "$p/run.mjs" "$s/probe" --oracle
# ネイティブの両トラックが得られた場合は直接この検証へ進む
python3 "$p/verify.py" --out "$s/probe"
```

|対象|結果|根拠|
|---|---|---|
|Linux Chromium 151.0.7922.173|PASS / BLOCKED|AVC 単体の診断は PASS。AudioEncoder が mp4a.40.2 を非対応と返すためネイティブ音声付き出力は BLOCKED|
|検証用 AAC 回帰|PASS|0、1024、2048 sample の追加遅延、先頭欠落・無音・切断の拒否。FFmpeg 7.1.5 の試験用 AAC-LC では遅延1024、編集開始5120、padding 4352|
|検証用 MP4|PASS|Chromium AVC + 試験用 AAC。320×180、24 fps、240 frames、10秒。独立検証とブラウザー再読込13/13。480000 samples、両端 RMSE 0.001491 / 0.000890、2・5・8秒で同期差0 ms|
|旧 Windows Chrome|FAIL|旧実測の先頭 RMSE 0.363082。Windows・macOS の新規実機証拠は NOT RUN|

検証用 MP4 の SHA-256 は 7a42d7eda714f69aa240fe35f4239aef4d26f6f5ac1cf7e1206018ea3175598c。
FFmpeg、ffprobe と Playwright は検証専用。新規ランタイム依存・配布・能力登録なし。
製品の AAC 採用、配布条件と A6b は別判断。

## 統合試験

親 #429 の 70dd1cb3 から 35a6f33f。取得時の main は b5805df4。
分岐後の1件は simulation の世代比較で、Film のコードと重複なし。親の取り込み後に
最終の統合結果を再試験する。Debian 13、Node 24.19.0、npm 11.9.0。固定フォント
4件の SHA-256 を確認。実媒体の手順は[親の再現記録](integration.md)と同じ。
FFmpeg/ffprobe 7.1.5、mkvtoolnix 92.0、libopus 1.5.2。

|検査|結果|根拠|
|---|---|---|
|C2 と JSON|PASS|time.test.ts と film-json.test.ts の36件。旧版、混在トラック、権限を付与しない snapshot 保持、破損、欠落、再読込後の編集と Undo/Redo。Host の再起動試験は含まない|
|A1|PASS|実媒体4件の I420 一致、24・24・1・6フレームの seek、負例8件。短尺2件の HTMLVideoElement seek は NOT RUN|
|A2|PASS|WebM 14件の実ファイルを独立検証。G07〜16 と Q2、FLASH-BEEP。旧 FAIL を変更しない|
|A2 Chromium|FAIL → PASS|初回 G11 が1フレーム落ちた。同一出力・同一基準で他処理を停止して再実行し、25・25・125フレーム、drop 0。原因は未確定|
|共通ツール|FAIL|237/238。親と同じ simulation の step-series-store.ts で artifact-core 宣言漏れ。ファイル制限は変更なし|
|CAD Motion E2E|PASS|既存 #18 のカメラ付き動画出力。CAD_OCCT_DIST は work/cad-kernel。原本は変更しない|
|モバイル E2E|PASS|collaboration-mobile の既存共同編集・出力。Video 専用の操作認定には使わない|

既定 E2E は別の生成 Host が起動時に120秒で時間切れ。対象の開発・共同編集
サーバー（5173、4180）に絞り、既存のテストファイル、Playwright 設定の端末・
制限時間・console 監視を維持した。初回の Video 共同編集は確認待ちで45秒の
時間切れ。失敗画像は空白。単独再試験でも同じ位置で FAIL。

```sh
npm run typecheck
npm run lint
npm run check:files
npm run test:tooling
npm test -- packages/video-core/src/time.test.ts packages/video-core/src/film-json.test.ts
npm test -- packages/video-core packages/video-metadata packages/animation-core packages/editor-host/src/asset-port apps/playground/src/film-asset-port packages/cad-core
npm run build
CAD_OCCT_DIST="$PWD/work/cad-kernel" npm run test:e2e -- --workers=1 -g 'independent Video participants|#18 a form-to-form|mobile collaboration reference'
```

NOT RUN 製品の音声付き出力、オフライン再起動、権限失効、素材の再リンク。
実験から通常画面への登録なし。性能・Actions は停止を維持する。
