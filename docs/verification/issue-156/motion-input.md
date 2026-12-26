# 固定版の姿勢差分と補間検査（#426・#427）

固定版の組立を基準に検査した。別の motion ファイルには
一部の関節の姿勢が入っている。秒数・補間曲線・カメラを含む CadMotion は入っていない。
従って下記の軌道は試験条件であり、作者の映像の正解とは扱わない。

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
再出力は NOT RUN。
BLOCKED 東京駅の実用都市モデルと利用条件の確定。README の静止画は都市形状を
代替しない。PLATEAU 千代田区の対象年度・範囲・地形・テクスチャと個別権利を
確認し、出典・国土交通省 Project PLATEAU・CC BY 4.0 のリンク・加工内容を記載する。

## 採用操作の提案（画面は #451 で検証）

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
全身検査は #446 の分割モードで実行する。各遷移を1秒の線形補間とし、両端と 25・50・75% を検査する。試験順は必ず引数で指定する。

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

- BLOCKED 旧版の一括検査。固定版の parts 配列の先頭48件と末尾8件だけで2059440三角形。
  f-0 で checkCadInterference は refused / interference-limit を返した。
  上限2000000を維持して一括評価を停止した。全20区間で全身は未検査。
  連続評価の保証もない。#426・#427 では同じ座標変換と許容領域の下で
  部品対を漏れなく分割し、検査した対と未判定の対を集計する必要がある。
- 右大腿 p-thigh-r の一括生成中に評価失敗があった。単独の再評価には成功。
  単独の成功を一括実行の成功として扱わない。原因未確定。
- この組立の姿勢一覧をつないだ試験では、motion 側にない f-17 を通る。
  採用する遷移は利用者の確認が必要。姿勢、許容領域、関節に補正を加えていない。

## 分割した全組検査（#446）

ソリッドを分割すると、包含判定に必要な閉じたシェルを壊すおそれがある。
そこでボディを丸ごとブロックへ割り当て、同じブロック内は i < j の全組、
異なるブロック間は各直積を1回ずつ検査する。すべての組はこのどちらかに
一意に属する。各ジョブの候補・三角形数の上限は維持し、グループ、許容、
境界箱、BVH、交差・包含判定を共通の処理に通す。分割不能な入力、過大な
組み合わせ、所見過多は refused とし、途中までの所見で安全を判定しない。

- PASS 小規模な全探索と6通りの分割の全結果一致。球の許容領域、組全体の
  許容、同じグループ、包含を含む。過大なボディ、無効なブロック数は拒否する。
  併走時に既存の大規模包含試験が時間切れで FAIL。単独では #451 の操作試験2件
  を含む4ファイル39件が PASS。
- PASS 分割の機能確認。旧版で上限超過になった同じ56部品、同じ f-0 で
  2,059,440三角形、候補553組、所見0。残る97部品は未検査。この実行だけで
  全身の非干渉は判定しない。

分割時の検証用 CLI は先の手順に加え、末尾の引数でサンプル番号を指定できる。
0から開始し、未指定時は全サンプル。選択した部品リストが空なら全身。
検証対象の2時点は次の通り。実行時には解決した部品を内容ハッシュごとに
ローカルで再利用した。キャッシュは生成物であり、外部から読み込まない。
実際の出力については status、unchecked、stale、findings を個別に確認する。

```sh
npm test -- packages/geometry-core/src/interference.test.ts packages/cad-core/src/mecha-interference.test.ts packages/cad/src/interference-job.test.ts
node work/motion-probe.mjs "$MODEL" cad/shiraha.cad.json f-16,f-17 "" 4 2
node work/motion-probe.mjs "$MODEL" cad/shiraha.cad.json f-0,f-1 "" 4 0
```

### 分割処理での全身の実測

固定版 a02c7df、OCCT 443e、上記の試験用の線形補間。入力と姿勢は変更せず、
d243dc09 の評価器で153部品（地面を含む）の内容ハッシュとカーネルを確認した。
組立解は152関節、不一致0。以前に評価が失敗した右大腿を含め全メッシュを取得。
この検査の「全身」は指定した離散時刻で全ボディの組を検査対象にすることを指す。
同一グループ、許容領域と接触の扱いは既存の Geometry Core と同じ。

- PASS 全身の分割処理。f-16 → f-17、500 ms、4,412,842 三角形、
  境界箱通過後の候補 11,322 組、未検査 0、失効許容 0、判定不能 0。
  各ジョブの上限を維持し、結果を合算した。
- FAIL 同時刻に次の3組が交差した。深さはメッシュに基づく概算。
  最初の組は別途、検証用 CLI でも2部品に限定して再現した。
  417,196 三角形、候補 290 組、未検査 151 部品、終了コード1。
  交差ペア数と深さは全身実行と一致した。

|部品A|部品B|交差した三角形ペア|depthMm|
|---|---|---:|---:|
|c-neck3|c-helmet|304|20.4635|
|c-upper-r|c-shoulder-covert-r|152|54.2222|
|c-thigh-r|c-hand-r|132|33.6758|

- PASS f-0（f-0 → f-1、0 ms）の全身分割検査は 4,412,842 三角形、
  候補 1,271 組、所見 0、未検査 0、失効許容 0。この時点のメッシュに限る。
- NOT RUN 上記の試験順81時点のうち他の79時点での全身検査。
  全20区間について離散時点間の安全は未確認。干渉の許容や姿勢修正は
  設計者の判断が必要なため、実データの変更なし。
- BLOCKED 作者指定の秒数・経路での検査。上記は試験用の経路。

### 離散検査の観測時刻（#446）

「補間中の干渉」で検査した後、「部品ごとの観測時刻」を開く。
同じ部品対・同じ分類について隣り合う検査点の初回・最終・点数・最大深さの
目安とその観測時刻を表示する。部品を選ぶと既存の時間カーソルをその時刻へ
移動し、既存の3D選択表示を使う。判定不能には深さを表示しない。所見のない
検査点をまたいでまとめない。間の動作は未検証であり、実際の接触開始・終了、
持ち替えの連続性、非干渉を示すものではない。元の結果と未検査数も残す。

Debian 13、Node 24。次の手順で実行。対象型・Lint・容量 PASS。
単体の初回は併走時に既存の組立検査が 5 秒の上限を超え、35/36。
同一ファイル単独で 13/13 PASS。今回追加した 2 件は初回から PASS。
NOT RUN この表示のブラウザー操作・実機・性能。

```sh
npm test -- packages/cad-core/src/{sampled-contacts,mecha-interference,configuration-review,motions}.test.ts packages/cad/src/interference-job.test.ts
npm test -- packages/cad-core/src/mecha-interference.test.ts
```
