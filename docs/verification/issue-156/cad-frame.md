# 固定した CAD 版と映像フレーム（#426）

## 対象

Playground の `app/film-cad-frame.ts` は、Host が許可した複数の CAD から
Geometry View の `ViewInstance` を作る読み取り専用の処理。
入力は組み立て済みの Host 内の値で、外部 JSON の読み込み口にはしない。
独立した保存・履歴・アセット管理を作らない。通常画面でのシーン編集と
Video への配置はまだできない。

- シーン入力 v1 の単位は mm、右手系 Z 上向き。各 CAD の原点を中心に
  正の一様倍率、回転、移動の順。配置の ID をパスの先頭に追加する。
  空の組立ルートを含む各配置に参照ハッシュと列優先行列がある。
  描画側はその版のボディと外観でメッシュを対応付ける。
- Host は要求ごとに閲覧可能な保存版、保持部品の lookup、同じ版に対する
  成功済みの CAD カーネル評価を渡す。失効したら渡さない。版・本体・到達した
  部品のハッシュ、部品の評価状態、ビルド、未解決の関節や古い姿勢を検査。
  一部の部品を省略したフレームを返さない。Host の認可を代替しない。
- Video Core の時刻から配置別の開始時刻を引き、CAD に渡す直前に
  ミリ秒に変換。フレーム間の積算なし。先頭以前・末尾以後は端の姿勢。
  位置と視線は同じ配置変換を通し、上方向は回転のみ。
  カットは冒頭からの昇順で指定し、境界では新しいカメラを使う。
  カット指定を省いた場合の視点は呼び出し側が与える。

## 再現

1. `npm test -- apps/playground/src/app/film-cad-frame.test.ts packages/cad-core/src/motions.test.ts packages/video-core/src/time.test.ts --maxWorkers=1`。
   腕と翼の同一組立を2箇所に置き、1001 ms 遅れて動く側を180度回転・倍率2で配置する。
   30000/1001 fps の30フレーム目にカット。別版、改変、欠落、権限失効に相当する
   未解決の入力、未評価、重複 ID も試す。
2. [実入力の版](https://github.com/ryo0221/paobub-dogfooding/tree/a02c7dfbb08cffe2636aa076a346907c4537f51f/projects)
   の shiraha/cad/shiraha.cad.json と car-sho/cad/detail-model.cad.json を照合。
   部品の取得と CAD 評価は [姿勢差分の記録](https://github.com/ryo0221/open-editor-platform/blob/bdf32ff4/docs/verification/issue-156/motion-input.md) の条件。
   正規 OCCT で評価したメッシュの全 active body を確認。
3. 別のテスト用コピーで、組立の保存姿勢 f-0 から f-1 に1秒で線形補間する
   CadMotion を setMotions で追加。作者の映像経路は未確定で、原本は変更しない。
   createArtifact と commitVersion で両者の試験用の固定版を作る。
   試験側は版と部品の対応をメモリ上で与える。認可失効の実機試験は別途必要。
4. 配置 ID A を原点、B を X 方向 13000 mm とする。どちらも回転なし、等倍。
   A の試験モーションは冒頭開始、B は静止。各 24・30・60 fps で
   0 秒、0.5 秒、1 秒、再度 0 秒の順に scene を JSON 往復し、frameTime と
   filmCadFrame を呼ぶ。各配置の instances 配列の JSON の SHA-256 を比較。
   同時刻で同一、A は3時刻で異なり、B は全時刻で同一となることを検査する。

## 残り

E1 の取り消しと素材保持、画面・共通コマンドへの接続、保存版を更新する際の差分確認、
車両の軌跡、都市データ、動画出力、性能は未受け入れ。実データの比較は配置の数値を
対象とする。連続的な干渉検査や完成映像の検査は含まない。
