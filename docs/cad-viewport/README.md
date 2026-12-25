# #348 初回画面レビュー

共通祖先 71841f7。#310 側 6855a3c に main 15fb8d4 を取り込んだ 2db593e を改善前とした。main 単独の画像ではない。simulation/host.tsx と simulation/src/surface.tsx は自動統合し、simulation-playground.spec.ts 末尾では main の saddle と統合側の #304 以降を両方残した。#310 の取り込み前に本差分単独で main に入れない。取り込み後は表示変更だけを載せ直す。

| 担当・先行作業 | 再利用する実装 | 今回の境界と次段階 |
|---|---|---|
| B #302・#308・#309 | simulation-core の設計履歴、採用・Undo、playground の source-kernel.ts と design-view-source.ts | Host が OCCT 接続と記録の寿命を所有。#333 の AI Host に依存しない。手作り履歴の例示場を実解析に転用しない |
| C #310 | design-compare-3d.tsx、design-view.ts の SharedView・fitSharedView・sharedRange・compareModes | #349 で物理量と評価点の対応を統一。変位 ID、mm、有限な対応ベクトルが揃う時だけ変形モードを出す |
| #349 取得 | playground の step-study.ts → StudyRun → results.ts の ResultSource | 表面の要素側ごとに二次標本を保持。隣の要素との平均化なし。最終段の基準と最大横収縮のみ。追加先読みなし。表示中の配列以外の GPU、通信、解放時の計測は残る |
| #350・#351 表示 | SimulationViewport → CadViewport、resultDisplay、resultGradient | 既存の描画経路で等角・正面・上面・側面と全体表示。最大点は全要素の最大値の投影で、凡例は両表面の共通範囲。内部の最大点は表面上とは限らない |
| #352・#353 再生 | design-replay と results.ts の ResultTimeline | 温度・秒を前提とする操作部を分離し、荷重増分・世代・反復と実フレーム ID を渡す。欠番を作らない |
| #354 比較 | design-compare-3d、共通カメラと凡例 | 初回は同じ視点で切替。局所差分は未提供。単位・物理量・条件・座標系・標本対応が証明できない場合は比較不能理由を出す。配列番号で引かない |
| #355 検証 | tests/e2e/analysis-workspace.ts | 初回の単一形状で面積、実画素、投影比を検査。薄板・離れた部品の個別下限と各部品の可視性は別途校正する |

## 操作と再現

同梱の bar.step は体積率79.60%の隅R付きSIMP例。STEPを挿入して静解析を開き、既存の「現在の条件で独立再メッシュ・安全率」で境界比較を実行。入力は各 JSON の material・loads・constraints、許容値は2%。「解析結果を3Dで確認」で横収縮0.3 mmの変位量を表示し、ミーゼス応力、基準、横収縮、正面、最大主応力、全体表示の順に操作。Escで閉じる。GIF はこの操作の実画面を抜粋し等間隔で再生する。物理時間の補間なし。

OCCT と FEM の開発ビルドを CAD_OCCT_DIST と FEM_MESHER_DIST に設定し、Gmsh 4.15.1、NGSolve 6.2.2608 の使える Python で FEM_STEP_SERVICE=1 の開発 Host を起動。SIMP_TEST_DIR をこのディレクトリに設定。CAD_CONTROL_DIR を外し、Playwright Chromium の viewport を 1440×900 と 390×844（isMobile、hasTouch）に設定して simulation-playground.spec.ts の「NGSolve edited SIMP independent analysis boundary」を実行。改善後は CAD_VIEW_CHECK=1 を指定。CAD_CAPTURE_STEP=1 で検算用の生応答も出力できる。

境界変更は節点移動による感度試験。変更CADを生成し直す独立比較、実機、数値解析手法の追加は対象外。今回は単一ボディの二次四面体で、境界6000面を超える場合や対応を確認できない場合は表示用の場を生成しない。解析結果や安全性判定に表示用標本を戻さない。

## 初期表示の計測

| Chromium | 3D可視面積 | 投影比 | モデル実画素の保守的な計数 / 試験下限 | 画面端まで | 画像 |
|---|---:|---:|---:|---:|---|
| 1440×900 | 66.55% | 83.95% | 303,897 / 90,000 | 76 px | [PR #357 の添付画像と操作GIF](https://github.com/ryo0221/open-editor-platform/pull/357) |
| 390×844 | 60.05% | 83.85% | 29,222 / 16,000 | 31 px | [PR #357 の添付画像と操作GIF](https://github.com/ryo0221/open-editor-platform/pull/357) |

全画面の初期状態で注釈と凡例を除外し、彩度差と上下左右の連続性でグリッドや軸を除いた。両画面で空白・10%縮小・横85%移動の3例を不合格として検出。無彩色の一般CADにはこの計数を適用しない。モバイルの可視面積の余裕は小さく、フォントや文言変更時に再検査する。

| 最終段 | 最大変位 mm | ミーゼス最大 MPa | 最大主応力 MPa |
|---|---:|---:|---:|
| 基準 | 0.0006725094 | 3.623069 | 3.766652 |
| 横収縮0.3 mm | 0.0006910974 | 3.653461 | 3.783831 |

改善前後の JSON は各画面の before.json、after.json。新規文書の識別子は実行ごとに異なる。最終段の指標、境界比較、判定保留理由、降伏・破壊の判定を照合。生応答の mesh、trace、最大変位・ミーゼス最大と解析 JSON が一致。変位差2.764%が2%を超え、横収縮案の安全率は判定保留。各案24,780標本、2案の表示用配列は計3,964,800 bytes。GPUや通信を含む総メモリ量ではない。

## 版の区別

実行対象は 2db593e に表示変更（314523c）を加えた作業ツリー。画面収録後の空白文字のエンティティ化と Python の折り返しは同じ内容を保つ。検証中に #333 が統合され、feat/autonomous-design は 7a517b6 に進んだ。314523c とこの版の git merge-tree は競合なし。#333 の AI Host はこの画面に必要なく、検証済みの基点を維持した。更新後の Host と E2E の実行は別途必要。
