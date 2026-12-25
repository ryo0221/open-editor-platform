# #357 統合受け入れ

#359 を含む main b88a8ed を 062e6c5 で統合。番号は各 Issue のチェック欄の順。数値の出典は PR の画面別 JSON。実機試験 #301 は含めない。

## #348 統合

1. [担当と依存](README.md)と[取得台帳](result-sources.md)を参照。#310 の世代比較と履歴を基にし、AI Host #333 は表示経路に含めない。
2. 初回の共通祖先と競合解消は [初回記録](README.md)。今回の main 統合では host.tsx、surface.tsx、simulation-playground.spec.ts を含め手動解消なし。単画面、C3 比較、C4 履歴、採用と Undo を統合後の木で再実行。
3. [責務表](README.md)を再点検。Track B・C の SimulationViewport、SharedView、resultDisplay、再生時計、Host の結果取得と OCCT を利用。世代の条件一致は compareGenerations の結果を 3D にも渡す。履歴と独立解析のリサイズは [useResultCamera](../../packages/simulation/src/use-result-camera.ts) に集約。例題別の描画器、別の OCCT 起動処理なし。
4. 2db593e の統合側基準と同じ bar.step、入力、横収縮 0.3 mm の変位。両サイズの変更前 JSON と操作順は [初回記録](README.md)、変更後は PR 添付を参照。

## #349 結果の取得

1. [台帳](result-sources.md)に通常、STEP、組立、肉厚、SIMP、世代ごとの位置、単位、時間軸、欠測、保持範囲を整理。
2. [STEP の対応検査](../../apps/playground/src/simulation/step-study.test.ts)と[世代の識別](../../packages/simulation/src/design-view.test.ts)で形状・条件・版を検査。切替時の求解要求と再生中の POST・WASM 要求を監視。
3. 同試験で遅延応答、世代違い、片側欠測、無効な面を検査。[独立解析](../../packages/simulation/src/independent.test.ts)と保存復元 E2E で入力の変更と場の欠落を区別。合成強度は実材料の安全率として表示しない。
4. [DisplayStore](../../apps/playground/src/simulation/display-store.test.ts)で背後のバッファを計上し最大4件、設計全体のキャッシュ枠は通常64 MiB、小画面等32 MiB。1,000 回の切替と25回の破棄を検査。表示中のペインは別所有。ピークだけの場合は分布を作らない。

## #350 操作

1. [単画面 E2E](../../tests/e2e/analysis-workspace.ts)で初期表示、右側または下部の詳細開閉、設定への復帰を確認。
2. 全体・定型視点、回転、パン、ズーム、全画面復帰。比較は両案の共通範囲。[履歴 E2E](../../tests/e2e/history-acceptance.ts)で手動操作後のフレーム移動と縦横往復で視線・注視点・倍率を検査。
3. 断面の操作と解除、透過、元形状を確認。表示用クリッピングに切断面の解析値を付けない。保存した入力と比較原本も照合。
4. タッチ、キー、Esc、フォーカス復帰、サイズ変更、API なしの拡大は上記と[薄板・複数ボディ試験](../../tests/e2e/simulation-playground.spec.ts)を参照。

## #351 表示量

1. [表示試験](../../packages/simulation/src/design-view.test.ts)と[照合記録](history-and-paired-results.md)。変位ベクトルに対応する変形だけを許可。応力2種、変位、肉厚、強度の欠測・全体値を分布と区別し、剥離を母材の強度に流用しない。
2. 凡例の量と単位、範囲、欠測、倍率と実寸を確認。肉厚の保証下限は実測点と分離。保証できない領域は未保証のまま。
3. [極値等の検査](../../packages/simulation/src/result-inspection.test.ts)と単画面 E2E で選択、座標、単位、荷重・拘束、同値点、遮蔽を確認。隅 R は診断位置を表示。
4. 状態記号と理由を併記。未証明、特異ピーク、境界誤差超過、合成強度を安全の根拠にしない。

## #352 再生

1. [再生操作と検査](playback-verification.md)。共通操作で開始、休止、停止、前後、速度、スクラブ、両端を扱い、軸は記録に従う。
2. 静的変形の補間率と倍率を表示。時間応答は保存時刻を使い、中間の応力や安全率を生成しない。
3. 凡例と視点を保持。停止フレームを JSON と比較し、欠測や離散状態を補間しない。
4. 自動開始なし。動きの軽減設定、閉じたときの解放と再生の副作用は再生記録と下記の長時間試験を参照。

## #353 実履歴

1. [履歴の分類](../../packages/simulation/src/history-geometry.test.ts)は積分点単位。初回の押付け、同じ面で既知の開口後の再接触、対応を失った後の復帰を区別。摩擦状態と位置は実記録がある範囲だけを表示。
2. 大滑りは各150点で対応なし 0、0、100、146、150、0。slide.json の対応なしと same-face.json の対応あり・面圧ゼロを区別。
3. [組立試験](../../tests/e2e/simulation-playground.spec.ts)の界面前縁、進展面積、母材損傷を記録増分で表示。基準配置と不安定化の指標を明示。未計算の分岐や動的破断は対象外。
4. SIMP は保存された反復 0、13、26、30 の密度場と目的値。再構成後の CAD は別。試験条件は[履歴記録](history-and-paired-results.md)参照。

## #354 比較

