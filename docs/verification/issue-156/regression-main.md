# #422 / #431 の main 比較

検証対象は Debian 13、Node 24.19、Chromium 151、FFmpeg 7.1.5。
main は a31c4b31、旧 #431 は bb1b63b0、main 取り込み後は #429 の
533da193 を経由した d4934dec。各作業ツリーの固定フォント、ロックファイルの
依存、同一の実行バイナリを使用した。Actions と性能受入は NOT RUN。

## 静的検査と共通機構

|項目|旧 #431|main|統合後|
|---|---|---|---|
|ESLint の指摘箇所|FAIL 4件|PASS|PASS|
|共通ツール|FAIL 237/238|PASS 238/238|PASS 238/238|
|共通 Editor、Artifact、Animation、Video、素材|別構成|NOT RUN|PASS 60ファイル635件|

旧版の全体 ESLint の4件を同じファイルで再現した。surface-pages.mjs の
clearTimeout、Buffer、setTimeout と e2e-areas.test.mjs の空白の正規表現。
main の 6e5162b2 で修正。依存宣言検査で再現した simulation の artifact-core
宣言漏れは a30309ed で修正。両方のコミットを親に取り込んだ。
全体 ESLint も main a31c4b31、#431 c7a7ee45 ともに PASS。統合後の容量検査は
5,479ファイル、上限1,000,000バイトで PASS。型は本番ビルドの tsc --noEmit
で PASS。配布用ビルドの結果は後述。

## 広域単体試験

[初回](time-format.md) は FAIL 1475/1547。失敗したファイルを抽出して
分野ごとに再実行。別の処理が併走する間は CPU 割当4コアの cgroup で
スロットリングが継続し、同一テストでも制限時間を超えるものが変化した。
メモリーの OOM kill は記録されなかった。初回と再実行で時間切れになった
**テスト名の和集合**を作り、ビルド・Lint・メッシュ生成と同時に実行しない
条件で同じ制限時間のまま再試験した。名前指定の対象外は合格数に含めない。

|対象|初回失敗数|併走時 main|併走時 #431|単独 main|単独 #431|
|---|---:|---|---|---|---|
|CAD Core 12ファイル|19|FAIL 104/112|FAIL 107/112|PASS 19/19|PASS 19/19|
|Video Metadata 5ファイル|52|FAIL 116/122|FAIL 52/122|PASS 87/87|PASS 87/87|
|Playground Blob Host|1|該当なし|FAIL 52/53|該当なし|PASS 1/1|

CAD Core、Video Metadata の src と host-visual は main との差分なし。
初回と main で重なる失敗は CAD 8件、Video 4件。併走時の失敗件数の差だけで
回帰を認定しない。4 GiB の試験は親 #429 が追加したため既存問題に数えない。
初回の CAD 19件と Video 52件は名前を照合して両方の単独実行で成功した。
残る4 GiB 試験も120秒の上限を維持して単独実行で PASS。初回の72件はすべて再確認した。
これらは単独実行の結果であり、初回の広域全体は FAIL を維持する。

### どの試験で再発したか

同じファイルでも失敗したテストは変化した。表の各列は件数。和集合は
ファイル名、スイート名、テスト名が一致するものだけを重複排除した。
各行の和集合は単独再実行で全件 PASS。Host は統合後のみ。

|ファイル（.test.ts 省略）|初回|併走 main|併走 #431|和集合|
|---|---:|---:|---:|---:|
|CAD builder|1|0|1|1|
|CAD cad|1|0|0|1|
|CAD car-look-aero|1|0|0|1|
|CAD car-look-cl9a|2|1|1|2|
|CAD car-look-colour|1|1|1|1|
|CAD car-look-lamps|1|0|0|1|
|CAD car-look-shut|1|0|0|1|
|CAD car-look-wheels|1|0|1|1|
|CAD pmi|1|0|0|1|
|CAD sight-checks|1|0|0|1|
|CAD sk01|7|6|1|7|
|CAD spring|1|0|0|1|
|Video fixed-font|1|1|1|1|
|Video demo-browser|1|0|2|2|
|Video duration|27|3|28|38|
|Video edit|14|2|12|18|
|Video visual-timeline|9|0|27|28|
|Host film-asset-port/host|1|対象外|1|1|

既存の4件と1件は古い基点の問題。72件の中で現行 main でも再現した
時間切れは12件。残る60件を既存問題に分類する根拠はない。今回の確認で
単独実行でも残る機能回帰は見つからなかった。広域一括の安定性は未確認。

