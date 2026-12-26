# Audio の範囲と WAV 検査（#424）

Video Core の公開入口 `@editor-platform/video-core/audio` から B1 の操作、
波形の時点ごとの最小値・最大値と `encodePcmWav` を利用する。各列が返す
半開区間は元素材のサンプル番号で、`clip.trim` にそのまま渡せる。
ウィンドウの先頭が0以外でも扱う。素材を保持せず、Host 側の認可とバイト予算が
必要。出力はモノラル／ステレオ、16/24 bit 符号付き整数、44.1/48 kHz。
最近接丸め（中点は0から遠い方）、飽和、ディザなし。上限256 MiB。
既存 schema、権限、履歴、通常 build の kind 登録に変更なし。

## 再現

リポジトリ直下で、依存と固定フォントを準備した後に実行する。
生成物専用に毎回空の出力ディレクトリを指定する。

```sh
npm test -- packages/video-core/src/audio packages/video-core/src/pcm/wav.test.ts
mkdir -p work/wav-check
node_modules/.bin/esbuild packages/video-core/experiments/audio-range/write.mjs --bundle --platform=node --format=esm --outfile=work/write.mjs
node work/write.mjs work/wav-check
python3 packages/video-core/experiments/audio-range/verify.py work/wav-check
```

PASS Debian 13、Node 24、SoX 14.4.2、ffprobe 7.1.5。8形式で17サンプル目
から1秒と1サンプルの範囲を書き出し、RIFF の並び・バイト数、形式、長さを照合。
SoX による全 PCM 復号を Python の整数式とビット単位で比較した。
単体40件 PASS。NOT RUN 独立 Editor の画面・保存往復、mix、stem、
権限失効時の停止。試験用の出力と独立検証に限定し、通常利用にスクリプトは不要。