1. [C3・C4](../../tests/e2e/design-history-flow.ts)で両側操作と縮尺相対差 1e-4 未満、モバイル切替を検査。独立解析でも共通カメラ、凡例、断面と両ペインを確認。
2. [条件不一致](../../packages/simulation/src/design-compare.test.ts)では形状だけを表示。重ね合わせと B−A の局所差は別モード。入力・元メッシュ・標本対応・単位が揃わない局所差は出さない。
3. [比較と欠測](../../packages/simulation/src/result-inspection.test.ts)を参照。質量、変位、応力、安全率の差は案と判定に同期。保留、欠測、ゼロ分母を改善率にしない。
4. 横収縮と体積補償を各々基準と比較。C3 の前後で原本を照合。C4 の再生と #309 採用・Undo・保存は別に実行。C3・C4 は世代操作用の固定履歴で、独立解析の数値検証とは区別する。

## #355 受け入れ試験

1. Chromium 1440×900 と 390×844（isMobile、hasTouch）。[手順](README.md)に加え CAD_CAPTURE_STEP=1、CAD_VIEW_CHECK=1 で単画面から復帰、比較、再生、保存復元、リサイズを実行。
2. 初期有効面積は順に 65.94%、63.24%。各24,780標本をカメラ読戻し値から再投影した占有率は両方84.00%。実画素の占有率は83.95%、83.85%。最寄り端まで75、31 px。手動ズーム中の再フィットは行わない。
3. [画素検査](../../tests/e2e/viewport-pixels.ts)でモデル色の画素を数え、単画面で空白・極小・画面外・パネル遮蔽の負例を検査。薄板、複数ボディ、比較の個別条件は[再生記録](playback-verification.md)参照。
4. 620 N、基準と横収縮の最終メッシュ識別子先頭は 65576c18、86b17189。最大変位 0.00067250938 → 0.00069109738 mm、ミーゼス 3.623069 → 3.653461 MPa、最大主応力 3.766652 → 3.783831 MPa。変更前の判定と最終指標、求解 JSON と表示用極値を照合。表示丸めで解析許容値 2% を変更しない。
5. PR 先頭に同一条件の前後画像、操作 GIF、画面別 JSON を掲載。[初回レビュー](https://github.com/ryo0221/open-editor-platform/pull/357#issuecomment-8054212328)で横収縮案の右端の最大変位と 2.764% 超過、モデルの視認性改善が読み取れた。奥行きの誤認と保留対象は指摘を受けて修正。[再レビュー](https://github.com/ryo0221/open-editor-platform/pull/357#issuecomment-8057101381)では局所差と保留除外を確認。今回の統合版を別の初見者が評価したという意味ではない。

## 長時間試験と再現手順

- [履歴試験](../../tests/e2e/history-acceptance.ts)を組立試験から実行。初回は両画面で閉じた canvas が4枚残った。ヒープで document の OrbitControls と Three.js r186 の DFG_LUT の dispose リスナーから WebGL コンテキストへの参照を確認。CAD・解析とも DOM の取り外し前に破棄し、共通 CadViewport で描画を止め、テクスチャの GPU キャッシュと自前のコンテキストを解放する。
- 6増分を4倍速で最低120秒、20周以上繰り返し、再生中に閉じる操作を4回実行。デスクトップは121.697秒で50周、モバイルは120.370秒で52周。履歴 canvas で追跡した WebGL2 バッファの生成と削除は順に4,640個ずつ、4,380個ずつ。最大同時16個。終了後に GC を実行して弱参照から確認した残存 canvas は両方0。再生中の POST と WASM 再取得は0。観測対象はこの履歴のバッファと DOM。ドライバ全体の使用量や無制限の再生時間を保証する試験ではない。
- [初回手順](README.md)と[履歴の条件](history-and-paired-results.md)の環境で、Chromium の WebGL2 を有効にする。組立用には [複数ボディ手順](../cad-optimization-verification.md) に従い `python3 scripts/fem-mesher/round-multi.py /tmp/mtest` で生成し CAD_ROUND_MULTI_DIR=/tmp/mtest、SIMP_ROUND_HOST=1 を設定する。CAD_VIEW_CHECK=1、CAD_SLIDE_CHECK=1、CAD_FRONT_CHECK=1、CAD_HISTORY_SOAK=1 で simulation-playground.spec.ts の「conformal rounded STEP joint」を実行。母材き裂は別実行で CAD_HISTORY_SOAK を外し CAD_BULK_CHECK=1。開発 Host の同時求解は2件まで。独立再メッシュと組立を同じ Host で同時に3件送らない。
- 同じ2サイズで「one undo removes it」（CAD_RADIUS_CHECK=1）、「viewport baseline」「VS11d-2」「trimmed wall assessment saddle0」（CAD_TRIM_WALL_DIR に tests/e2e/fixtures/trimmed-wall の絶対パス）、「adopt a solved generation」と design-history-playground.spec.ts の C3・C4 を実行。CAD_VIEW_CHECK を指定しない重複実行ではモバイル温度試験がスキップされるため、指定ありでの成功を採用。
- PR の ZIP には改善前 result.json、更新後の各段の STEP 応答と表示検査、組立履歴、resource-check.json、肉厚検査などを同梱。横収縮・体積補償の変位の相対誤差は各 2.763976%・0.002072% で、最大絶対差の標本でのミーゼス応力 B−A は各 +0.157698・+0.034373 MPa。差分を実際の設計変更後の安全保証には使わない。