## Video 共同編集

既定の開発用 Playwright の起動サーバーを対象2つ（5173 と 4180）に絞った。
初回の main はネストした color-name の配置漏れで無効とし、修復して再実行。
並行中の検査を停止した main も、統合後の #431 も、既存テストの14行目で
confirmed r0 が現れず FAIL。招待 URL に移動すると、ライブラリが使う各 Editor
と他分野の共同編集アダプターも読み込む経路だった。#449 の 1c142e3c で
ライブラリを遅延読込し、Video の公開サブパスを追加した。同じ E2E は
独立した2回で PASS。ただし通常画面も遅延読み込みにした初版は、他の Editor
の3件でライブラリの操作を待つ間に時間切れになった。そこで #449 では
通常の起動は従来通りライブラリを読み込み、開発サーバーで直接招待を開くときだけ
軽量な起動経路を使う。ルートの検証と権限確認は同じ Host が担当する。

変更後の Video 共同編集とモバイル Data は PASS。通常の Slide の提案・保存、
Data の同時編集、固定版と古い Undo の3件は main と変更後の両方で page.goto
の10秒制限を超え FAIL。操作前に止まったので、これらの機能を確認済みとしない。
一方、#449 の配布ビルドで同じ3件を実行したところ、Data と固定版は PASS、
Slide は最初の画面待ちで FAIL。別のビルドや試験を停止して単独再実行し
Slide も PASS。開発サーバーと本番ビルドの結果は分けて扱う。
詳細は [#449](https://github.com/ryo0221/open-editor-platform/pull/449)。
テスト45秒と要素待ち10秒を含む既存の各制限は維持。#431 に未取り込み。

## 配布用ビルド

- FAIL 初回の npm run build。フォント検証と非増分の型検査後、
  Playground の配布物生成時、開発用 CAD_OCCT_DIST に source/SHA256SUMS が
  ないため既存の検査が停止した。配布用の対応ソースなしでの公開は不可。
- PASS 公式 cad-kernel-443e3d7b6a1c を --source 付きで取得。既存の
  Wasm、ローダー、NOTICE とバイト単位で同一。対応ソース一式を導入し、
  既定の検査を保ったままビルドの Vite 工程から再開した。
  dist/cad-kernel の全ソースチェックサム、NOTICE、kernel.js と kernel.wasm
  を照合。カーネルとビルド成果物は Git 外。
- PASS 再開した4工程。Playground、React UI、Artifact Host、Animation Host
  の各ビルドに成功し、各 index.html を確認した。three-mesh-bvh の再公開名の
  重複とチャンクサイズの既存警告あり。初回の失敗後に tsc は再実行せず、
  同じソースで package.json の vite build 以降を同じ順に実行した。
  npm run build を初めから再度通した結果には数えない。
- 再現時は最初から配布用ソースを含める。検証時の Node の HTTPS プロキシ指定は
  取得時のみ。アプリの実行に外部 API を追加しない。

## 再現手順

```sh
npm run lint
node_modules/.bin/eslint scripts/dev/surface-pages.mjs scripts/tests/e2e-areas.test.mjs
npm run test:tooling
npm run check:files
npm test -- packages/editor-core packages/artifact-core packages/animation-core packages/video-core packages/video-metadata/host-animation packages/editor-host/src/asset-port
npm test -- packages/cad-core/src/{builder,cad,car-look-{aero,cl9a,colour,lamps,shut,wheels},pmi,sight-checks,sk01,spring}.test.ts --reporter=verbose
npm test -- packages/video-metadata/host-visual/fixed-font.test.ts packages/video-metadata/src/{demo-browser,duration,edit,visual-timeline}.test.ts --reporter=verbose
npm test -- apps/playground/src/film-asset-port/host.test.ts --reporter=verbose
npm run test:e2e -- tests/e2e/video-collaboration.spec.ts --workers=1
node scripts/cad-kernel/fetch.mjs work/kernel-with-source --build 443e --source
CAD_OCCT_DIST="$PWD/work/kernel-with-source" NODE_OPTIONS=--max-old-space-size=8192 npm run build
(cd dist/cad-kernel && sha256sum --quiet -c source/SHA256SUMS)
```

単独再試験は各グループの末尾に -t と、失敗したテストの末尾名を正規表現用に
エスケープして | でつないだパターンを渡す。端末・例外監視・タイムアウトは
既定のまま。出力ログ、スクリーンショット、バイナリは Git 外。
