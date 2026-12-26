# CAD Motion のフレームレート（#426、#34）

組立の Motions で Video frame rate を選択し、保存済みの動きから Export video を押す。
従来の30 fpsを既定とし、24・60 fpsも選べる。解像度と同じ出力時の指定であり、
姿勢、関節、カメラ、補間曲線、保存形式、履歴は変更しない。再起動後に再出力
するときは再選択する。単体 CAD の映像のみの書き出しで、音声の合成は対象外。

動きは既存のミリ秒と motionStateAt を使う。同じ時点の位置を先頭からの
絶対時刻で計算する。区間全体のミリ秒とフレームレートの積を1000で割り、
切り上げて1を足した数だけ符号化する。CAD の上限1時間でも整数の積は
安全な範囲。#34 と同様に終端姿勢と持ち替えを必ず最後のフレームに含めるため、
動画の提示時間には最終フレームの表示分も含まれる。
MP4 のタイムスケールと提示時刻は既存の Character のエンコーダーが決める。

## 再現

固定フォントと CAD 開発用カーネル 443e を準備する。標準の desktop 試験で
既存の腕と翼の組立を開き、0.2秒の動きを保存して三つの出力を取得する。
既存 #18 は1秒の30 fps 出力とカメラ、再生、長い動きの中止を検証する。

```sh
npm test -- packages/character/src/video-encode.test.ts packages/cad-core/src/motions.test.ts
CAD_OCCT_DIST="$PWD/work/cad-kernel" E2E_SUITE=cad.playground npm run test:e2e -- --project=desktop --workers=1 -g 'CAD motion exports at the selected|#18 a form-to-form'
for f in /tmp/cad-playground-results/*/motion-*.mp4; do
  ffprobe -v error -show_entries stream=codec_name,width,height,avg_frame_rate,time_base,duration_ts,nb_frames:frame=pts -of json "$f"
  ffmpeg -v error -xerror -i "$f" -pix_fmt gray -f framehash -
done
```

各出力の PTS に time_base を掛けた値が先頭からのフレーム番号を fps で
割った有理数と一致すること、総時間がフレーム数を fps で割った値であること、
この動きの全フレームの輝度ハッシュが異なることを確認する。静止区間のある
別の素材には同じハッシュ条件を適用しない。生成ファイルは Git 外。

## 検証結果

Debian 13、Node 24.19、Chromium 151、OCCT 443e、FFmpeg 7.1.5。
PASS 通常画面から書き出した映像のみの H.264、1280×720。
ffprobe で全 PTS と時間、FFmpeg で全フレームの復号と輝度を確認した。
この試験の各動画で同じ輝度画像はなく、単色のフレームもなかった。

|fps|フレーム数|再生秒数|異なる輝度画像|
|---|---:|---:|---:|
|24|6|1/4|6|
|30|7|7/30|7|
|60|13|13/60|13|

初回 E2E は作業ツリーで export-core の color-name が未配置。開発サーバー起動後に
依存を配置し、ページ遷移時の形状表示待ちで新規試験 FAIL、#18 PASS。
新規試験の単独再実行ではテスト上限を維持し、各出力の映像と出力前後の
同じ保存内容を確認した。データの更新、能力の追加登録、公開 API 変更なし。
モバイル、実機、オフライン、複数モデル、Video タイムラインへの配置、
音声付き合成、性能は NOT RUN。

- PASS desktop 2/2 を分離実行し、#18 の30 fps 既定値と中止も再確認。
- PASS 対象 TypeScript、ESLint、ファイル容量検査 5,417件。
- BLOCKED 初回の単体試験は固定フォントが作業ツリーになく起動前に停止。
  同じ固定版のフォントを配置し、4ファイルの SHA-256 照合後に PASS 22/22。
- NOT RUN このブランチでの全体ビルドと画面画像の照合。
