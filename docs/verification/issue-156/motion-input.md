# 固定版の姿勢差分と補間検査（#426・#427）

[入力と版](time-format.md)の組立を基準に検査した。別の motion ファイルには
一部の関節の姿勢が入っている。秒数・補間曲線・カメラを含む CadMotion は入っていない。
従って下記の軌道は試験条件であり、作者の映像の正解とは扱わない。

## 採用操作の提案（画面は未実装）

1. Host が読み取りを認可した二つの固定入力を選択する。組立側と外部候補の
   版・hash・座標系・単位を併記する。組立側の表示を維持し、読み込みだけでは編集しない。
2. 姿勢と関節の ID で照合し、片側のみ、型の不一致、軸の欠落、数値の変更を分ける。
   同名でも ID が異なる候補は自動結合しない。小数末尾の差は元の値を展開可能にする。
   選択した姿勢について現行・候補・差、影響する motion の step と参照クリップを示す。
3. 選択は「現行を保持」「候補から別の姿勢を作成」「取消」。候補にない軸は
   現行から引き継ぐ一覧を表示して明示確認を求める。型違い、未解決参照、未知軸、
   可動限界外は拒否。元の姿勢や joint 定義を変更しない。
4. Host が現在の Draft revision、入力の hash と権限を再検査し、確認した変更だけを
   CAD の既存 operation と共通 transaction で適用する。新しい安定 ID を割り当てる。
   採用前のプレビューと却下は履歴に加えない。共同編集時は authority と selective Undo。
   既存 motion の参照変更や Video での新しい版の採用は別途確認する。

## 機能検証

検証用 [probe](../../../experiments/film-cad/probe.mjs) は origin 接続の平坦な組立用。
製品の編集・保存経路に登録しない。入力は固定コミットの projects/shiraha を
環境変数 MODEL に設定する。カーネルの loader と Wasm の SHA-256 を照合し、
assertCad、cadContentHash、solveJoints、motionStateAt、checkCadInterference を使う。
各遷移を1秒の線形補間とし、両端と 25・50・75% を検査する。試験順は必ず引数で指定する。

```sh
npm run cad:kernel:fetch -- --build 443e
node_modules/.bin/esbuild experiments/film-cad/probe.mjs --bundle --platform=node --format=esm --outfile=work/motion-probe.mjs
order=f-0,f-1,f-2,f-3,f-4,f-5,f-6,f-7,f-8,f-9,f-10,f-11,f-12,f-19,f-13,f-20,f-14,f-15,f-16,f-17,f-18
node work/motion-probe.mjs "$MODEL" cad/shiraha.cad.json "$order" p-ground,p-toe-0-r,p-toe-1-r,p-toe-2-r,p-rear-toe-r
```

末尾の部品リストを省略すると全件が対象。部分実行は未検査があるため終了コード1。
判定不能、許容領域の失効、上限による拒否も成功にしない。入力の boundsMm を
変換した軸平行境界箱は候補抽出用であり、三角形の交差・包含の検査を代替しない。

- PASS 153ファイルの内容ハッシュ、152関節の組立解。生成物は Git 外。
- PASS 全21姿勢と補間中60時点で姿勢評価と境界箱の候補抽出。許容ペアを除き各時点
  115〜3017組、全体で3388組。両端に現れない候補もあり、姿勢単位の結果を流用できない。
- BLOCKED 全身の干渉判定。初回は上記5部品の評価済みメッシュだけを使用し、
  各時点55668三角形で所見0、未検査148部品。全20区間で全身が未確認。
  どの実行でもサンプル時点の間の連続的な非干渉は保証しない。
- NOT RUN 逆向きの翼展開、編集済みカメラ、保存版の差し替えと再出力。

## 追加検査（同じ組立、同じ試験順）

検証時は OCCT の評価済みメッシュを作業領域で contentHash ごとに再利用し、
時点を 0〜32、33〜56、57〜80 に分けた。再現用 probe はキャッシュ不要。
部品の選択と分割数は末尾の引数で指定する。

```sh
parts=p-ground,p-torso,p-neck1,p-neck2,p-neck3,p-helmet-arm,p-helmet,p-shin-r,p-shoulder-covert-r,p-hand-r,p-foot-r,p-toe-0-r,p-toe-1-r,p-toe-2-r,p-rear-toe-r
node work/motion-probe.mjs "$MODEL" cad/shiraha.cad.json "$order" "$parts" 4
node work/motion-probe.mjs "$MODEL" cad/shiraha.cad.json f-16,f-17 p-neck3,p-helmet 20
```

- FAIL 15部品、923538三角形の試験。全81時点で判定を実行。境界箱の候補は
  初回と全時点で一致。許容領域の失効0、未検査138部品。時点74、
  f-16（決めのポーズ）から f-17（飛ぶ形・扇）への50%で c-neck3 と
  c-helmet が交差した。両端ではこの所見は出なかった。
- FAIL 2部品に絞った再検査。417196三角形、同じ区間の両端を含む21時点。
  下表は許容されていない交差があった4時点。depthMm は Geometry Core が返す
  深さの概算であり、関節の修正量を示す値ではない。

|区間内の位置|交差した三角形ペア|depthMm|
|---|---:|---:|
|20%|134|15.6130|
|45%|79|20.5771|
|50%|304|20.4635|
|55%|126|11.6775|

- BLOCKED 全身。固定版の parts 配列の先頭48件と末尾8件だけで2059440三角形。
  f-0 で checkCadInterference は refused / interference-limit を返した。
  上限2000000を維持して一括評価を停止した。全20区間で全身は未検査。
  連続評価の保証もない。#426・#427 では同じ座標変換と許容領域の下で
  部品対を漏れなく分割し、検査した対と未判定の対を集計する必要がある。
- 右大腿 p-thigh-r の一括生成中に評価失敗があった。単独の再評価には成功。
  単独の成功を一括実行の成功として扱わない。原因未確定。
- この組立の姿勢一覧をつないだ試験では、motion 側にない f-17 を通る。
  採用する遷移は利用者の確認が必要。姿勢、許容領域、関節に補正を加えていない。
