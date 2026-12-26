# #422 形式と時刻の照合

[親の再現手順](integration.md)・[設計](../../film-production/README.md)。基点 #429
70dd1cb35b9df0479c7f9427d2b77e473365522c、最終先 main 48946498。親を取り込んで
から差分を再確認する。形式案 b732355f、時刻 b76a8b59、実機資料 94465b23 は
df262d89 から各1コミット。生成物・外部資料はコピーしない。

## 読み込み境界の実装案（未適用）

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

## 時刻の実装案（未適用）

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
  旧人手確認と独立復号は別。NOT RUN 現行 Windows、macOS、Linux の新規出力、
  priming・padding・全フレーム・音声端再検証。#423 A6b に引き継ぐ。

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
NOT RUN 部品の全 hash、カーネル評価、全補間区間の干渉、再出力。
BLOCKED 東京駅の実用都市モデルと利用条件の確定。README の静止画は都市形状を
代替しない。PLATEAU 千代田区の対象年度・範囲・地形・テクスチャと個別権利を
確認し、出典・国土交通省 Project PLATEAU・CC BY 4.0 のリンク・加工内容を記載する。

## 再検証

BLOCKED 実行環境切断。Node 24.19.0、npm 11.9.0。依存取得の途中で切断。
親の試験結果をここへ転用しない。復旧後 npm ci、npm run fonts:fetch の後に実行。

```sh
npm run typecheck
npm run lint
npm run check:files
npm run test:tooling
npm test -- packages/video-core packages/video-metadata packages/animation-core packages/editor-host/src/asset-port apps/playground/src/film-asset-port
npm run build
```

NOT RUN 通常 Host、デスクトップ・モバイル、権限失効、オフライン再起動、
実素材の再リンク、今回の WebM 書き出し。UI 変更なし。性能受入・Actions は停止中。
